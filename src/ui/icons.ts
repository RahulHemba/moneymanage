// Category emoji, stable colour class, and the spend ring.
import type { Account } from '../core/types.ts';
import { h } from './dom.ts';

const BY_ID: Record<string, string> = {
  'exp-food': '🍜', 'exp-travel': '🚌', 'exp-bills': '💡', 'exp-shopping': '🛍️', 'exp-health': '💊',
  'exp-charges': '🏦', 'exp-uncategorized': '❔', 'inc-uncategorized': '💰'
};
const BY_TYPE: Record<string, string> = { bank: '🏦', card: '💳', cash: '💵', wallet: '👛', upi_lite: '⚡', receivable: '🤝', expense: '🏷️', income: '💰', equity: '⚖️' };
export const iconOf = (a?: Account) => a?.emoji || BY_ID[a?.id ?? ''] || BY_TYPE[a?.type ?? ''] || '•';

/** Colours come from classes: the CSP forbids style attributes. */
export const colorOf = (id: string) => 'c' + ([...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 8);

const NS = 'http://www.w3.org/2000/svg';
function svg(tag: string, attrs: Record<string, string | number>, text?: string) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text) el.textContent = text;
  return el;
}

export function ring(pct: number, label: string) {
  const c = 2 * Math.PI * 35, shown = Math.max(0, Math.min(100, pct));
  const root = svg('svg', { width: 92, height: 92, viewBox: '0 0 88 88', class: 'ring ' + (pct > 100 ? 'bad' : pct >= 80 ? 'warn' : 'ok'), role: 'img', 'aria-label': `${pct}% ${label}` });
  root.append(
    svg('circle', { cx: 44, cy: 44, r: 35, fill: 'none', class: 'track', 'stroke-width': 8 }),
    svg('circle', { cx: 44, cy: 44, r: 35, fill: 'none', class: 'arc', 'stroke-width': 8, 'stroke-linecap': 'round', 'stroke-dasharray': c, 'stroke-dashoffset': c - (c * shown) / 100, transform: 'rotate(-90 44 44)' }),
    svg('text', { x: 44, y: 43, 'text-anchor': 'middle', class: 'pct' }, `${pct}%`),
    svg('text', { x: 44, y: 56, 'text-anchor': 'middle', class: 'lbl' }, label.toUpperCase()));
  return root as unknown as Node;
}

export const bubble = (icon: string, color: string) => h('span', { class: `bubble ${color}`, 'aria-hidden': 'true' }, icon);
