// Drafts -> ledger operations. Pure and idempotent: replaying the same input yields no new transactions.
import { dayDiff } from './dates.ts';
import { expense, income, transfer } from './ledger.ts';
import { normalize } from './parse.ts';
import { merchantKey } from './rules.ts';
import {
  isMoney, uid, UNASSIGNED, UNCAT_EXPENSE, UNCAT_INCOME,
  type Draft, type Incoming, type Op, type Raw, type Review, type ReviewCode, type State, type Txn
} from './types.ts';

export async function rawHash(m: Pick<Incoming, 'body' | 'sender' | 'ts'>): Promise<string> {
  const text = [normalize(m.body).toLowerCase(), m.sender ?? '', m.ts ?? ''].join('\u0001');
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface Summary { posted: number; provisional: number; attached: number; review: number; skipped: number; ignored: number; paired: number }
export const emptySummary = (): Summary => ({ posted: 0, provisional: 0, attached: 0, review: 0, skipped: 0, ignored: 0, paired: 0 });

interface Leg { txn: Txn; account: string; dir: 'debit' | 'credit'; amount: number }

/** A txn seen as a single money movement (transfers yield two legs). */
function legsOf(state: State, t: Txn): Leg[] {
  return t.postings
    .filter((p) => isMoney(state.account.get(p.a)?.type ?? 'expense'))
    .map((p) => ({ txn: t, account: p.a, dir: p.amt < 0 ? 'debit' : 'credit', amount: Math.abs(p.amt) }));
}
const legKey = (account: string, dir: string, amount: number) => `${account}|${dir}|${amount}`;

export class Ingest {
  private legs = new Map<string, Leg[]>();
  private hashes = new Set<string>();
  private reviewIds: Set<string>;
  readonly ops = new Map<string, Op>();
  readonly summary = emptySummary();

  constructor(private state: State) {
    for (const r of state.raw.values()) this.hashes.add(r.hash);
    this.reviewIds = new Set(state.review.keys());
    for (const t of state.txn.values()) this.index(t);
  }

  private index(t: Txn) {
    for (const l of legsOf(this.state, t)) {
      const k = legKey(l.account, l.dir, l.amount);
      const list = this.legs.get(k);
      if (list) list.push(l);
      else this.legs.set(k, [l]);
    }
  }
  private put(op: Op) { this.ops.set(`${op.t}/${op.id}`, op); }
  private saveTxn(t: Txn) { this.put({ t: 'txn', id: t.id, v: t }); }
  private saveRaw(raw: Raw) { this.put({ t: 'raw', id: raw.id, v: raw }); }
  private review(code: ReviewCode, raw: Raw, draft: Draft, extra: Partial<Review> = {}, id: string = uid()) {
    if (this.reviewIds.has(id)) return;
    this.reviewIds.add(id);
    this.put({ t: 'review', id, v: { id, code, state: 'open', rawId: raw.id, draft, ...extra } });
    this.summary.review++;
  }

  /** `force` posts a user-confirmed draft regardless of confidence. It never re-imports seen text. */
  add(d: Draft, hash: string, force = false): void {
    const seen = this.hashes.has(hash);
    const raw: Raw = { id: uid(), hash, src: d.src, sender: d.sender, body: d.body, ts: d.ts };
    if (seen) {
      // Identical text with nothing to tell two payments apart: ask once.
      if (d.cls === 'TXN' && !d.ref && !d.ts && d.dateAssumed) this.review(30, raw, d, { rawId: undefined }, 'dup-' + hash);
      else this.summary.skipped++;
      return;
    }
    this.hashes.add(hash);
    if (d.cls === 'NOISE' || d.cls === 'UPCOMING' || d.cls === 'FAILED' || d.ignoredByRule) {
      this.summary.ignored++;
      return; // never stored: may be personal or an OTP
    }
    this.saveRaw(raw);
    if (d.cls === 'BALANCE') {
      this.anchor(d);
      return;
    }
    if (d.amount === undefined || d.amount <= 0 || d.timedOut) return this.review(10, raw, d);
    if (!d.direction) return this.review(11, raw, d);
    if (!d.accountId) return this.review(12, raw, d);
    if (!force && d.confidence < 50) return this.review(10, raw, d);
    const account = d.accountId;

    const candidates = (this.legs.get(legKey(account, d.direction, d.amount)) ?? []).filter((l) => !l.txn.rawIds.includes(raw.id));
    const byRef = d.ref ? candidates.find((l) => l.txn.ref === d.ref) : undefined;
    const near = byRef ? [byRef] : candidates.filter((l) =>
      Math.abs(dayDiff(l.txn.date, d.date)) <= 1 &&
      !(d.ref && l.txn.ref && l.txn.ref !== d.ref) &&
      !(d.merchant && l.txn.merchant && merchantKey(d.merchant) !== merchantKey(l.txn.merchant))
    );
    const cross = byRef ? near : near.filter((l) => !l.txn.sources.includes(d.src));
    if (cross.length === 1) {
      const t = { ...cross[0]!.txn };
      t.rawIds = [...t.rawIds, raw.id];
      t.sources = [...new Set([...t.sources, d.src])];
      t.ref ??= d.ref;
      t.merchant ??= d.merchant;
      this.replace(cross[0]!.txn, t);
      raw.txnId = t.id;
      this.anchor(d);
      this.summary.attached++;
      return;
    }
    if (!force && (cross.length > 1 || (near.length && !d.ref && d.dateAssumed))) {
      return this.review(30, raw, d, { otherTxnId: near[0]!.txn.id });
    }

    // A reversal or refund goes back into the category it was spent from, so it is not counted as income.
    const refunded = d.cls === 'REVERSAL' && d.direction === 'credit' ? this.original(d) : undefined;
    const cat = refunded ?? (d.categoryId && this.state.account.has(d.categoryId) ? d.categoryId : d.direction === 'debit' ? UNCAT_EXPENSE : UNCAT_INCOME);
    const provisional = !force && d.confidence < 80;
    const txn: Txn = {
      id: uid(),
      date: d.date,
      at: d.ts,
      postings: d.direction === 'debit' ? expense(account, cat, d.amount) : income(account, cat, d.amount),
      note: d.merchant ?? (d.direction === 'debit' ? 'Debit' : 'Credit'),
      merchant: d.merchant,
      ref: d.ref,
      status: provisional ? 'provisional' : 'posted',
      sources: [d.src],
      rawIds: [raw.id],
      confidence: d.confidence
    };
    raw.txnId = txn.id;
    this.anchor(d);
    if (d.cls === 'REVERSAL') this.review(50, raw, d, { txnId: txn.id });
    if (!refunded && this.pair(txn, d, raw)) return;
    this.saveTxn(txn);
    this.index(txn);
    this.summary[provisional ? 'provisional' : 'posted']++;
    if (provisional) this.review(d.dateAssumed ? 13 : 20, raw, d, { txnId: txn.id });
  }

  /** The expense category of the debit being refunded: same ref, same amount within a week, or same merchant. */
  private original(d: Draft): string | undefined {
    const debits: Leg[] = [];
    for (const list of this.legs.values()) {
      for (const l of list) {
        const age = dayDiff(d.date, l.txn.date);
        if (l.dir === 'debit' && l.account === d.accountId && l.amount >= d.amount! && age >= 0 && age <= 30) debits.push(l);
      }
    }
    const hit =
      debits.find((l) => !!d.ref && l.txn.ref === d.ref) ??
      debits.find((l) => !!d.merchant && merchantKey(l.txn.merchant) === merchantKey(d.merchant)) ??
      debits.find((l) => l.amount === d.amount && dayDiff(d.date, l.txn.date) <= 7);
    return hit?.txn.postings.find((p) => this.state.account.get(p.a)?.type === 'expense')?.a;
  }

  private anchor(d: Draft) {
    // Card "available limit" is not a balance.
    if (d.balance === undefined || !d.accountId || d.dateAssumed || this.state.account.get(d.accountId)?.type === 'card') return;
    const id = `${d.accountId}|${d.date}|${d.balance}`;
    this.put({ t: 'anchor', id, v: { id, accountId: d.accountId, date: d.date, at: d.ts, balance: d.balance, source: d.src } });
  }

  private replace(old: Txn, next: Txn) {
    this.saveTxn(next);
    for (const l of legsOf(this.state, old)) {
      const list = this.legs.get(legKey(l.account, l.dir, l.amount));
      const i = list?.findIndex((x) => x.txn.id === old.id) ?? -1;
      if (i >= 0) list!.splice(i, 1);
    }
    this.index(next);
  }

  /** Opposite leg on another own account: merge into one transfer (score >= 60), else suggest. */
  private pair(txn: Txn, d: Draft, raw: Raw): boolean {
    const opposite = d.direction === 'debit' ? 'credit' : 'debit';
    const scored: { leg: Leg; score: number }[] = [];
    for (const a of this.state.account.values()) {
      if (!isMoney(a.type) || a.id === d.accountId || a.id === UNASSIGNED) continue;
      for (const leg of this.legs.get(legKey(a.id, opposite, d.amount!)) ?? []) {
        const uncategorized = leg.txn.postings.some((p) => p.a === UNCAT_EXPENSE || p.a === UNCAT_INCOME);
        const gap = Math.abs(dayDiff(leg.txn.date, d.date));
        if (!uncategorized || gap > 3) continue;
        const own = (t: string | undefined, x: { vpa?: string; last4?: string }) =>
          !!t && ((!!x.vpa && t.includes(x.vpa.toLowerCase())) || (!!x.last4 && t.includes(x.last4)));
        const minutes = leg.txn.at && d.ts ? Math.abs(leg.txn.at - d.ts) / 60000 : undefined;
        let score = 0;
        if (d.ref && leg.txn.ref === d.ref) score += 60;
        if (own(d.body.toLowerCase(), a)) score += 30;
        if (minutes !== undefined ? minutes <= 10 : gap === 0) score += 35;
        scored.push({ leg, score });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    const [best, next] = scored;
    if (!best) return false;
    if (best.score >= 60 && best.score !== next?.score) {
      const [from, to] = d.direction === 'debit' ? [d.accountId!, best.leg.account] : [best.leg.account, d.accountId!];
      const merged: Txn = {
        ...best.leg.txn,
        postings: transfer(from, to, d.amount!),
        note: 'Transfer',
        merchant: undefined,
        ref: best.leg.txn.ref ?? d.ref,
        sources: [...new Set([...best.leg.txn.sources, d.src])],
        rawIds: [...best.leg.txn.rawIds, raw.id]
      };
      raw.txnId = merged.id;
      this.replace(best.leg.txn, merged);
      this.summary.paired++;
      return true;
    }
    this.review(31, raw, d, { txnId: txn.id, otherTxnId: best.leg.txn.id });
    return false;
  }

  result(): Op[] { return [...this.ops.values()]; }
}
