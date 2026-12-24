// Accounts, balances, categories, rules and local packs.
import { localDate } from '../core/dates.ts';
import { expense, income } from '../core/ledger.ts';
import { plainAmount, parsePaise } from '../core/money.ts';
import { validatePack } from '../core/pack.ts';
import { unsafePattern } from '../core/parse.ts';
import { applyRule, ruleHits } from '../core/review.ts';
import { isMoney, OPENING, uid, type Account, type AccountType, type Op, type Rule } from '../core/types.ts';
import { button, card, field, h, input, pickFile, select, toast } from './dom.ts';
import { amountOf, categories, moneyAccounts, name } from './common.ts';
import { commit, state, testTemplates } from './session.ts';

const TYPES: [string, string][] = [['bank', 'Bank'], ['card', 'Credit card'], ['cash', 'Cash'], ['wallet', 'Wallet'], ['upi_lite', 'UPI Lite'], ['receivable', 'Owed to me'], ['expense', 'Expense category'], ['income', 'Income category']];

function accountForm(a?: Account) {
  const s = state();
  const nm = input({ value: a?.name ?? '', maxLength: 60 });
  const type = select(TYPES, a?.type ?? 'bank', { disabled: !!a });
  const inst = input({ value: a?.institution ?? '', placeholder: 'word your bank uses in messages' });
  const last4 = input({ value: a?.last4 ?? '', inputMode: 'numeric', maxLength: 4 });
  const vpa = input({ value: a?.vpa ?? '' });
  const budget = input({ value: a?.budget ? plainAmount(a.budget) : '', inputMode: 'decimal' });
  const balance = input({ inputMode: 'decimal', placeholder: 'as your bank shows it today' });
  const money = !a || isMoney(a.type);
  return h('details', { class: 'card' }, h('summary', {}, a ? a.name : '+ New account or category'),
    field('Name', nm), field('Type', type),
    money && [field('Bank / provider word', inst), field('Last 4 digits', last4), field('Your UPI id', vpa), field(a ? 'Report current balance (₹)' : 'Opening balance (₹)', balance)],
    (!a || a.type === 'expense') && field('Monthly budget (₹)', budget),
    button('Save', async () => {
      if (!nm.value.trim()) throw new Error('give it a name');
      const next: Account = {
        id: a?.id ?? uid(), emoji: a?.emoji, name: nm.value.trim(), type: type.value as AccountType,
        institution: inst.value.trim() || undefined, last4: last4.value.trim() || undefined,
        vpa: vpa.value.trim().toLowerCase() || undefined,
        budget: budget.value.trim() ? amountOf(budget.value) : undefined
      };
      const ops: Op[] = [{ t: 'account', id: next.id, v: next }];
      if (balance.value.trim() && isMoney(next.type)) {
        const value = parsePaise(balance.value);
        if (value === undefined) throw new Error('balance is not a number');
        if (a) {
          const id = `${next.id}|${localDate()}|${value}`;
          ops.push({ t: 'anchor', id, v: { id, accountId: next.id, date: localDate(), balance: value, source: 'manual' } });
        } else if (value !== 0) {
          const id = uid();
          ops.push({ t: 'txn', id, v: {
            id, date: localDate(), note: 'Opening balance', status: 'posted', sources: ['manual'], rawIds: [],
            postings: value > 0 ? income(next.id, OPENING, value) : expense(next.id, OPENING, -value)
          } });
          if (!s.account.has(OPENING)) ops.push({ t: 'account', id: OPENING, v: { id: OPENING, name: 'Opening balances', type: 'equity' } });
        }
      }
      await commit(ops, 'account');
    }, 'primary'));
}

function rulesCard() {
  const s = state();
  const field_ = select([['merchant', 'Merchant / note'], ['vpa', 'UPI id'], ['body', 'Message text']]);
  const op = select([['contains', 'contains'], ['word', 'has the word'], ['equals', 'is exactly'], ['regex', 'matches regex (advanced)']]);
  const value = input({ maxLength: 200 });
  const action = select([...categories('expense'), ...categories('income'), ['!ignore', 'Ignore these messages']]);
  const make = (): Rule => {
    const v = value.value.trim();
    if (!v) throw new Error('enter something to match');
    if (op.value === 'regex') { const why = unsafePattern(v); if (why) throw new Error(why); }
    const ignore = action.value === '!ignore';
    return {
      id: uid(), name: `${field_.value} ${op.value} ${v}`, field: field_.value as Rule['field'], op: op.value as Rule['op'], value: v,
      categoryId: ignore ? undefined : action.value, ignore: ignore || undefined, priority: 0, enabled: true
    };
  };
  const dry = () => {
    const rule = make();
    if (rule.op === 'regex') throw new Error('preview on history is off for regex rules');
    return rule;
  };
  return card('Rules',
    h('p', { class: 'muted' }, 'Manual edits beat rules; rules beat remembered merchants and pack dictionaries.'),
    [...s.rule.values()].map((r) => h('div', { class: 'cat' },
      h('span', {}, r.name), h('span', {}, r.ignore ? 'ignore' : name(r.categoryId!)),
      h('div', { class: 'actions' },
        button(r.enabled ? 'Disable' : 'Enable', () => commit([{ t: 'rule', id: r.id, v: { ...r, enabled: !r.enabled } }], 'rule')),
        button('Delete', () => commit([{ t: 'rule', id: r.id, v: null }], 'rule'), 'danger')))),
    field('When', field_), field('', op), field('Value', value), field('Then', action),
    h('div', { class: 'actions' },
      button('Preview matches', () => toast(`${ruleHits(s, dry()).length} past entries match`)),
      button('Add rule', () => { const r = make(); return commit([{ t: 'rule', id: r.id, v: r }], 'rule'); }, 'primary'),
      button('Add and apply to past', () => {
        const r = dry();
        return commit([{ t: 'rule', id: r.id, v: r }, ...applyRule(s, r)], 'rule + apply');
      })));
}

function packsCard() {
  const s = state();
  return card('Bank templates and dictionary',
    h('p', { class: 'muted' }, 'Local JSON files. They stay encrypted on this device and never go into the app’s code.'),
    [...s.pack.values()].map((p) => h('div', { class: 'cat' },
      h('span', {}, p.id), h('span', {}, `${p.templates.length} templates, ${p.dictionary.length} words`),
      button('Remove', () => commit([{ t: 'pack', id: p.id, v: null }], 'pack'), 'danger'))),
    button('Import pack', async () => {
      const pack = validatePack((await pickFile('.json,application/json', 500_000)).text);
      await testTemplates(pack.templates);
      await commit([{ t: 'pack', id: pack.id, v: pack }], 'pack', 'Pack imported and tested');
    }));
}

export function manageView() {
  const s = state();
  const list = [...s.account.values()].filter((a) => a.type !== 'equity');
  return [
    accountForm(),
    moneyAccounts().map(([id]) => accountForm(s.account.get(id))),
    h('h2', {}, 'Categories'),
    list.filter((a) => !isMoney(a.type)).map(accountForm),
    rulesCard(),
    packsCard()
  ];
}
