// Resolving review items and editing transactions. Returns ops; the caller commits them as one undo step.
import { expense, income, transfer } from './ledger.ts';
import { merchantKey, ruleMatches } from './rules.ts';
import { isMoney, uid, type Op, type Review, type Rule, type State, type Txn } from './types.ts';

export interface Choice { accountId: string; categoryId: string; amount: number; direction: 'debit' | 'credit'; date: string; remember: boolean }

export const close = (r: Review, state: Review['state']): Op => ({ t: 'review', id: r.id, v: { ...r, state } });

/** Records a confirmed merchant -> category, and optionally a standing rule. */
export function learn(state: State, merchant: string | undefined, categoryId: string, remember: boolean): Op[] {
  const key = merchantKey(merchant);
  if (!key) return [];
  const old = [...state.memory.values()].find((m) => m.key === key);
  const memory = { id: old?.id ?? uid(), key, counts: { ...old?.counts, [categoryId]: (old?.counts[categoryId] ?? 0) + 1 } };
  const ops: Op[] = [{ t: 'memory', id: memory.id, v: memory }];
  if (remember) {
    const rule: Rule = { id: uid(), name: `Always: ${key}`, field: 'merchant', op: 'equals', value: key, categoryId, priority: 10, enabled: true };
    ops.push({ t: 'rule', id: rule.id, v: rule });
  }
  return ops;
}

export function resolve(state: State, review: Review, c: Choice): Op[] {
  const raw = review.rawId ? state.raw.get(review.rawId) : undefined;
  const existing = review.txnId ? state.txn.get(review.txnId) : undefined;
  const d = review.draft;
  const cat = state.account.get(c.categoryId);
  // A money account as "category" means this was a transfer.
  const postings = cat && isMoney(cat.type)
    ? c.direction === 'debit' ? transfer(c.accountId, c.categoryId, c.amount) : transfer(c.categoryId, c.accountId, c.amount)
    : c.direction === 'debit' ? expense(c.accountId, c.categoryId, c.amount) : income(c.accountId, c.categoryId, c.amount);
  const txn: Txn = {
    ...(existing ?? {
      id: uid(), note: d?.merchant ?? 'Entry', merchant: d?.merchant, ref: d?.ref,
      sources: [d?.src ?? 'manual'], rawIds: raw ? [raw.id] : []
    }),
    date: c.date,
    postings,
    status: 'posted'
  };
  return [
    { t: 'txn', id: txn.id, v: txn },
    ...(raw ? [{ t: 'raw', id: raw.id, v: { ...raw, txnId: txn.id } } as Op] : []),
    ...(cat && !isMoney(cat.type) ? learn(state, d?.merchant ?? txn.merchant, c.categoryId, c.remember) : []),
    close(review, 'resolved')
  ];
}

/** Confirm a suggested transfer: the two one-sided entries become one. */
export function mergeTransfer(state: State, review: Review): Op[] {
  const a = state.txn.get(review.txnId ?? ''), b = state.txn.get(review.otherTxnId ?? '');
  if (!a || !b) return [close(review, 'ignored')];
  const money = (t: Txn) => t.postings.find((p) => isMoney(state.account.get(p.a)!.type))!;
  const [x, y] = [money(a), money(b)];
  const [from, to] = x.amt < 0 ? [x.a, y.a] : [y.a, x.a];
  const merged: Txn = {
    ...b, note: 'Transfer', merchant: undefined, postings: transfer(from, to, Math.abs(x.amt)),
    sources: [...new Set([...a.sources, ...b.sources])], rawIds: [...a.rawIds, ...b.rawIds]
  };
  return [{ t: 'txn', id: b.id, v: merged }, { t: 'txn', id: a.id, v: null }, close(review, 'merged')];
}

/** "Same payment" for a suspected duplicate: keep the other entry, drop the new one if posted. */
export function mergeDuplicate(state: State, review: Review): Op[] {
  const ops: Op[] = [close(review, 'merged')];
  if (review.txnId && state.txn.has(review.txnId)) ops.push({ t: 'txn', id: review.txnId, v: null });
  return ops;
}

/** Dry run and bulk apply of a category rule over history (two-posting expense/income entries only). */
export function ruleHits(state: State, rule: Rule): Txn[] {
  return [...state.txn.values()].filter((t) => {
    const body = t.rawIds.map((id) => state.raw.get(id)?.body ?? '').join(' ');
    const money = t.postings.find((p) => isMoney(state.account.get(p.a)?.type ?? 'expense'));
    return t.postings.length === 2 && !!money && ruleMatches({ ...rule, enabled: true }, {
      merchant: t.merchant ?? t.note, vpa: t.merchant?.includes('@') ? t.merchant : undefined, body,
      direction: money.amt < 0 ? 'debit' : 'credit', accountId: money.a
    });
  });
}

export function applyRule(state: State, rule: Rule): Op[] {
  if (!rule.categoryId) return [];
  return ruleHits(state, rule).flatMap((t): Op[] => {
    const i = t.postings.findIndex((p) => ['expense', 'income'].includes(state.account.get(p.a)?.type ?? ''));
    if (i < 0 || t.postings[i]!.a === rule.categoryId) return [];
    const postings = t.postings.map((p, j) => (j === i ? { a: rule.categoryId!, amt: p.amt } : p));
    return [{ t: 'txn', id: t.id, v: { ...t, postings } }];
  });
}
