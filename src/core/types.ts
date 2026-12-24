export type AccountType =
  | 'bank' | 'card' | 'cash' | 'wallet' | 'upi_lite' | 'receivable' // real money
  | 'expense' | 'income' | 'equity'; // categories

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  institution?: string;
  last4?: string;
  vpa?: string;
  budget?: number; // paise per month, expense accounts only
  emoji?: string;
}

export interface Posting { a: string; amt: number } // paise; a txn's postings sum to 0

export type SourceKind = 'manual' | 'paste' | 'share' | 'sms' | 'notif' | 'csv' | 'legacy';

export interface Txn {
  id: string;
  date: string; // local YYYY-MM-DD, frozen at entry
  at?: number; // epoch ms, only when the time is really known
  postings: Posting[];
  note: string;
  merchant?: string;
  ref?: string;
  status: 'posted' | 'provisional';
  sources: SourceKind[];
  rawIds: string[];
  tags?: string[];
  confidence?: number;
}

export interface Raw {
  id: string;
  hash: string;
  src: SourceKind;
  sender?: string;
  body: string;
  ts?: number;
  txnId?: string;
}

/** Reason codes: 10 parse, 11 direction, 12 account, 13 date assumed, 20 merchant, 30 duplicate, 31 transfer, 50 reversal */
export type ReviewCode = 10 | 11 | 12 | 13 | 20 | 30 | 31 | 50;

export interface Review {
  id: string;
  code: ReviewCode;
  state: 'open' | 'resolved' | 'ignored' | 'merged';
  rawId?: string;
  txnId?: string;
  otherTxnId?: string;
  draft?: Draft;
}

export interface Anchor { id: string; accountId: string; date: string; at?: number; balance: number; source: SourceKind }
export interface GapDismissal { id: string; anchorId: string; delta: number }

export interface Rule {
  id: string;
  name: string;
  field: 'merchant' | 'vpa' | 'body';
  op: 'contains' | 'equals' | 'word' | 'regex';
  value: string;
  direction?: 'debit' | 'credit';
  accountId?: string;
  categoryId?: string;
  ignore?: boolean;
  priority: number;
  enabled: boolean;
}

export interface Memory { id: string; key: string; counts: Record<string, number> }
export interface Template {
  id: string;
  version: number;
  institution: string;
  senderKeys: string[];
  direction: 'debit' | 'credit';
  pattern: string; // named groups: amt, last4, party, vpa, ref, date, bal
  tests: { input: string; expect: Record<string, string> }[];
}
export interface Alias { match: string; category: string }
export interface Pack { id: string; templates: Template[]; dictionary: Alias[] }
export interface Settings { id: 'settings'; expectedIncome: Record<string, number>; lastBackup?: number; lastRestore?: number; txnsSinceBackup: number }

export interface Tables {
  account: Account;
  txn: Txn;
  raw: Raw;
  review: Review;
  anchor: Anchor;
  dismiss: GapDismissal;
  rule: Rule;
  memory: Memory;
  pack: Pack;
  settings: Settings;
}
export type Table = keyof Tables;
export type State = { [T in Table]: Map<string, Tables[T]> };
export type Op = { [T in Table]: { t: T; id: string; v: Tables[T] | null } }[Table];

export interface Incoming { src: SourceKind; body: string; sender?: string; ts?: number }

export type MsgClass = 'TXN' | 'NOISE' | 'UPCOMING' | 'FAILED' | 'REVERSAL' | 'BALANCE' | 'UNKNOWN';

export interface Draft {
  cls: MsgClass;
  src: SourceKind;
  body: string;
  sender?: string;
  ts?: number;
  amount?: number;
  direction?: 'debit' | 'credit';
  date: string;
  dateAssumed: boolean;
  accountId?: string;
  categoryId?: string;
  merchant?: string;
  vpa?: string;
  last4?: string;
  ref?: string;
  balance?: number;
  template: boolean;
  confidence: number;
  ignoredByRule?: boolean;
  timedOut?: boolean;
}

export const emptyState = (): State => ({
  account: new Map(), txn: new Map(), raw: new Map(), review: new Map(), anchor: new Map(),
  dismiss: new Map(), rule: new Map(), memory: new Map(), pack: new Map(), settings: new Map()
});

export const UNCAT_EXPENSE = 'exp-uncategorized';
export const UNCAT_INCOME = 'inc-uncategorized';
export const UNASSIGNED = 'acc-unassigned';
export const OPENING = 'eq-opening';
export const isMoney = (t: AccountType) => !['expense', 'income', 'equity'].includes(t);
export const uid = () => crypto.randomUUID();
