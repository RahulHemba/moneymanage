// Local JSON template/dictionary packs. Data only; patterns are linted here and test-run in the worker.
import { LIMITS } from './limits.ts';
import { unsafePattern } from './parse.ts';
import type { Alias, Pack, Template } from './types.ts';

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

export function validatePack(text: string): Pack {
  if (text.length > 500_000) throw new Error('pack too large');
  const o = JSON.parse(text) as { version?: number; id?: unknown; templates?: unknown[]; dictionary?: unknown[] };
  if (o.version !== 1 || !str(o.id, 60)) throw new Error('pack needs "version": 1 and an "id"');
  const templates = (o.templates ?? []) as Template[];
  const dictionary = (o.dictionary ?? []) as Alias[];
  if (templates.length > 200 || dictionary.length > 5000) throw new Error('pack has too many entries');
  for (const t of templates) {
    if (!str(t.id, 60) || !str(t.institution, 60) || !str(t.pattern, LIMITS.patternChars) || !['debit', 'credit'].includes(t.direction)) {
      throw new Error(`template ${t.id ?? '?'}: missing or invalid field`);
    }
    if (!Array.isArray(t.senderKeys) || !Array.isArray(t.tests) || !t.tests.length) throw new Error(`template ${t.id}: needs senderKeys and at least one test`);
    const why = unsafePattern(t.pattern);
    if (why) throw new Error(`template ${t.id}: ${why}`);
  }
  for (const a of dictionary) if (!str(a.match, 80) || !str(a.category, 60)) throw new Error('dictionary entry needs match and category');
  return { id: o.id, templates, dictionary };
}
