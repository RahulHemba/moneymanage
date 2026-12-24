// inbox.jsonl, statement CSV and CSV export. No dependencies.
import { parseDate } from './dates.ts';
import { LIMITS } from './limits.ts';
import { parsePaise, plainAmount } from './money.ts';
import type { Draft, Incoming, State } from './types.ts';

export function parseJsonl(text: string): { items: Incoming[]; bad: number } {
  const lines = text.split('\n').filter((l) => l.trim());
  if (lines.length > LIMITS.fileLines) throw new Error(`file has more than ${LIMITS.fileLines} lines`);
  const items: Incoming[] = [];
  let bad = 0;
  for (const line of lines) {
    try {
      const o = JSON.parse(line) as Record<string, unknown>;
      if (o.v !== 1 || (o.src !== 'sms' && o.src !== 'notif') || typeof o.body !== 'string') throw 0;
      const ts = Number(o.ts);
      items.push({
        src: o.src,
        body: o.body.slice(0, LIMITS.messageChars + 1),
        sender: typeof o.sender === 'string' ? o.sender.slice(0, 80) : undefined,
        // accept seconds or milliseconds
        ts: Number.isFinite(ts) && ts > 0 ? Math.round(ts < 1e11 ? ts * 1000 : ts) : undefined
      });
    } catch {
      bad++;
    }
  }
  return { items, bad };
}

export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') {
      row.push(cell); cell = '';
      rows.push(row); row = [];
      if (rows.length > LIMITS.fileLines) throw new Error(`file has more than ${LIMITS.fileLines} rows`);
    } else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

/** Statement -> drafts for one account. Throws if running balances do not chain: nothing gets posted. */
export function statementDrafts(text: string, accountId: string): Draft[] {
  const rows = csvRows(text);
  const find = (r: string[], re: RegExp) => r.findIndex((c) => re.test(c.trim()));
  const head = rows.findIndex((r) => find(r, /date/i) >= 0 && find(r, /debit|withdrawal|amount/i) >= 0);
  if (head < 0) throw new Error('no header row with Date and Debit/Withdrawal or Amount columns');
  const h = rows[head]!;
  const col = {
    date: find(h, /date/i),
    text: find(h, /narration|description|particulars|remarks|details/i),
    debit: find(h, /debit|withdrawal/i),
    credit: find(h, /credit|deposit/i),
    amount: find(h, /^amount/i),
    bal: find(h, /balance/i),
    ref: find(h, /ref|utr|chq|cheque/i)
  };
  const seen = new Map<string, number>();
  const out = rows.slice(head + 1).flatMap((r): Draft[] => {
    const date = parseDate(r[col.date] ?? '');
    if (!date) return [];
    const num = (i: number) => (i >= 0 && r[i]?.trim() ? parsePaise(r[i]!.replace(/INR|₹|\s*(cr|dr)\.?$/gi, '')) : undefined);
    let debit = num(col.debit), credit = num(col.credit);
    if (col.debit < 0 && col.credit < 0) {
      const a = num(col.amount);
      if (a !== undefined) a < 0 ? (debit = -a) : (credit = a);
    }
    const amount = debit || credit;
    if (!amount) throw new Error(`row dated ${date} has no readable amount`);
    const narration = (r[col.text] ?? '').trim();
    const balance = num(col.bal);
    const ref = /\d{9,22}/.exec(r[col.ref] ?? '')?.[0];
    const key = [accountId, date, amount, debit ? 'd' : 'c', narration, balance ?? ''].join('|');
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return [{
      cls: 'TXN', src: 'csv', body: `${key}|${n}`, date, dateAssumed: false, amount,
      direction: debit ? 'debit' : 'credit', accountId, merchant: narration.slice(0, 60) || undefined,
      ref, balance, template: true, confidence: 90
    }];
  });
  if (!out.length) throw new Error('no transaction rows found');
  if (col.bal >= 0) checkChain(out);
  return out;
}

function checkChain(drafts: Draft[]) {
  const holds = (list: Draft[]) => list.every((d, i) => {
    const prev = list[i - 1];
    if (!prev || prev.balance === undefined || d.balance === undefined) return true;
    return prev.balance + (d.direction === 'credit' ? d.amount! : -d.amount!) === d.balance;
  });
  if (!holds(drafts) && !holds([...drafts].reverse())) {
    throw new Error('running balances do not add up: rows are missing or misread, nothing imported');
  }
}

const cell = (s: string) => {
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return `"${safe.replaceAll('"', '""')}"`;
};

export function exportCsv(state: State): string {
  const name = (id: string) => state.account.get(id)?.name ?? id;
  const lines = [['Date', 'Note', 'From', 'To', 'Amount', 'Ref'].map(cell).join(',')];
  for (const t of [...state.txn.values()].sort((a, b) => a.date.localeCompare(b.date))) {
    const from = t.postings.filter((p) => p.amt < 0);
    for (const p of t.postings.filter((p) => p.amt > 0)) {
      lines.push([cell(t.date), cell(t.note), cell(from.map((f) => name(f.a)).join(' + ')), cell(name(p.a)), plainAmount(p.amt), cell(t.ref ?? '')].join(','));
    }
  }
  return lines.join('\r\n');
}
