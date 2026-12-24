import { daysInMonth, localDate, monthOf, shiftMonth } from '../core/dates.ts';
import { balances, monthFlow, netWorth } from '../core/ledger.ts';
import { formatPaise } from '../core/money.ts';
import { findGaps, gapResolution } from '../core/reconcile.ts';
import { isMoney } from '../core/types.ts';
import { button, card, h } from './dom.ts';
import { name, txnRow } from './common.ts';
import { bubble, colorOf, iconOf, ring } from './icons.ts';
import { commit, session, state } from './session.ts';

export const monthLabel = (m: string) => {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return new Date(y, mo - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
};

const metric = (label: string, value: string, tone = '') => h('div', { class: 'metric' }, h('small', {}, label), h('b', { class: tone }, value));
const quick = (icon: string, label: string, href: string) => h('a', { class: 'tile', href }, h('span', { 'aria-hidden': 'true' }, icon), h('small', {}, label));
const head = (title: string, href?: string, link = 'View all') => h('div', { class: 'sechead' }, h('h2', {}, title), href && h('a', { class: 'chip', href }, link));

export function homeView() {
  const s = state(), month = session.month, today = localDate();
  const flow = monthFlow(s, month), bal = balances(s);
  const total = daysInMonth(month);
  const elapsed = month === monthOf(today) ? Number(today.slice(8)) : month < monthOf(today) ? total : 0;
  const burn = elapsed ? Math.round(flow.spent / elapsed) : 0;
  const prevMonth = shiftMonth(month, -1);
  // Same number of elapsed days, so a half-finished month compares fairly.
  const prev = [...monthFlow(s, prevMonth).daily].reduce((n, [d, v]) => (Number(d.slice(8)) <= elapsed ? n + v : n), 0);
  const settings = s.settings.get('settings');
  const expected = settings?.expectedIncome[month] ?? 0;
  const basis = expected || flow.earned;
  const left = basis - flow.spent;
  const pct = basis > 0 ? Math.round((flow.spent / basis) * 100) : 0;
  const daysLeft = month === monthOf(today) ? total - elapsed + 1 : 0;
  const top = [...flow.byCategory].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const stale = s.txn.size && (!settings?.lastBackup ? settings?.txnsSinceBackup : Date.now() - settings.lastBackup > 7 * 864e5 || settings.txnsSinceBackup > 50);
  const recent = [...s.txn.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
  const accounts = [...s.account.values()].filter((a) => isMoney(a.type) && (bal.get(a.id) ?? 0) !== 0);

  return [
    stale ? h('a', { class: 'banner warn', href: '#settings' }, 'Backup is overdue. Tap to back up.') : null,

    h('section', { class: 'card hero' },
      h('div', { class: 'hero-top' },
        h('div', {},
          h('small', { class: 'eyebrow' }, basis ? 'Left to spend' : 'Net worth'),
          h('div', { class: 'big' + (basis && left < 0 ? ' bad' : '') }, formatPaise(basis ? left : netWorth(s))),
          h('span', { class: 'pill ' + (!basis ? 'warn' : left < 0 ? 'bad' : pct >= 80 ? 'warn' : 'ok') },
            !basis ? 'Set expected income in Settings' : left < 0 ? `Over by ${formatPaise(-left)}` : pct >= 80 ? 'Tight this month' : 'On track')),
        ring(pct, 'spent')),
      h('div', { class: 'subcards' },
        metric(expected ? 'Expected income' : 'Received', formatPaise(basis)),
        metric('Spent', formatPaise(flow.spent)))),

    h('div', { class: 'tiles' },
      quick('➕', 'Add', '#add'), quick('📋', 'Paste', '#import'), quick('📊', 'Accounts', '#manage'), quick('💾', 'Backup', '#settings')),

    h('div', { class: 'metrics' },
      metric('Daily burn', formatPaise(burn)),
      metric('Safe / day', daysLeft && basis ? formatPaise(Math.max(0, Math.floor(left / daysLeft))) : '—'),
      metric('Projected', formatPaise(burn * total), basis && burn * total > basis ? 'bad' : '')),

    findGaps(s).slice(0, 3).map((g) =>
      card('',
        h('div', { class: 'gap' }, h('b', {}, `⚠ Balance gap · ${name(g.accountId)}`),
          h('p', {}, `${formatPaise(Math.abs(g.delta))} ${g.delta < 0 ? 'left' : 'entered'} without a record, ${g.from ? `between ${g.from} and ${g.to}` : `by ${g.to}`}.`)),
        h('div', { class: 'actions' },
          h('a', { class: 'btn', href: '#add' }, 'Add entry'),
          button('Charge', () => commit(gapResolution(g, 'charge'), 'gap')),
          button('Adjust', () => commit(gapResolution(g, 'adjust'), 'gap')),
          button('Ignore', () => commit(gapResolution(g, 'ignore'), 'gap'))))),

    flow.spent > 0 && top.length > 1 ? h('div', { class: 'insight' },
      h('small', {}, 'INSIGHT'),
      h('p', {}, `${name(top[0]![0])} and ${name(top[1]![0])} are ${Math.round(((top[0]![1] + top[1]![1]) / flow.spent) * 100)}% of spending. `,
        prev ? `${flow.spent >= prev ? 'Up' : 'Down'} ${formatPaise(Math.abs(flow.spent - prev))} on the same days of ${monthLabel(prevMonth)}.` : '')) : null,

    top.length ? h('section', { class: 'card' }, head('Categories', '#manage', 'Budgets'), top.slice(0, 8).map(([id, v]) => {
      const budget = s.account.get(id)?.budget;
      const share = Math.round((v / (budget || flow.spent)) * 100);
      return h('div', { class: 'catline' },
        bubble(iconOf(s.account.get(id)), colorOf(id)),
        h('div', { class: 'grow' },
          h('div', { class: 'between' }, h('span', {}, name(id)),
            h('span', {}, h('b', { class: budget && share >= 100 ? 'bad' : budget && share >= 80 ? 'warn' : '' }, formatPaise(v)),
              h('small', {}, budget ? ` / ${formatPaise(budget)}` : ` · ${share}%`))),
          h('progress', { class: colorOf(id), max: 100, value: Math.max(0, Math.min(100, share)) })));
    })) : null,

    accounts.length ? h('section', { class: 'card' }, head('Accounts', '#manage', 'Manage'),
      h('div', { class: 'accounts' }, accounts.map((a) =>
        h('div', { class: 'acct' }, h('small', {}, `${iconOf(a)} ${a.name}`), h('b', { class: (bal.get(a.id) ?? 0) < 0 ? 'bad' : '' }, formatPaise(bal.get(a.id) ?? 0)))))) : null,

    h('section', { class: 'card' }, head('Recent', '#log'),
      recent.map((t) => txnRow(t, () => (location.hash = 'edit=' + t.id))),
      !s.txn.size && h('div', { class: 'empty' }, h('p', {}, 'No entries yet.'), h('a', { class: 'btn primary', href: '#add' }, 'Add your first expense')))
  ];
}
