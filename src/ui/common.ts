import { legs } from '../core/ledger.ts';
import { dayDiff, localDate } from '../core/dates.ts';
import { formatPaise, parsePaise } from '../core/money.ts';
import { isMoney, type Account, type Txn } from '../core/types.ts';
import { h } from './dom.ts';
import { bubble, colorOf, iconOf } from './icons.ts';
import { state } from './session.ts';

const list = (test: (a: Account) => boolean): [string, string][] =>
  [...state().account.values()].filter(test).map((a) => [a.id, a.name]);
export const moneyAccounts = () => list((a) => isMoney(a.type));
export const categories = (type: 'expense' | 'income') => list((a) => a.type === type);
export const name = (id: string) => state().account.get(id)?.name ?? '?';

export function amountOf(value: string): number {
  const p = parsePaise(value);
  if (!p || p < 0) throw new Error('enter an amount above zero, like 120 or 120.50');
  return p;
}

export function dayLabel(date: string): string {
  const ago = dayDiff(localDate(), date);
  if (ago === 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: y === new Date().getFullYear() ? undefined : 'numeric' });
}

export function txnRow(t: Txn, onclick?: () => void, showDate = true) {
  const { money, cats } = legs(state(), t);
  const transferLike = money.length > 1;
  const value = transferLike ? Math.abs(money[0]!.amt) : money.reduce((s, p) => s + p.amt, 0);
  const meta = transferLike
    ? `${name(money.find((p) => p.amt < 0)!.a)} → ${name(money.find((p) => p.amt > 0)!.a)}`
    : `${cats.map((c) => name(c.a)).join(', ')} · ${money.map((m) => name(m.a)).join(', ')}`;
  const key = transferLike ? 'transfer' : cats[0]?.a ?? '';
  return h('button', { type: 'button', class: 'row', onclick },
    bubble(transferLike ? '🔁' : iconOf(state().account.get(key)), colorOf(key)),
    h('span', { class: 'grow' }, h('b', {}, t.note),
      h('small', {}, showDate ? `${dayLabel(t.date)} · ${meta}` : meta),
      t.status === 'provisional' && h('small', { class: 'tag' }, 'to confirm')),
    h('span', { class: transferLike ? 'amt muted' : value < 0 ? 'amt' : 'amt in' }, (value > 0 && !transferLike ? '+' : '') + formatPaise(value)));
}
