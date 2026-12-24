import { describe, expect, it } from 'vitest';
import { parsePaise, formatPaise } from '../src/core/money.ts';
import { localDate, parseDate } from '../src/core/dates.ts';
import { assertBalanced, monthFlow, netWorth, expense } from '../src/core/ledger.ts';
import { classify, normalize, parseMessage, unsafePattern } from '../src/core/parse.ts';
import { Ingest, rawHash } from '../src/core/ingest.ts';
import { makeJob } from '../src/core/work.ts';
import { findGaps, gapResolution } from '../src/core/reconcile.ts';
import { exportCsv, parseJsonl, statementDrafts } from '../src/core/files.ts';
import { importLegacy } from '../src/core/legacy.ts';
import { validatePack } from '../src/core/pack.ts';
import { runGuarded, type PortLike } from '../src/core/guard.ts';
import { cooldownMs, LIMITS } from '../src/core/limits.ts';
import { emptyState, type Incoming, type Op, type State } from '../src/core/types.ts';
import { scanText } from '../scripts/gate.mjs';
import { rng, synthAccounts, synthMessages, synthOtp, synthScenario, synthState, toJsonl } from './generator.ts';

const apply = (s: State, ops: Op[]) => {
  for (const o of ops) (s[o.t] as Map<string, unknown>)[o.v === null ? 'delete' : 'set'](o.id, o.v as never);
  return s;
};
const ingest = async (state: State, items: Incoming[]) => {
  const job = makeJob({ accounts: [...state.account.values()], packs: [], rules: [...state.rule.values()], memory: [], today: '2031-03-28' });
  const parsed = await Promise.all(items.map(job));
  const i = new Ingest(state);
  for (const p of parsed) i.add(p.draft, p.hash);
  apply(state, i.result());
  return i.summary;
};

describe('money and dates', () => {
  it('parses Indian grouping without floats', () => {
    expect(parsePaise('1,23,456.7')).toBe(12345670);
    expect(parsePaise('0.29')).toBe(29);
    expect(parsePaise('1e5')).toBeUndefined();
    expect(formatPaise(-12345605)).toBe('-₹1,23,456.05');
  });
  it('reads day-first dates and rejects impossible ones', () => {
    expect(parseDate('on 05-03-31 ref')).toBe('2031-03-05');
    expect(parseDate('5Mar31')).toBe('2031-03-05');
    expect(parseDate('31-02-31')).toBeUndefined();
    expect(localDate(new Date(2031, 0, 1, 0, 30))).toBe('2031-01-01');
  });
});

describe('ledger', () => {
  it('rejects unbalanced or fractional postings', () => {
    expect(() => assertBalanced([{ a: 'a', amt: 1 }, { a: 'b', amt: -2 }])).toThrow();
    expect(() => assertBalanced([{ a: 'a', amt: 0.5 }, { a: 'b', amt: -0.5 }])).toThrow();
    expect(() => assertBalanced(expense('a', 'b', 500))).not.toThrow();
  });
  it('excludes transfers from spend and keeps every txn balanced', () => {
    const s = synthState(2000);
    let spent = 0;
    for (const t of s.txn.values()) {
      assertBalanced(t.postings);
      for (const p of t.postings) if (p.amt > 0 && p.a.startsWith('exp-') && t.date.startsWith('2031-05')) spent += p.amt;
    }
    expect(monthFlow(s, '2031-05').spent).toBe(spent);
    expect(Number.isSafeInteger(netWorth(s))).toBe(true);
  });
});

describe('parser', () => {
  const [a] = synthAccounts();
  it('never turns OTP, promo, upcoming or failed text into a txn', () => {
    expect(classify(normalize(synthOtp()))).toBe('NOISE');
    for (let i = 0; i < 200; i++) expect(classify(normalize(synthOtp(i + 10)))).toBe('NOISE');
    expect(classify('INR 500 will be debited tomorrow')).toBe('UPCOMING');
    expect(classify('Your payment of INR 500 failed')).toBe('FAILED');
    expect(classify('INR 500 debited from A/c. Never share OTP with anyone')).toBe('TXN');
    expect(parseMessage({ src: 'sms', sender: 'XX-SHOP-P', body: 'INR 500 debited' }, [], []).cls).toBe('NOISE');
  });
  it('binds amount and balance by anchor words', () => {
    const [m] = synthMessages(a!, 1);
    const d = parseMessage(m!, [a!], []);
    expect(d).toMatchObject({ direction: 'debit', accountId: a!.id, dateAssumed: false });
    expect(d.balance! + d.amount!).toBe(5_000_000_000);
    expect(d.confidence).toBeGreaterThanOrEqual(80);
    expect(parseMessage({ src: 'paste', body: 'Avl Bal INR 900. INR 100 debited' }, [], [])).toMatchObject({ amount: 10000, balance: 90000 });
  });
  it('flags oversized input and unsafe patterns', () => {
    const d = parseMessage({ src: 'paste', body: 'INR 1 debited ' + 'x'.repeat(50_000) }, [], []);
    expect(d.cls).toBe('UNKNOWN');
    expect(d.body.length).toBe(LIMITS.messageChars);
    expect(unsafePattern('(a+)+$')).toBe('nested quantifier');
    expect(unsafePattern('(\\d{1,9}){1,9}')).toBeDefined();
    expect(unsafePattern('(a)\\1')).toBe('backreference');
    expect(unsafePattern('paid (\\d+) to')).toBeUndefined();
  });
  it('stays fast on hostile strings', () => {
    const shapes = ['1,'.repeat(1000), 'a'.repeat(2000), 'INR '.repeat(500), '1 '.repeat(1000), 'to a'.repeat(500), '-'.repeat(2000), '@a'.repeat(1000)];
    const r = rng(7);
    for (let i = 0; i < 200; i++) shapes.push(Array.from({ length: 2000 }, () => r.pick([...'INRa/c 019,.@-:OTPdebitto'])).join(''));
    const t0 = performance.now();
    for (const body of shapes) parseMessage({ src: 'paste', body }, synthAccounts(), []);
    expect(performance.now() - t0).toBeLessThan(shapes.length * 20);
  });
});

describe('worker guard', () => {
  it('kills a stuck worker, marks the item and carries on', async () => {
    let spawned = 0;
    const spawn = (): PortLike => {
      spawned++;
      const port: PortLike = {
        onmessage: null, onerror: null, terminate() { port.onmessage = null; },
        postMessage(msg: any) {
          queueMicrotask(() => {
            if (msg.type === 'init') return port.onmessage?.({ data: { type: 'ready' } });
            for (const item of msg.items as number[]) {
              port.onmessage?.({ data: { type: 'start' } });
              if (item === 3) return; // hangs
              port.onmessage?.({ data: { type: 'result', value: item * 10 } });
            }
            port.onmessage?.({ data: { type: 'done' } });
          });
        }
      };
      return port;
    };
    const out = await runGuarded(spawn, null, [1, 2, 3, 4, 5], { timeoutMs: LIMITS.parseTimeoutMs, startMs: 1000, chunk: 2, onTimeout: () => -1 });
    expect(out).toEqual([10, 20, -1, 40, 50]);
    expect(spawned).toBe(2);
  });
});

describe('ingest', () => {
  const fresh = () => {
    const s = synthState(0);
    return { s, a: s.account.get('syn-bank-0')!, b: s.account.get('syn-bank-1')! };
  };
  it('is idempotent across re-imports', async () => {
    const { s, a } = fresh();
    const items = parseJsonl(toJsonl(synthMessages(a, 300))).items;
    expect((await ingest(s, items)).posted).toBe(300);
    const again = await ingest(s, items);
    expect([again.posted, again.provisional, again.skipped]).toEqual([0, 0, 300]);
    expect(s.txn.size).toBe(300);
    expect(findGaps(s)).toEqual([]);
  });
  it('attaches the same payment seen by a second source', async () => {
    const { s, a } = fresh();
    const [m] = synthMessages(a, 1);
    await ingest(s, [m!]);
    const sum = await ingest(s, [{ ...m!, src: 'notif', ts: m!.ts! + 5000 }]);
    expect(sum.attached).toBe(1);
    expect(s.txn.size).toBe(1);
  });
  it('keeps two equal payments with different refs apart, and asks about a bare re-paste', async () => {
    const { s, a } = fresh();
    const msg = (ref: string) => ({ src: 'sms' as const, ts: Date.UTC(2031, 2, 2, 5), body: `${a.institution} A/c XX${a.last4} debited INR 20 on 02-03-31 UPI Ref ${ref}` });
    await ingest(s, [msg('111111111111'), msg('222222222222')]);
    expect(s.txn.size).toBe(2);
    const bare = { src: 'paste' as const, body: `${a.institution} A/c XX${a.last4} debited INR 35` };
    await ingest(s, [bare]);
    expect((await ingest(s, [bare])).review).toBe(1);
    expect((await ingest(s, [bare])).review).toBe(0);
    expect(s.txn.size).toBe(3);
  });
  it('pairs both legs of an own-account transfer', async () => {
    const { s, a, b } = fresh();
    const ts = Date.UTC(2031, 2, 3, 5);
    const sum = await ingest(s, [
      { src: 'sms', ts, body: `${a.institution} A/c XX${a.last4} debited INR 500 UPI Ref 333333333333` },
      { src: 'sms', ts: ts + 60_000, body: `${b.institution} A/c XX${b.last4} credited INR 500 UPI Ref 333333333333` }
    ]);
    expect(sum.paired).toBe(1);
    expect(s.txn.size).toBe(1);
    expect(monthFlow(s, '2031-03')).toMatchObject({ spent: 0, earned: 0 });
  });
  it('does not store noise', async () => {
    const { s } = fresh();
    expect((await ingest(s, [{ src: 'paste', body: synthOtp() }])).ignored).toBe(1);
    expect(s.raw.size).toBe(0);
  });
  it('hashes by content, sender and time', async () => {
    expect(await rawHash({ body: 'Rs 5 paid' })).toBe(await rawHash({ body: 'INR  5 paid' }));
    expect(await rawHash({ body: 'x', ts: 1 })).not.toBe(await rawHash({ body: 'x', ts: 2 }));
  });
});

describe('alert shapes', () => {
  const acct = () => synthAccounts()[0]!;
  const parse = (body: string) => parseMessage({ src: 'notif', body, ts: Date.UTC(2031, 2, 10) }, [acct()], []);
  it('never reads a cut-off amount', () => {
    expect(parse('You paid \u20b91,2\u2026').amount).toBeUndefined();
    expect(parse('You paid \u20b912\u2026').amount).toBeUndefined();
    expect(parse('You paid \u20b9500.').amount).toBe(50000);
  });
  it('reads "paid you" as money in and finds masked account digits', () => {
    expect(parse(`Friend paid you \u20b9300 in \u2022\u2022${acct().last4}`)).toMatchObject({ direction: 'credit', accountId: acct().id });
  });
  it('reads a balance that follows the account number', () => {
    const d = parse(`Avl Bal in A/c XX${acct().last4} is Rs 10,301.00`);
    expect(d).toMatchObject({ cls: 'BALANCE', balance: 1030100 });
    expect(d.amount).toBeUndefined();
  });
  it('does not treat a promised reversal as one', () => {
    expect(classify('INR 50 debited. Amount will be reversed if not delivered')).toBe('TXN');
  });
  it('nets refunds against the spend, not income', async () => {
    const s = synthState(0), a = s.account.get('syn-bank-0')!;
    const at = (day: number, body: string) => ({ src: 'sms' as const, ts: Date.UTC(2031, 2, day, 5), body: `${a.institution} A/c XX${a.last4} ${body}` });
    await ingest(s, [at(3, 'debited INR 900 to Test Mart. UPI Ref 444444444444')]);
    await ingest(s, [at(4, 'Refund of INR 300 from Test Mart credited. UPI Ref 555555555555')]);
    expect(monthFlow(s, '2031-03')).toMatchObject({ spent: 60000, earned: 0 });
  });
  it('flags a missed debit even when the first day has several balances', async () => {
    const s = synthState(0), a = s.account.get('syn-bank-0')!;
    const msgs = synthMessages(a, 3).map((m, i) => ({ ...m, ts: Date.UTC(2031, 2, 1, 5, i) }));
    await ingest(s, msgs);
    expect(findGaps(s)).toEqual([]);
    await ingest(s, [{ src: 'sms', ts: Date.UTC(2031, 2, 25), body: `${a.institution} Avl Bal in A/c XX${a.last4} is Rs 100.00` }]);
    expect(findGaps(s)).toHaveLength(1);
  });
});

describe('reconcile', () => {
  it('surfaces an injected missing debit and clears it on resolution', () => {
    const s = synthScenario();
    const [gap] = findGaps(s);
    expect(gap).toMatchObject({ delta: -12_400 });
    apply(s, gapResolution(gap!, 'charge'));
    expect(findGaps(s)).toEqual([]);
    const t = synthScenario();
    apply(t, gapResolution(findGaps(t)[0]!, 'ignore'));
    expect(findGaps(t)).toEqual([]);
  });
});

describe('files', () => {
  const head = 'Date,Narration,Debit,Credit,Balance\n';
  it('posts a consistent statement once, with repeated rows kept', () => {
    const d = statementDrafts(head + '01/03/2031,chai,10,,990\n01/03/2031,chai,10,,980\n02/03/2031,pay,,20,1000', 'x');
    expect(d.map((x) => x.amount)).toEqual([1000, 1000, 2000]);
    expect(new Set(d.map((x) => x.body)).size).toBe(3);
  });
  it('refuses a statement whose balances do not chain', () => {
    expect(() => statementDrafts(head + '01/03/2031,a,10,,990\n02/03/2031,b,10,,900', 'x')).toThrow(/do not add up/);
  });
  it('neutralises spreadsheet formulas in export', () => {
    const s = synthState(1);
    s.txn.get('syn-0')!.note = '=HYPERLINK("x")';
    expect(exportCsv(s)).toContain(`"'=HYPERLINK(""x"")"`);
  });
  it('counts bad jsonl lines instead of failing', () => {
    expect(parseJsonl('{"v":1,"src":"sms","body":"a","ts":1900000000}\nnope\n{"v":2}')).toMatchObject({ bad: 2, items: [{ ts: 1900000000000 }] });
  });
});

describe('legacy import', () => {
  it('keeps monthly totals exact and is re-runnable', () => {
    const r = rng(9);
    const entries = Array.from({ length: 50 }, (_, i) => ({ id: 'e' + i, amount: r.int(1, 99999) / 100, note: 'n', catId: 'c1', date: '2031-04-02', lent: i % 10 === 0, settled: i % 20 === 0 }));
    const res = importLegacy({ categories: [{ id: 'c1', name: 'C', cap: 10 }], months: { '2031-04': { salary: 100, entries } } });
    const s = apply(emptyState(), res.ops);
    apply(s, res.ops);
    for (const a of synthState(0).account.values()) s.account.set(a.id, a);
    expect(monthFlow(s, '2031-04').spent).toBe(res.totals['2031-04']);
    expect(res.totals['2031-04']).toBe(entries.filter((e) => !e.lent).reduce((n, e) => n + Math.round(e.amount * 100), 0));
  });
});

describe('packs, limits, gate', () => {
  it('rejects packs with unsafe or untested templates', () => {
    const t = { id: 't', institution: 'i', senderKeys: [], direction: 'debit', pattern: '(?<amt>\\d+)', tests: [{ input: '1', expect: { amt: '1' } }] };
    expect(validatePack(JSON.stringify({ version: 1, id: 'p', templates: [t] })).templates).toHaveLength(1);
    expect(() => validatePack(JSON.stringify({ version: 1, id: 'p', templates: [{ ...t, pattern: '(x+)+' }] }))).toThrow(/nested/);
    expect(() => validatePack(JSON.stringify({ version: 1, id: 'p', templates: [{ ...t, tests: [] }] }))).toThrow(/test/);
  });
  it('backs off exponentially after three failures', () => {
    expect([1, 2, 3, 4, 8].map(cooldownMs)).toEqual([0, 0, 2000, 4000, 64000]);
    expect(cooldownMs(100)).toBe(LIMITS.maxCooldownMs);
  });
  it('gate catches synthetic records and personal patterns', () => {
    const [m] = synthMessages(synthAccounts()[0]!, 1);
    expect(scanText(m!.body)).toContain('synthetic-record marker');
    expect(scanText(['someone', 'example.com'].join('@'))).toContain('email address');
    expect(scanText('call ' + '9'.repeat(10))).toContain('Indian mobile number');
    expect(scanText('plain source code', ['Source'])).toEqual(['denylist term #1']);
  });
});
