// Add or edit, shown as a bottom sheet: expense (with splits), income, transfer, lent.
import { localDate } from '../core/dates.ts';
import { expense, income, legs, split, transfer } from '../core/ledger.ts';
import { plainAmount } from '../core/money.ts';
import { learn } from '../core/review.ts';
import { uid, type Op, type Txn } from '../core/types.ts';
import { button, field, h, input, run, select } from './dom.ts';
import { amountOf, categories, moneyAccounts } from './common.ts';
import { colorOf, iconOf } from './icons.ts';
import { commit, state } from './session.ts';

/** Buttons that drive a hidden <select>, which stays the source of truth. */
function chooser(sel: HTMLSelectElement, cls: string, render: (o: HTMLOptionElement) => (Node | string)[], changed?: () => void) {
  const box = h('div', { class: cls, role: 'radiogroup' });
  const items = [...sel.options].map((o) => {
    const b = h('button', { type: 'button', role: 'radio', onclick: () => { sel.value = o.value; paint(); changed?.(); } }, render(o));
    box.append(b);
    return [b, o.value] as const;
  });
  const paint = () => items.forEach(([b, v]) => {
    b.className = sel.value === v ? 'on' : '';
    b.setAttribute('aria-checked', String(sel.value === v));
  });
  paint();
  return box;
}

/** Your own most frequent notes: nothing is preset. */
function frequentNotes() {
  const count = new Map<string, number>();
  for (const t of state().txn.values()) if (t.merchant && t.note !== 'Transfer') count.set(t.note, (count.get(t.note) ?? 0) + 1);
  return [...count].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n]) => n);
}

export function entryView(id?: string) {
  const s = state();
  const old = id ? s.txn.get(id) : undefined;
  const parts = old ? legs(s, old) : undefined;
  const money = parts?.money ?? [], cats = parts?.cats ?? [];
  const oldKind = !old ? 'expense' : money.length > 1
    ? (money.some((p) => s.account.get(p.a)?.type === 'receivable') ? 'lent' : 'transfer')
    : s.account.get(cats[0]?.a ?? '')?.type === 'income' ? 'income' : 'expense';
  const source = money.find((p) => p.amt < 0) ?? money[0], target = money.find((p) => p.amt > 0);

  const kind = select([['expense', 'Expense'], ['income', 'Income'], ['transfer', 'Transfer'], ['lent', 'Lent']], oldKind);
  const total = money.length > 1 ? Math.abs(money[0]!.amt) : cats.reduce((n, p) => n + Math.abs(p.amt), 0);
  const amount = input({ inputMode: 'decimal', class: 'amount', placeholder: '0', value: old ? plainAmount(total) : '' });
  const note = input({ value: old?.note ?? '', maxLength: 200, placeholder: 'What was it for?' });
  const date = input({ type: 'date', value: old?.date ?? localDate() });
  const from = select(moneyAccounts(), source?.a ?? 'acc-cash');
  const to = select(moneyAccounts().filter(([a]) => s.account.get(a)?.type !== 'receivable'), target?.a);
  const category = select(categories('expense'), cats[0]?.a, { hidden: true });
  const incomeCat = select(categories('income'), cats[0]?.a);
  const always = input({ type: 'checkbox' });
  const splits = h('div', {});
  const splitRows: { c: HTMLSelectElement; a: HTMLInputElement }[] = [];
  const addSplit = (cat?: string, amt?: number) => {
    const row = { c: select(categories('expense'), cat), a: input({ inputMode: 'decimal', placeholder: 'Amount', value: amt ? plainAmount(amt) : '' }) };
    splitRows.push(row);
    splits.append(h('div', { class: 'split' }, row.c, row.a));
  };
  for (const p of cats.slice(1)) addSplit(p.a, p.amt);

  const tiles = chooser(category, 'cattiles', (o) => [h('span', { 'aria-hidden': 'true', class: colorOf(o.value) }, iconOf(s.account.get(o.value))), h('small', {}, o.text)]);
  const chips = h('div', { class: 'chips' }, frequentNotes().map((n) => h('button', { type: 'button', class: 'chip', onclick: () => (note.value = n) }, n)));

  const fields = {
    from: field('From', from), to: field('To', to), category: h('div', {}, h('small', { class: 'eyebrow' }, 'Category'), tiles, category), income: field('Category', incomeCat),
    splits: h('div', {}, splits, button('+ Split into another category', () => addSplit(), 'link')),
    always: h('label', { class: 'check' }, always, 'Always use this category for this note')
  };
  const sync = () => {
    const k = kind.value;
    fields.from.firstElementChild!.textContent = k === 'income' ? 'Into' : 'From';
    fields.to.hidden = k !== 'transfer';
    fields.category.hidden = fields.splits.hidden = fields.always.hidden = k !== 'expense';
    fields.income.hidden = k !== 'income';
  };
  const tabs = chooser(kind, 'seg', (o) => [o.text], sync);
  sync();

  const save = async () => {
    const total = amountOf(amount.value);
    const ops: Op[] = [];
    let postings;
    if (kind.value === 'income') postings = income(from.value, incomeCat.value, total);
    else if (kind.value === 'transfer') {
      if (from.value === to.value) throw new Error('pick two different accounts');
      postings = transfer(from.value, to.value, total);
    } else if (kind.value === 'lent') {
      if (!s.account.has('acc-lent')) ops.push({ t: 'account', id: 'acc-lent', v: { id: 'acc-lent', name: 'Lent / owed to me', type: 'receivable' } });
      postings = transfer(from.value, 'acc-lent', total);
    } else {
      const extra = splitRows.filter((r) => r.a.value.trim()).map((r) => ({ a: r.c.value, amt: amountOf(r.a.value) }));
      const rest = total - extra.reduce((n, p) => n + p.amt, 0);
      if (rest <= 0) throw new Error('split parts must be smaller than the total');
      postings = extra.length ? split(from.value, [{ a: category.value, amt: rest }, ...extra]) : expense(from.value, category.value, total);
    }
    const text = note.value.trim() || (kind.value === 'expense' ? category.selectedOptions[0]!.text : kind.selectedOptions[0]!.text);
    const t: Txn = {
      ...(old ?? { id: uid(), sources: ['manual'], rawIds: [] }),
      date: date.value || localDate(), postings, note: text, status: 'posted',
      merchant: old?.merchant ?? (note.value.trim() || undefined)
    };
    ops.push({ t: 'txn', id: t.id, v: t });
    if (kind.value === 'expense' && (always.checked || old)) ops.push(...learn(s, t.merchant, category.value, always.checked));
    location.hash = 'home';
    await commit(ops, old ? 'edit' : 'add');
  };

  const form = h('form', { onsubmit: (e: Event) => { e.preventDefault(); void run(save); } },
    tabs, h('label', { class: 'amountbox' }, h('span', {}, '₹'), amount),
    note, chips, fields.category, fields.income,
    h('div', { class: 'two' }, fields.from, field('Date', date)), fields.to, fields.splits, fields.always,
    h('button', { type: 'submit', class: 'primary full' }, old ? 'Save changes' : 'Save'),
    old && button('Delete entry', async () => {
      location.hash = 'log';
      await commit([{ t: 'txn', id: old.id, v: null }], 'delete', 'Deleted. Undo is on the History screen.');
    }, 'danger full'),
    old?.rawIds.map((r) => s.raw.get(r)).map((r) => r && h('p', { class: 'source' }, `${r.src}: ${r.body}`)));

  return { title: old ? 'Edit entry' : 'New entry', body: form, focus: old ? undefined : amount };
}
