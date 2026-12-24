// Precedence: manual edit > user rule > merchant memory > dictionary > uncategorized.
import type { Alias, Draft, Memory, Rule } from './types.ts';

export const merchantKey = (m?: string) => m?.toLowerCase().replace(/\s+/g, ' ').trim() ?? '';
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function ruleMatches(r: Rule, d: Pick<Draft, 'merchant' | 'vpa' | 'body' | 'direction' | 'accountId'>): boolean {
  if (!r.enabled || (r.direction && r.direction !== d.direction) || (r.accountId && r.accountId !== d.accountId)) return false;
  const hay = ((r.field === 'merchant' ? d.merchant : r.field === 'vpa' ? d.vpa : d.body) ?? '').toLowerCase();
  if (!hay) return false;
  const v = r.value.toLowerCase();
  if (r.op === 'equals') return hay === v;
  if (r.op === 'contains') return hay.includes(v);
  if (r.op === 'word') return new RegExp(`(?<![a-z0-9])${escape(v)}(?![a-z0-9])`).test(hay);
  return new RegExp(r.value, 'i').test(hay);
}

const specificity = (r: Rule) =>
  (r.field === 'vpa' && r.op === 'equals' ? 40 : r.op === 'equals' ? 30 : r.op === 'regex' ? 20 : 10) +
  (r.direction ? 1 : 0) + (r.accountId ? 1 : 0);

/** Highest priority, then most specific. `conflict` when equals still disagree. */
export function pickRule(rules: Rule[], d: Parameters<typeof ruleMatches>[1]): { rule?: Rule; conflict: boolean } {
  const hits = rules.filter((r) => ruleMatches(r, d)).sort((a, b) => b.priority - a.priority || specificity(b) - specificity(a));
  const [a, b] = hits;
  const conflict = !!a && !!b && a.priority === b.priority && specificity(a) === specificity(b) &&
    (a.categoryId !== b.categoryId || !!a.ignore !== !!b.ignore);
  return { rule: conflict ? undefined : a, conflict };
}

export function fromMemory(memory: Memory | undefined): string | undefined {
  if (!memory) return;
  const entries = Object.entries(memory.counts).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, e) => s + e[1], 0);
  const top = entries[0];
  return top && top[1] >= 2 && top[1] / total >= 0.8 ? top[0] : undefined;
}

/** A phone-number or person VPA never gets a dictionary guess. */
export function fromDictionary(aliases: Alias[], merchant?: string, vpa?: string): string | undefined {
  const local = vpa?.split('@')[0] ?? '';
  if (/^\d{10}$/.test(local)) return;
  const hay = (vpa ? local : merchant ?? '').toLowerCase();
  return hay ? aliases.find((a) => hay.includes(a.match.toLowerCase()))?.category : undefined;
}

export function categorize(
  d: Draft, rules: Rule[], memory: Map<string, Memory>, aliases: Alias[]
): { categoryId?: string; ignored: boolean; conflict: boolean } {
  const { rule, conflict } = pickRule(rules, d);
  if (rule) return { categoryId: rule.categoryId, ignored: !!rule.ignore, conflict };
  if (conflict) return { ignored: false, conflict };
  const categoryId = fromMemory(memory.get(merchantKey(d.merchant))) ?? fromDictionary(aliases, d.merchant, d.vpa);
  return { categoryId, ignored: false, conflict: false };
}
