// Balance-delta gap detection between reported balances. Derived on demand, never auto-posted.
import { expense, income } from './ledger.ts';
import { isMoney, OPENING, uid, UNCAT_INCOME, type Op, type State, type Txn } from './types.ts';

export interface Gap { anchorId: string; accountId: string; from?: string; to: string; delta: number }

export function findGaps(state: State): Gap[] {
  const flows = new Map<string, Txn[]>();
  for (const t of state.txn.values()) {
    for (const p of t.postings) {
      const list = flows.get(p.a);
      if (list) list.push(t);
      else flows.set(p.a, [t]);
    }
  }
  const gaps: Gap[] = [];
  for (const account of state.account.values()) {
    if (!isMoney(account.type) || account.type === 'card') continue;
    // Several balances can arrive on one day; the day closes if any of them matches.
    const days = new Map<string, { id: string; balance: number; at?: number }[]>();
    for (const a of state.anchor.values()) {
      if (a.accountId !== account.id) continue;
      const list = days.get(a.date);
      if (list) list.push(a);
      else days.set(a.date, [a]);
    }
    if (!days.size) continue;
    const txns = [...new Set(flows.get(account.id) ?? [])].sort((a, b) => a.date.localeCompare(b.date));
    const amountIn = (t: Txn) => t.postings.reduce((s, p) => s + (p.a === account.id ? p.amt : 0), 0);
    const hasOpening = txns.some((t) => t.postings.some((p) => p.a === OPENING));
    let i = 0, running = 0, from: string | undefined, first = true;
    for (const [date, anchors] of [...days].sort((a, b) => a[0].localeCompare(b[0]))) {
      while (i < txns.length && txns[i]!.date < date) running += amountIn(txns[i++]!);
      const today: Txn[] = [];
      while (i < txns.length && txns[i]!.date === date) today.push(txns[i++]!);
      // Same-day movements count towards a report unless they are known to have happened after it.
      const later = (at?: number) => today.filter((t) => at !== undefined && t.at !== undefined && t.at > at);
      const sum = (list: Txn[]) => list.reduce((s, t) => s + amountIn(t), 0);
      const deltaOf = (a: { balance: number; at?: number }) => a.balance - (running + sum(today) - sum(later(a.at)));
      // Alert times are not reliable ordering, so a report matching the day's close also settles the day.
      const close = running + sum(today);
      const atClose = anchors.find((a) => a.balance === close);
      const best = atClose ?? anchors.find((a) => deltaOf(a) === 0) ?? [...anchors].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0]!;
      const delta = atClose ? 0 : deltaOf(best);
      // Without an opening balance the first report is the baseline.
      const baseline = first && !hasOpening;
      if (delta !== 0 && !baseline && state.dismiss.get(best.id)?.delta !== delta) {
        gaps.push({ anchorId: best.id, accountId: account.id, from, to: date, delta });
      }
      if (baseline) {
        // The day's last balance is the one no other alert moved on from. This needs no time ordering.
        const before = new Set(anchors.flatMap((a) => today.filter((t) => t.at !== undefined && t.at === a.at).map((t) => a.balance - amountIn(t))));
        const ends = [...new Set(anchors.map((a) => a.balance))].filter((b) => !before.has(b));
        const latest = [...anchors].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0]!;
        const alerted = new Set(anchors.map((a) => a.at));
        running = ends.length === 1
          ? ends[0]! + sum(later(anchors.find((a) => a.balance === ends[0])!.at).filter((t) => !alerted.has(t.at)))
          : latest.balance + sum(later(latest.at));
      } else running = atClose ? close : best.balance + sum(later(best.at));
      from = date;
      first = false;
    }
  }
  return gaps;
}

export function gapResolution(gap: Gap, kind: 'charge' | 'adjust' | 'ignore'): Op[] {
  if (kind === 'ignore') {
    return [{ t: 'dismiss', id: gap.anchorId, v: { id: gap.anchorId, anchorId: gap.anchorId, delta: gap.delta } }];
  }
  const amt = Math.abs(gap.delta);
  const postings = gap.delta < 0
    ? expense(gap.accountId, kind === 'charge' ? 'exp-charges' : OPENING, amt)
    : income(gap.accountId, kind === 'charge' ? UNCAT_INCOME : OPENING, amt);
  const t: Txn = {
    id: uid(), date: gap.to, postings, note: kind === 'charge' ? 'Bank charge / interest' : 'Balance adjustment',
    status: 'posted', sources: ['manual'], rawIds: []
  };
  return [{ t: 'txn', id: t.id, v: t }];
}
