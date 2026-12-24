// Import of the old single-file app's "Backup JSON". Deterministic ids make re-import harmless.
import { expense, transfer } from './ledger.ts';
import { UNASSIGNED, UNCAT_EXPENSE, type Account, type Op, type Txn } from './types.ts';

interface OldEntry { id: string; amount: number; note: string; catId: string; date: string; lent?: boolean; person?: string; settled?: boolean; recurring?: boolean }
interface Old { categories?: { id: string; name: string; cap?: number; emoji?: string }[]; months: Record<string, { salary?: number; entries: OldEntry[] }> }

const rupees = (n: unknown) => Math.round(Number(n || 0) * 100);
export const isLegacy = (o: unknown): o is Old => !!o && typeof o === 'object' && typeof (o as Old).months === 'object';

export function importLegacy(old: Old): { ops: Op[]; income: Record<string, number>; totals: Record<string, number>; count: number } {
  const ops: Op[] = [];
  const catId = (id: string) => 'exp-old-' + id;
  const known = new Set<string>();
  for (const c of old.categories ?? []) {
    const v: Account = { id: catId(c.id), name: String(c.name).slice(0, 60), type: 'expense', budget: rupees(c.cap) || undefined, emoji: c.emoji ? String(c.emoji).slice(0, 8) : undefined };
    known.add(c.id);
    ops.push({ t: 'account', id: v.id, v });
  }
  const income: Record<string, number> = {};
  const totals: Record<string, number> = {};
  let count = 0, lent = false;
  for (const [month, m] of Object.entries(old.months)) {
    income[month] = rupees(m.salary);
    for (const e of m.entries) {
      const amt = rupees(e.amount);
      if (amt <= 0) continue;
      // the old app sometimes stored a date outside its month bucket; the bucket is what it totalled
      const date = e.date?.startsWith(month) ? e.date : `${month}-01`;
      const id = `old-${month}-${e.id}`;
      const note = e.lent && e.person ? `${e.person}: ${e.note}` : String(e.note);
      const t: Txn = {
        id, date, note: note.slice(0, 200), status: 'posted', sources: ['legacy'], rawIds: [],
        tags: e.recurring ? ['fixed'] : undefined,
        postings: e.lent ? transfer(UNASSIGNED, 'acc-lent', amt) : expense(UNASSIGNED, known.has(e.catId) ? catId(e.catId) : UNCAT_EXPENSE, amt)
      };
      ops.push({ t: 'txn', id, v: t });
      count++;
      if (e.lent) {
        lent = true;
        if (e.settled) ops.push({ t: 'txn', id: id + '-back', v: { ...t, id: id + '-back', note: 'Repaid: ' + t.note, postings: transfer('acc-lent', UNASSIGNED, amt) } });
      } else totals[month] = (totals[month] ?? 0) + amt;
    }
  }
  if (lent) ops.push({ t: 'account', id: 'acc-lent', v: { id: 'acc-lent', name: 'Lent / owed to me', type: 'receivable' } });
  return { ops, income, totals, count };
}
