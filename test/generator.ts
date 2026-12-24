// Synthetic data, built at run time from a seed. Nothing here is real and nothing is written to disk.
// Every record carries a marker that scripts/gate.mjs refuses to let into git.
import { defaultAccounts, expense, income, transfer } from '../src/core/ledger.ts';
import { emptyState, OPENING, type Account, type Incoming, type Op, type State, type Txn } from '../src/core/types.ts';
import { plainAmount } from '../src/core/money.ts';

export function rng(seed = 1) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  return { next, int, pick: <T>(list: T[]) => list[int(0, list.length - 1)]!, digits: (n: number) => Array.from({ length: n }, () => int(0, 9)).join('') };
}

const tag = (r: ReturnType<typeof rng>) => 'SYNTH-' + r.int(0x100000, 0xffffff).toString(16);
const pad = (n: number) => String(n).padStart(2, '0');

export function synthAccounts(seed = 1): Account[] {
  const r = rng(seed);
  return ['Alpha', 'Beta'].map((name, i) => ({ id: `syn-bank-${i}`, name: `${name} ${tag(r)}`, type: 'bank' as const, institution: `${name}bank`, last4: r.digits(4) }));
}

export function synthState(count: number, seed = 1): State {
  const r = rng(seed);
  const state = emptyState();
  for (const a of [...defaultAccounts(), ...synthAccounts(seed)]) state.account.set(a.id, a);
  const cats = ['exp-food', 'exp-travel', 'exp-bills', 'exp-shopping'];
  for (let i = 0; i < count; i++) {
    const bank = `syn-bank-${r.int(0, 1)}`, other = bank === 'syn-bank-0' ? 'syn-bank-1' : 'syn-bank-0';
    const amt = r.int(100, 500000), roll = r.next();
    const t: Txn = {
      id: `syn-${i}`,
      date: `2031-${pad(r.int(1, 12))}-${pad(r.int(1, 28))}`,
      postings: roll < 0.08 ? transfer(bank, other, amt) : roll < 0.15 ? income(bank, 'inc-uncategorized', amt) : expense(bank, r.pick(cats), amt),
      note: `${tag(r)} item`,
      merchant: `${tag(r)} shop`,
      ref: r.digits(12),
      status: 'posted',
      sources: ['manual'],
      rawIds: []
    };
    state.txn.set(t.id, t);
  }
  return state;
}

export const stateOps = (s: State): Op[] => (['account', 'txn'] as const).flatMap((t) => [...s[t].values()].map((v) => ({ t, id: v.id, v }) as Op));

/** Messages with unique refs and a consistent running balance for one synthetic account. */
export function synthMessages(account: Account, count: number, seed = 2): Incoming[] {
  const r = rng(seed);
  let balance = 5_000_000_000; // never goes negative within test sizes
  const out: Incoming[] = [];
  for (let i = 0; i < count; i++) {
    const amt = r.int(100, 90000);
    balance -= amt;
    const day = 1 + Math.floor((i / count) * 27);
    out.push({
      src: 'sms',
      sender: `XX-${account.institution!.toUpperCase()}-T`,
      ts: Date.UTC(2031, 2, day, 6, 0, i % 60) + i * 1000,
      body: `${account.institution} A/c XX${account.last4} debited by Rs ${plainAmount(amt)} on ${pad(day)}-03-31 to ${tag(r)} store. UPI Ref ${String(100000000000 + i)}. Avl Bal Rs ${plainAmount(balance)}`
    });
  }
  return out;
}

export const toJsonl = (items: Incoming[]) => items.map((m) => JSON.stringify({ v: 1, ...m })).join('\n');

export const synthOtp = (seed = 3) => `${rng(seed).digits(6)} is your OTP for a payment of Rs ${rng(seed).int(100, 999)}. Do not share it.`;

/** A ledger with an opening balance, one missing debit (gap) and an open review item. */
export function synthScenario(seed = 4): State {
  const s = synthState(0, seed);
  const id = 'syn-bank-0';
  s.txn.set('syn-open', { id: 'syn-open', date: '2031-01-01', postings: income(id, OPENING, 1_000_000), note: 'opening', status: 'posted', sources: ['manual'], rawIds: [] });
  s.anchor.set('syn-anchor', { id: 'syn-anchor', accountId: id, date: '2031-01-05', balance: 987_600, source: 'manual' });
  s.review.set('syn-review', { id: 'syn-review', code: 10, state: 'open' });
  return s;
}
