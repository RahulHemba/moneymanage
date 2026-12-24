// Fake ledger for trying the UI. Built at run time, dated around today, never stored in the repo.
// Loaded only by the dev server and the LAN test build (see __DEMO__); the published build excludes it.
import { localDate, shiftMonth } from '../src/core/dates.ts';
import { expense, income, transfer } from '../src/core/ledger.ts';
import { OPENING, UNCAT_EXPENSE, type Op, type Posting, type Txn } from '../src/core/types.ts';
import { rng } from './generator.ts';

export function demoOps(seed = Date.now() % 100000): Op[] {
  const r = rng(seed);
  const marker = 'SYNTH-' + r.int(0x100000, 0xffffff).toString(16);
  const today = localDate();
  const month = today.slice(0, 7);
  const day = Number(today.slice(8));
  const on = (m: string, d: number) => `${m}-${String(Math.max(1, Math.min(28, d))).padStart(2, '0')}`;
  const ops: Op[] = [];
  const account = (id: string, name: string, type: 'bank' | 'card' | 'wallet' | 'receivable', last4?: string) =>
    ops.push({ t: 'account', id, v: { id, name, type, last4, institution: last4 ? name.split(' ')[1] : undefined } });
  account('demo-bank', 'Demo Bank', 'bank', r.digits(4));
  account('demo-card', 'Demo Card', 'card', r.digits(4));
  account('demo-wallet', 'Demo Wallet', 'wallet');
  account('acc-lent', 'Lent / owed to me', 'receivable');
  for (const [id, budget] of [['exp-food', 600000], ['exp-travel', 250000], ['exp-bills', 1500000], ['exp-shopping', 800000]] as const) {
    const name = { 'exp-food': 'Food', 'exp-travel': 'Travel', 'exp-bills': 'Bills & utilities', 'exp-shopping': 'Shopping' }[id];
    ops.push({ t: 'account', id, v: { id, name, type: 'expense', budget } });
  }

  let n = 0;
  const txn = (date: string, note: string, postings: Posting[], status: Txn['status'] = 'posted') => {
    const id = `demo-${n++}`;
    ops.push({ t: 'txn', id, v: { id, date, note, merchant: note, postings, status, sources: ['manual'], rawIds: [], tags: [marker] } });
    return id;
  };
  txn(on(shiftMonth(month, -1), 1), 'Opening balance', income('demo-bank', OPENING, 4_000_000));

  const shops: [string, string, number, number][] = [
    ['Demo Cafe', 'exp-food', 40, 260], ['Demo Kitchen', 'exp-food', 120, 620], ['Demo Cabs', 'exp-travel', 60, 340],
    ['Demo Metro', 'exp-travel', 20, 60], ['Demo Mart', 'exp-shopping', 150, 1400], ['Demo Pharmacy', 'exp-health', 80, 700]
  ];
  for (const [m, days] of [[shiftMonth(month, -1), 28], [month, day]] as const) {
    txn(on(m, 1), 'Demo salary', income('demo-bank', 'inc-uncategorized', 5_500_000));
    txn(on(m, 2), 'Demo rent', expense('demo-bank', 'exp-bills', 1_200_000));
    txn(on(m, 3), 'Demo broadband', expense('demo-card', 'exp-bills', 79_900));
    txn(on(m, 4), 'Wallet top-up', transfer('demo-bank', 'demo-wallet', 1_000_000));
    txn(on(m, 5), 'Cash withdrawal', transfer('demo-bank', 'acc-cash', 1_200_000));
    for (let i = 0; i < days * 1.5; i++) {
      const [name, cat, lo, hi] = r.pick(shops);
      txn(on(m, r.int(1, days)), name, expense(r.pick(['demo-bank', 'demo-bank', 'demo-card', 'demo-wallet', 'acc-cash']), cat, r.int(lo, hi) * 100));
    }
  }
  txn(today, 'Demo friend', transfer('demo-bank', 'acc-lent', 50_000));

  const pending = txn(today, 'Demo Store', expense('demo-bank', UNCAT_EXPENSE, r.int(200, 900) * 100), 'provisional');
  ops.push({ t: 'review', id: 'demo-r1', v: { id: 'demo-r1', code: 20, state: 'open', txnId: pending } });
  ops.push({ t: 'review', id: 'demo-r2', v: { id: 'demo-r2', code: 12, state: 'open', draft: {
    cls: 'TXN', src: 'paste', body: `INR 349 debited. Ref ${r.digits(12)} (${marker})`, date: today, dateAssumed: true,
    amount: 34900, direction: 'debit', template: false, confidence: 45
  } } });

  // Reported balance a little below the ledger, so a gap card shows.
  let balance = 0;
  for (const o of ops) if (o.t === 'txn') for (const p of o.v!.postings) if (p.a === 'demo-bank') balance += p.amt;
  ops.push({ t: 'anchor', id: 'demo-anchor', v: { id: 'demo-anchor', accountId: 'demo-bank', date: today, balance: balance - 17_700, source: 'manual' } });
  ops.push({ t: 'settings', id: 'settings', v: { id: 'settings', expectedIncome: { [month]: 5_500_000 }, txnsSinceBackup: 0, lastBackup: Date.now() } });
  return ops;
}
