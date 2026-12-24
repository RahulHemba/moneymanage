// Paste, shared items, inbox.jsonl and statement CSV -> preview -> one atomic, undoable write.
import { localDate } from '../core/dates.ts';
import { parseJsonl, statementDrafts } from '../core/files.ts';
import { Ingest, rawHash } from '../core/ingest.ts';
import { expense } from '../core/ledger.ts';
import { LIMITS } from '../core/limits.ts';
import { formatPaise } from '../core/money.ts';
import { quickLine, splitMessages } from '../core/parse.ts';
import { categorize } from '../core/rules.ts';
import { uid, UNASSIGNED, UNCAT_EXPENSE, type Incoming, type Op } from '../core/types.ts';
import type { Parsed } from '../core/work.ts';
import { button, card, field, h, input, pickFile, select, toast } from './dom.ts';
import { moneyAccounts, name } from './common.ts';
import { commit, parseAll, session, state } from './session.ts';

const PREVIEW = 100;

export function importView() {
  const box = h('textarea', { rows: 8, placeholder: 'Paste bank / UPI messages (blank line between long ones)\nor quick lines like: 120 - tea' });
  const out = h('div', {});
  const account = select(moneyAccounts());

  async function preview(parsed: Parsed[], extra: Op[] = [], done?: () => Promise<void>) {
    const rows = parsed.filter((p) => !['NOISE', 'UPCOMING', 'FAILED'].includes(p.draft.cls) && !p.draft.ignoredByRule);
    const picks = new Map<Parsed, boolean>(rows.map((p) => [p, p.draft.confidence >= 80]));
    const skipped = parsed.length - rows.length;
    out.replaceChildren(card(`Preview: ${rows.length} item(s)`,
      h('p', { class: 'muted' }, `${skipped} OTP / promo / upcoming / failed / ignored not shown. Ticked items post directly; unticked go by confidence (50–79 provisional, below 50 to Review).`),
      rows.slice(0, PREVIEW).map((p) => {
        const d = p.draft, box = input({ type: 'checkbox', checked: picks.get(p) });
        box.onchange = () => picks.set(p, box.checked);
        return h('label', { class: 'row' }, box,
          h('span', {}, h('b', {}, d.merchant ?? d.cls), h('small', {}, `${d.date}${d.dateAssumed ? ' (assumed)' : ''} · ${d.accountId ? name(d.accountId) : 'account?'} · score ${d.confidence}`), h('small', { class: 'source' }, d.body.slice(0, 140))),
          h('span', { class: d.direction === 'credit' ? 'amt in' : 'amt out' }, d.amount ? formatPaise(d.amount) : '—'));
      }),
      rows.length > PREVIEW && h('p', { class: 'muted' }, `+ ${rows.length - PREVIEW} more, handled by the same rules.`),
      button('Import', async () => {
        const ingest = new Ingest(state());
        for (const p of parsed) ingest.add(p.draft, p.hash, picks.get(p) ?? false);
        const n = ingest.summary;
        await commit([...extra, ...ingest.result()], 'import',
          `${n.posted} posted, ${n.provisional} provisional, ${n.paired} transfers, ${n.attached} matched, ${n.review} to review, ${n.skipped} already seen`);
        await done?.();
        box.value = '';
        out.replaceChildren();
      }, 'primary')));
  }

  const parse = async (items: Incoming[], extra: Op[] = [], done?: () => Promise<void>) => {
    out.replaceChildren(h('p', {}, `Reading 0 / ${items.length}…`));
    const parsed = await parseAll(items, (n) => (out.firstElementChild!.textContent = `Reading ${n} / ${items.length}…`));
    await preview(parsed, extra, done);
  };

  const fromPaste = async () => {
    const lines = splitMessages(box.value);
    if (!lines.length) throw new Error('nothing to read');
    if (lines.length > LIMITS.batchMessages) throw new Error(`paste at most ${LIMITS.batchMessages} messages at a time`);
    const quick = lines.map(quickLine);
    // "120 - tea" lines are typed by you, so they post directly as cash.
    const s = state();
    const aliases = [...s.pack.values()].flatMap((p) => p.dictionary);
    const memory = new Map([...s.memory.values()].map((m) => [m.key, m]));
    const ops: Op[] = quick.flatMap((q): Op[] => {
      if (!q) return [];
      const c = categorize({ merchant: q.note, body: q.note, direction: 'debit' } as never, [...s.rule.values()].filter((r) => r.op !== 'regex'), memory, aliases.map((a) => ({
        match: a.match, category: [...s.account.values()].find((x) => x.id === a.category || x.name === a.category)?.id ?? UNCAT_EXPENSE
      })));
      const id = uid();
      return [{ t: 'txn', id, v: { id, date: localDate(), postings: expense('acc-cash', c.categoryId ?? UNCAT_EXPENSE, q.amount), note: q.note, merchant: q.note, status: 'posted', sources: ['paste'], rawIds: [] } }];
    });
    const messages: Incoming[] = lines.filter((_, i) => !quick[i]).map((body) => ({ src: 'paste', body }));
    if (messages.length) return parse(messages, ops);
    await commit(ops, 'quick lines', `${ops.length} added`);
    box.value = '';
  };

  const fromJsonl = async () => {
    const f = await pickFile('', LIMITS.fileBytes);
    const { items, bad } = parseJsonl(f.text);
    if (bad) toast(`${bad} unreadable line(s) skipped`);
    await parse(items);
    toast('Delete or rotate inbox.jsonl after importing: it is plain text.');
  };

  const fromCsv = async () => {
    if (account.value === UNASSIGNED) throw new Error('create or pick the statement’s account first');
    const f = await pickFile('.csv,text/csv,text/comma-separated-values', LIMITS.fileBytes);
    const drafts = statementDrafts(f.text, account.value);
    const s = state();
    const memory = new Map([...s.memory.values()].map((m) => [m.key, m]));
    const parsed = await Promise.all(drafts.map(async (draft): Promise<Parsed> => {
      const c = categorize(draft, [...s.rule.values()].filter((r) => r.op !== 'regex'), memory, []);
      return { draft: { ...draft, categoryId: c.categoryId, ignoredByRule: c.ignored }, hash: await rawHash({ body: draft.body }) };
    }));
    await preview(parsed);
  };

  const shared = async () => {
    const { items, clear } = await session.vault.readInbox();
    if (!items.length) return toast('No shared messages waiting');
    await parse(items, [], clear);
  };

  return [
    card('Paste', box, button('Read', fromPaste, 'primary')),
    card('Files', h('div', { class: 'actions' }, button('Import inbox.jsonl', fromJsonl), button('Shared messages', shared)),
      field('Statement account', account), button('Import statement CSV', fromCsv)),
    out
  ];
}
