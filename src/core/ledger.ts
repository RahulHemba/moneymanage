import { assertPaise } from './money.ts';
import { monthOf } from './dates.ts';
import {
  isMoney, OPENING, UNASSIGNED, UNCAT_EXPENSE, UNCAT_INCOME,
  type Account, type Op, type Posting, type State, type Txn
} from './types.ts';

export function assertBalanced(postings: Posting[]): void {
  if (postings.length < 2) throw new Error('a transaction needs at least two postings');
  let sum = 0;
  for (const p of postings) sum += assertPaise(p.amt);
  if (sum !== 0) throw new Error('postings do not sum to zero');
}

export const expense = (from: string, cat: string, amt: number): Posting[] => [{ a: from, amt: -amt }, { a: cat, amt }];
export const income = (to: string, cat: string, amt: number): Posting[] => [{ a: to, amt }, { a: cat, amt: -amt }];
export const transfer = (from: string, to: string, amt: number): Posting[] => [{ a: from, amt: -amt }, { a: to, amt }];
export function split(from: string, parts: { a: string; amt: number }[]): Posting[] {
  const total = parts.reduce((s, p) => s + p.amt, 0);
  return [{ a: from, amt: -total }, ...parts];
}

export function defaultAccounts(): Account[] {
  return [
    { id: UNASSIGNED, name: 'Unassigned', type: 'cash' },
    { id: 'acc-cash', name: 'Cash', type: 'cash' },
    { id: UNCAT_EXPENSE, name: 'Uncategorized', type: 'expense' },
    { id: UNCAT_INCOME, name: 'Other income', type: 'income' },
    { id: 'exp-food', name: 'Food', type: 'expense' },
    { id: 'exp-travel', name: 'Travel', type: 'expense' },
    { id: 'exp-bills', name: 'Bills & utilities', type: 'expense' },
    { id: 'exp-shopping', name: 'Shopping', type: 'expense' },
    { id: 'exp-health', name: 'Health', type: 'expense' },
    { id: 'exp-charges', name: 'Bank charges', type: 'expense' },
    { id: OPENING, name: 'Opening balances', type: 'equity' }
  ];
}
export const defaultOps = (): Op[] => defaultAccounts().map((v) => ({ t: 'account', id: v.id, v }));

export interface Flow { spent: number; earned: number; byCategory: Map<string, number>; daily: Map<string, number> }

/** Transfers and receivables never count: only expense/income postings do. */
export function monthFlow(state: State, month: string): Flow {
  const f: Flow = { spent: 0, earned: 0, byCategory: new Map(), daily: new Map() };
  for (const t of state.txn.values()) {
    if (monthOf(t.date) !== month) continue;
    for (const p of t.postings) {
      const type = state.account.get(p.a)?.type;
      if (type === 'expense') {
        f.spent += p.amt;
        f.byCategory.set(p.a, (f.byCategory.get(p.a) ?? 0) + p.amt);
        f.daily.set(t.date, (f.daily.get(t.date) ?? 0) + p.amt);
      } else if (type === 'income') f.earned -= p.amt;
    }
  }
  return f;
}

export function balances(state: State, upto = '9999-12-31'): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of state.txn.values()) {
    if (t.date > upto) continue;
    for (const p of t.postings) out.set(p.a, (out.get(p.a) ?? 0) + p.amt);
  }
  return out;
}

export function netWorth(state: State): number {
  let sum = 0;
  for (const [id, amt] of balances(state)) {
    const a = state.account.get(id);
    if (a && isMoney(a.type)) sum += amt;
  }
  return sum;
}

/** The money leg and the other leg of a simple two-posting txn. */
export function legs(state: State, t: Txn) {
  const money = t.postings.filter((p) => isMoney(state.account.get(p.a)?.type ?? 'expense'));
  const cats = t.postings.filter((p) => !money.includes(p));
  return { money, cats };
}
