// Deterministic parser. Every quantifier here is bounded; template/rule regexes run only inside the worker.
import { localDate, parseDate } from './dates.ts';
import { LIMITS } from './limits.ts';
import { parsePaise } from './money.ts';
import type { Account, Draft, Incoming, MsgClass, Template } from './types.ts';

export const normalize = (s: string) =>
  s.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, '').replace(/₹|\bRs\.?(?=\s{0,3}\d)/gi, 'INR ').replace(/\s+/g, ' ').trim();

const NUM = String.raw`(\d{1,3}(?:,\d{2,3}){1,5}(?:\.\d{1,2})?|\d{1,13}(?:\.\d{1,2})?)`;
const MONEY = new RegExp(String.raw`\bINR ?\.? ?${NUM}`, 'gi');
// "Avl Bal INR", and also "Bal in A/c (masked) is INR"
const BAL_BEFORE = /(avl|avail\w{0,6}|bal\w{0,6}|limit|lmt)[^0-9]{0,20}(?:(?:a\/c|acct|account|card)[^0-9]{0,8}\d{3,6}[^0-9]{0,12})?$/i;
// "INR 1,2..." is a cut-off amount, not one rupee
const CUT_OFF = /^(?:,\d|\d{0,3}\.{2})|^[,.]\d{0,3}\.{2}/;
const TO_ME = /\b(?:paid|sent) you\b/i;
const FUTURE_REVERSAL = /\b(?:will|would|shall) be (?:auto[- ]?)?(?:reversed|refunded|credited back)\b/gi;
const OTP = /\b(otp|one[- ]time (password|pin)|verification code)\b/i;
const OTP_CODE = /\b(otp|one[- ]time (password|pin)|verification code)\b[^.]{0,40}?\b\d{4,8}\b|\b\d{4,8}\b[^.]{0,30}?\b(otp|one[- ]time (password|pin)|verification code)\b/i;
const PROMO = /\b(pre-?approved|apply now|offer valid|cashback offer|loan offer|eligible for a loan|click to claim)\b/i;
const UPCOMING = /\b(will be (auto[- ]?)?(debited|deducted|charged)|is due|due on|due date|has requested|requesting|collect request|scheduled for)\b/i;
const FAILED = /\b(failed|declined|unsuccessful|could not be (processed|completed)|not completed)\b/i;
const REVERSAL = /\b(reversed|reversal|refunded|refund of|credited back)\b/i;
const DEBIT = /\b(debited|spent|paid|sent|withdrawn|deducted|purchase of|debit)\b/i;
const CREDIT = /\b(credited|received|deposited|refunded|reversed|credit of)\b/i;

export function classify(raw: string): MsgClass {
  // a promise to reverse later is not a reversal
  const text = raw.replace(FUTURE_REVERSAL, '');
  if (OTP_CODE.test(text) && !/\b(never|do not|don't) share\b.{0,60}$/i.test(text)) return 'NOISE';
  if (OTP.test(text) && /\b(is your|use)\b/i.test(text)) return 'NOISE';
  if (PROMO.test(text)) return 'NOISE';
  if (UPCOMING.test(text)) return 'UPCOMING';
  if (FAILED.test(text) && !REVERSAL.test(text)) return 'FAILED';
  if (REVERSAL.test(text)) return 'REVERSAL';
  const hasMoney = new RegExp(MONEY.source, 'i').test(text);
  if (hasMoney && (DEBIT.test(text) || CREDIT.test(text))) return 'TXN';
  if (hasMoney && /\b(bal|balance|limit)\b/i.test(text)) return 'BALANCE';
  return hasMoney ? 'UNKNOWN' : 'NOISE';
}

interface Fields {
  amount?: number; balance?: number; direction?: 'debit' | 'credit';
  last4?: string; ref?: string; vpa?: string; merchant?: string; date?: string;
}

/** Binds amounts by the words before them, never by position. */
function generic(text: string): Fields {
  const f: Fields = {};
  let cut = false;
  for (const m of text.matchAll(MONEY)) {
    const value = parsePaise(m[1]!);
    const isBalance = BAL_BEFORE.test(text.slice(Math.max(0, m.index - 60), m.index));
    if (CUT_OFF.test(text.slice(m.index + m[0].length, m.index + m[0].length + 6))) {
      cut ||= !isBalance;
      continue;
    }
    if (value === undefined) continue;
    if (isBalance) f.balance ??= value;
    else if (!cut) f.amount ??= value;
  }
  // "Your a/c debited ... and Ravi credited": the first verb describes your account.
  const d = DEBIT.exec(text.replace(/\bcredit card\b|\bdebit card\b/gi, 'card'));
  const c = CREDIT.exec(text.replace(/\bcredit card\b|\bdebit card\b/gi, 'card'));
  if (TO_ME.test(text)) f.direction = 'credit';
  else if (d && (!c || d.index < c.index)) f.direction = 'debit';
  else if (c) f.direction = 'credit';
  f.last4 = /\b(?:a\/c|acct|account|card)\b[^0-9]{0,14}(\d{3,6})\b/i.exec(text)?.[1]?.slice(-4);
  f.last4 ??= /(?:[x*\u2022]{2,8}|\.{3})\s?(\d{4})\b/i.exec(text)?.[1];
  f.ref = /\b(?:upi ref|upi|utr|rrn|ref(?:erence)?)\b[^0-9]{0,14}(\d{9,22})\b/i.exec(text)?.[1];
  f.vpa = /\b([a-z0-9._-]{2,60}@[a-z]{2,20})\b(?!\.)/i.exec(text)?.[1]?.toLowerCase();
  f.merchant =
    f.vpa ??
    /\b(?:to|at|from|towards)\s(?!your\b|a\/c|acct|account|INR)([A-Za-z][A-Za-z0-9 &'*._-]{1,40}?)(?= (?:on|via|ref|upi|utr|avl|for|from|to|using|bal|in|credited|debited|has|is)\b|[.,;(]|$)/i.exec(text)?.[1]?.trim();
  f.date = parseDate(text);
  return f;
}

/** Rejects shapes that backtrack badly. The worker timeout is the real guard. */
export function unsafePattern(p: string): string | undefined {
  if (p.length > LIMITS.patternChars) return 'pattern too long';
  if (/\((?:[^()\\]|\\.)*(?:[+*]|\{\d*,\d*\})(?:[^()\\]|\\.)*\)(?:[+*]|\{\d*,\d*\})/.test(p)) return 'nested quantifier';
  if (/\\[1-9]|\\k</.test(p)) return 'backreference';
  try { new RegExp(p, 'i'); } catch { return 'invalid regex'; }
  return;
}

const senderCore = (s: string) => s.toUpperCase().replace(/^[A-Z]{2}-/, '').replace(/-[STPG]$/, '');
export const isPromoSender = (s?: string) => !!s && /-P$/i.test(s);

function fromTemplate(text: string, sender: string | undefined, templates: Template[]): Fields | undefined {
  for (const t of templates) {
    if (sender && t.senderKeys.length && !t.senderKeys.some((k) => senderCore(sender).includes(k.toUpperCase()))) continue;
    const g = new RegExp(t.pattern, 'i').exec(text)?.groups;
    if (!g) continue;
    const amount = g.amt ? parsePaise(g.amt) : undefined;
    if (amount === undefined) continue;
    return {
      amount,
      direction: t.direction,
      balance: g.bal ? parsePaise(g.bal) : undefined,
      last4: g.last4?.slice(-4),
      ref: g.ref,
      vpa: g.vpa?.toLowerCase(),
      merchant: g.party?.trim() || g.vpa?.toLowerCase(),
      date: g.date ? parseDate(g.date) : undefined
    };
  }
  return;
}

export function matchAccount(accounts: Account[], text: string, last4?: string): string | undefined {
  const low = text.toLowerCase();
  let hits = last4 ? accounts.filter((a) => a.last4 === last4) : [];
  if (hits.length > 1) hits = hits.filter((a) => a.institution && low.includes(a.institution.toLowerCase()));
  if (!last4) hits = accounts.filter((a) => a.institution && low.includes(a.institution.toLowerCase()));
  return hits.length === 1 ? hits[0]!.id : undefined;
}

export function parseMessage(input: Incoming, accounts: Account[], templates: Template[], today = localDate()): Draft {
  const oversize = input.body.length > LIMITS.messageChars;
  const text = normalize(input.body.slice(0, LIMITS.messageChars));
  const cls: MsgClass = oversize ? 'UNKNOWN' : isPromoSender(input.sender) ? 'NOISE' : classify(text);
  const received = input.ts ? localDate(new Date(input.ts)) : undefined;
  const base: Draft = {
    cls, src: input.src, body: input.body.slice(0, LIMITS.messageChars), sender: input.sender, ts: input.ts,
    date: received ?? today, dateAssumed: !received, template: false, confidence: 0
  };
  if (oversize || cls === 'NOISE' || cls === 'UPCOMING' || cls === 'FAILED') return base;

  const t = fromTemplate(text, input.sender, templates);
  const g = generic(text);
  const f: Fields = t ? { ...g, ...Object.fromEntries(Object.entries(t).filter(([, v]) => v !== undefined)) } : g;
  const accountId = matchAccount(accounts, `${input.sender ?? ''} ${text}`, f.last4);
  const date = f.date ?? received;
  const sourced = !!input.sender && (input.src === 'sms' || input.src === 'notif');
  const confidence =
    (t ? 35 : f.amount !== undefined ? 15 : 0) + (accountId ? 20 : 0) + (f.direction ? 15 : 0) +
    (f.ref ? 15 : 0) + (date ? 5 : 0) + (sourced ? 10 : 0);

  return {
    ...base,
    amount: f.amount, balance: f.balance, direction: f.direction, last4: f.last4, ref: f.ref, vpa: f.vpa,
    merchant: f.merchant, accountId, date: date ?? today, dateAssumed: !date, template: !!t, confidence
  };
}

/** Pasted text: blank lines separate messages; otherwise one per line. */
export function splitMessages(text: string): string[] {
  const t = text.replace(/\r/g, '').trim();
  return (/\n[ \t]*\n/.test(t) ? t.split(/\n[ \t]*\n+/) : t.split('\n')).map((s) => s.trim()).filter(Boolean);
}

/** "120 - tea" quick lines. */
export function quickLine(line: string): { amount: number; note: string } | undefined {
  const m = /^(?:INR |₹ ?)?(\d[\d,]{0,14}(?:\.\d{1,2})?)\s{0,4}[-:–]\s{0,4}(.{1,200})$/i.exec(line.trim());
  const amount = m && parsePaise(m[1]!);
  return amount ? { amount, note: m![2]!.trim() } : undefined;
}
