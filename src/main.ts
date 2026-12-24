import './ui/style.css';
import { shiftMonth } from './core/dates.ts';
import { authView } from './ui/auth.ts';
import { button, h, run, toast } from './ui/dom.ts';
import { entryView } from './ui/entry.ts';
import { homeView, monthLabel } from './ui/home.ts';
import { importView } from './ui/importer.ts';
import { logView, reviewView } from './ui/lists.ts';
import { manageView } from './ui/manage.ts';
import { demo, session } from './ui/session.ts';
import { settingsView } from './ui/settings.ts';
import { scriptUrl } from './ui/tt.ts';

const AUTO_LOCK_MS = 3 * 60_000;
const root = document.getElementById('app')!;
const views: Record<string, () => unknown> = {
  home: homeView, import: importView, review: reviewView, log: logView, manage: manageView, settings: settingsView
};
const titles: Record<string, string> = { import: 'Import', review: 'Needs review', log: 'History', manage: 'Accounts & rules', settings: 'Settings' };
let unlocked = false;
let lastPage = 'home';

const nodes = (v: unknown) => [v].flat(5).filter((n): n is Node => n instanceof Node);

function header(route: string) {
  const move = (by: number) => () => { session.month = shiftMonth(session.month, by); session.render(); };
  return h('header', {},
    h('div', { class: 'brand' }, h('span', { class: 'logo' }, '₹'), h('b', {}, titles[route] ?? 'Money manage')),
    route === 'home' && h('div', { class: 'monthpill' },
      h('button', { type: 'button', 'aria-label': 'Previous month', onclick: move(-1) }, '‹'),
      h('span', {}, monthLabel(session.month)),
      h('button', { type: 'button', 'aria-label': 'Next month', onclick: move(1) }, '›')),
    h('button', { type: 'button', class: 'iconbtn', 'aria-label': demo ? 'Settings' : 'Lock', onclick: () => (demo ? (location.hash = 'settings') : location.reload()) }, demo ? '⚙' : '🔒'));
}

function render() {
  if (!unlocked) return;
  const [route = 'home', arg] = location.hash.slice(1).split('=');
  const sheetOpen = route === 'add' || route === 'edit';
  const page = sheetOpen ? lastPage : route in views ? route : 'home';
  lastPage = page;
  const pending = [...session.vault.state.review.values()].filter((r) => r.state === 'open').length;
  const tab = (id: string, icon: string, label: string, badge = 0) =>
    h('a', { href: '#' + id, class: page === id ? 'on' : '' }, h('span', { 'aria-hidden': 'true' }, icon), label, badge ? h('i', {}, String(badge)) : null);

  const sheet = sheetOpen ? entryView(route === 'edit' ? arg : undefined) : undefined;
  const close = () => (location.hash = page);
  root.replaceChildren(...nodes([
    demo && h('div', { class: 'banner demo' }, h('span', {}, 'Demo data, not real'), button('Exit & wipe', demo.wipe, 'chip')),
    header(page),
    views[page]!(),
    h('nav', {}, h('div', {},
      tab('home', '🏠', 'Home'), tab('log', '☰', 'History'),
      h('a', { class: 'fab', href: '#add', 'aria-label': 'Add entry' }, '+'),
      tab('review', '🔔', 'Review', pending), tab(page === 'manage' ? 'manage' : page === 'import' ? 'import' : 'settings', page === 'import' ? '📋' : '⚙', page === 'import' ? 'Import' : 'More'))),
    sheet && h('div', { class: 'backdrop', onclick: (e: Event) => e.target === e.currentTarget && close() },
      h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': sheet.title },
        h('div', { class: 'grab' }),
        h('div', { class: 'sechead' }, h('h2', {}, sheet.title), h('button', { type: 'button', class: 'chip', onclick: close }, '✕ Close')),
        sheet.body))
  ]));
  document.body.classList.toggle('locked-scroll', sheetOpen);
  sheet?.focus?.focus();
}
session.render = render;
addEventListener('hashchange', () => {
  const sheet = /^#(add|edit)/.test(location.hash);
  void run(render);
  if (!sheet) scrollTo(0, 0);
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && /^#(add|edit)/.test(location.hash)) location.hash = lastPage;
});

// Lock after the app has been in the background for a while. Reloading drops keys and data.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (unlocked && !demo && Date.now() - hiddenAt > AUTO_LOCK_MS) location.reload();
});

async function start() {
  if (window.top !== window.self) throw new Error('refusing to run inside a frame');
  if (location.hash.startsWith('#shared-')) {
    const result = location.hash.slice(8);
    history.replaceState(null, '', location.pathname + location.search);
    toast(result === 'ok' ? 'Message received. Unlock, then Import → Shared messages.' : 'Could not receive the shared text. Paste it instead.');
  }
  const enter = () => { unlocked = true; render(); };
  if (demo) {
    await demo.open();
    enter();
  } else await authView(root, enter);
}

async function registerWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.register(scriptUrl('./sw.js'), { type: 'module' });
  const offer = () => {
    if (!reg.waiting || !navigator.serviceWorker.controller) return;
    document.body.prepend(button('Update available: tap to reload', () => {
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
      reg.waiting?.postMessage('activate');
    }, 'banner warn'));
  };
  offer();
  reg.addEventListener('updatefound', () => reg.installing?.addEventListener('statechange', offer));
}

void run(start);
void run(registerWorker);
