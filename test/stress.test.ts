import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { Vault } from '../src/store/vault.ts';
import { Ingest } from '../src/core/ingest.ts';
import { makeJob } from '../src/core/work.ts';
import { findGaps } from '../src/core/reconcile.ts';
import { monthFlow } from '../src/core/ledger.ts';
import { parseJsonl } from '../src/core/files.ts';
import { defaultKdf } from '../src/crypto/index.ts';
import { stateOps, synthMessages, synthState, toJsonl } from './generator.ts';

const timed = async <T>(label: string, fn: () => T | Promise<T>) => {
  const t0 = performance.now();
  const out = await fn();
  console.log(`[bench] ${label}: ${Math.round(performance.now() - t0)} ms`);
  return out;
};

describe('scale', { timeout: 300_000 }, () => {
  it.each([10_000, 50_000])('store, unlock and query %i txns', async (size) => {
    const pass = crypto.randomUUID(), name = 'mm-bench-' + size;
    const { vault } = await Vault.create(pass, name, { ...defaultKdf(), iterations: 2, memoryKiB: 19456 });
    const s = synthState(size);
    await timed(`${size} commit`, () => vault.commit(stateOps(s), 'bulk', false));
    vault.close();
    const back = await timed(`${size} unlock+load`, () => Vault.unlock({ passphrase: pass }, name));
    expect(back.state.txn.size).toBe(size);
    await timed(`${size} month flow`, () => monthFlow(back.state, '2031-06'));
    await timed(`${size} gap scan`, () => findGaps(back.state));
  });

  it('imports 20k messages and re-imports them three times with 0 duplicates', async () => {
    const state = synthState(0);
    const text = toJsonl(synthMessages(state.account.get('syn-bank-0')!, 20_000));
    const run = async () => {
      const job = makeJob({ accounts: [...state.account.values()], packs: [], rules: [], memory: [], today: '2031-03-28' });
      const ingest = new Ingest(state);
      for (const item of parseJsonl(text).items) {
        const p = await job(item);
        ingest.add(p.draft, p.hash);
      }
      for (const o of ingest.result()) (state[o.t] as Map<string, unknown>).set(o.id, o.v);
      return ingest.summary;
    };
    expect((await timed('20k first import', run)).posted).toBe(20_000);
    for (let i = 0; i < 3; i++) {
      const s = await timed('20k re-import', run);
      expect(s.posted + s.provisional + s.attached).toBe(0);
    }
    expect(state.txn.size).toBe(20_000);
    expect(findGaps(state)).toEqual([]);
  });
});
