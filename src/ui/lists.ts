// Needs Review queue and the searchable log.
import { localDate } from '../core/dates.ts';
import { legs } from '../core/ledger.ts';
import { formatPaise, plainAmount } from '../core/money.ts';
import { close, mergeDuplicate, mergeTransfer, resolve } from '../core/review.ts';
import { isMoney, UNCAT_EXPENSE, UNCAT_INCOME, type Review, type ReviewCode } from '../core/types.ts';
import { button, card, field, h, input, select } from './dom.ts';
import { amountOf, categories, dayLabel, moneyAccounts, name, txnRow } from './common.ts';
import { commit, session, state } from './session.ts';

const REASONS: Record<ReviewCode, string> = {
  10: 'Could not read it', 11: 'Money in or out?', 12: 'Which account?', 13: 'Date was assumed',
  20: 'Please confirm', 30: 'Possible duplicate', 31: 'Possible transfer', 50: 'Reversal / refund'
};
const PAGE = 30;

function item(r: Review) {
  const s = state(), d = r.draft, t = r.txnId ? s.txn.get(r.txnId) : undefined;
  const parts = t && legs(s, t);
  const raw = r.rawId ? s.raw.get(r.rawId) : undefined;
  // entries already in the ledger carry no draft: prefill from the entry itself
  const posted = parts?.money[0]?.amt;
  const paise = d?.amount ?? (posted ? Math.abs(posted) : undefined);
  const direction = select([['debit', 'Money out'], ['credit', 'Money in']], d?.direction ?? (posted && posted > 0 ? 'credit' : 'debit'));
  const amount = input({ inputMode: 'decimal', value: paise ? plainAmount(paise) : '' });
  const date = input({ type: 'date', value: t?.date ?? d?.date ?? localDate() });
  const account = select(moneyAccounts(), parts?.money[0]?.a ?? d?.accountId);
  const category = select(
    [...categories('expense'), ...categories('income'), ...moneyAccounts().map(([id, n]): [string, string] => [id, `Transfer: ${n}`])],
    parts?.cats[0]?.a ?? d?.categoryId ?? (d?.direction === 'credit' ? UNCAT_INCOME : UNCAT_EXPENSE));
  const always = input({ type: 'checkbox' });
  const other = r.otherTxnId ? s.txn.get(r.otherTxnId) : undefined;

  return card(REASONS[r.code],
    h('p', { class: 'source' }, raw?.body ?? d?.body ?? ''),
    other && [h('p', { class: 'muted' }, 'Looks related to:'), txnRow(other)],
    h('details', { open: r.code !== 30 && r.code !== 31 }, h('summary', {}, 'Details'),
      field('Direction', direction), field('Amount (₹)', amount), field('Date', date), field('Account', account), field('Category', category),
      d?.merchant && h('label', { class: 'check' }, always, `Always use for ${d.merchant}`)),
    h('div', { class: 'actions' },
      r.code === 31 && button('It is one transfer', () => commit(mergeTransfer(s, r), 'transfer'), 'primary'),
      r.code === 30 && button('Same payment', () => commit(mergeDuplicate(s, r), 'duplicate'), 'primary'),
      button(r.code === 30 ? 'Separate payment' : 'Confirm', () => {
        if (!s.account.has(account.value) || account.value === category.value) throw new Error('pick two different accounts');
        const cat = s.account.get(category.value)!;
        const money = isMoney(cat.type);
        return commit(resolve(s, r, {
          accountId: account.value, categoryId: category.value, amount: amountOf(amount.value),
          direction: direction.value as 'debit' | 'credit', date: date.value, remember: always.checked && !money
        }), 'review');
      }),
      button('Ignore', () => commit([close(r, 'ignored'), ...(t?.status === 'provisional' && r.code !== 31 ? [{ t: 'txn' as const, id: t.id, v: null }] : [])], 'ignore', 'Ignored. Undo is on the Log screen.'))),
    d?.amount && !t ? h('p', { class: 'muted' }, `Not in the ledger yet: ${formatPaise(d.amount)}`) : t && h('p', { class: 'muted' }, `In the ledger as ${parts!.money.map((m) => name(m.a)).join(' → ')}`));
}

export function reviewView() {
  const open = [...state().review.values()].filter((r) => r.state === 'open');
  return [
    open.length ? h('p', { class: 'muted' }, `${open.length} waiting`) : null,
    open.slice(0, PAGE).map(item),
    open.length > PAGE && h('p', { class: 'muted' }, `${open.length - PAGE} more after these.`),
    !open.length && h('p', { class: 'muted' }, 'All clear.')
  ];
}

let query = '';
let limit = 50;

export function logView() {
  const results = h('div', {});
  const draw = () => {
    const s = state(), q = query.toLowerCase();
    const hits = [...s.txn.values()]
      .filter((t) => !q || `${t.date} ${t.note} ${t.merchant ?? ''} ${t.ref ?? ''} ${(t.tags ?? []).join(' ')} ${t.postings.map((p) => `${name(p.a)} ${plainAmount(Math.abs(p.amt))}`).join(' ')}`.toLowerCase().includes(q))
      .sort((a, b) => b.date.localeCompare(a.date));
    results.replaceChildren(
      h('p', { class: 'muted' }, `${hits.length} entries`),
      ...hits.slice(0, limit).flatMap((t, i) => [
        ...(i === 0 || hits[i - 1]!.date !== t.date ? [h('div', { class: 'day' }, h('span', {}, dayLabel(t.date)))] : []),
        txnRow(t, () => (location.hash = 'edit=' + t.id), false)
      ]),
      ...(hits.length > limit ? [button('Show more', () => { limit += 100; draw(); })] : []));
  };
  const search = input({ type: 'search', placeholder: 'Search note, amount, category, date…', value: query, oninput: () => { query = search.value; limit = 50; draw(); } });
  draw();
  const last = session.vault.log.at(-1);
  return [card('', search, last && button(`Undo last: ${last.label}`, async () => { await session.vault.undo(); session.render(); }), results)];
}
