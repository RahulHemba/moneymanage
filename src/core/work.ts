// The job the worker performs for one item.
import { rawHash } from './ingest.ts';
import { parseMessage } from './parse.ts';
import { categorize } from './rules.ts';
import type { Account, Draft, Incoming, Memory, Pack, Rule } from './types.ts';

export interface Context { accounts: Account[]; packs: Pack[]; rules: Rule[]; memory: Memory[]; today: string }
export interface Parsed { draft: Draft; hash: string }

export function makeJob(c: Context) {
  const templates = c.packs.flatMap((p) => p.templates);
  const aliases = c.packs.flatMap((p) => p.dictionary).map((a) => ({
    match: a.match,
    category: c.accounts.find((x) => x.id === a.category || x.name.toLowerCase() === a.category.toLowerCase())?.id ?? ''
  })).filter((a) => a.category);
  const memory = new Map(c.memory.map((m) => [m.key, m]));
  return async (item: Incoming): Promise<Parsed> => {
    const draft = parseMessage(item, c.accounts, templates, c.today);
    const cat = categorize(draft, c.rules, memory, aliases);
    draft.categoryId = cat.categoryId;
    draft.ignoredByRule = cat.ignored;
    if (cat.conflict) draft.confidence = Math.min(draft.confidence, 79);
    return { draft, hash: await rawHash(item) };
  };
}
