// The unlocked session: vault, worker access, commit with budget alerts.
import workerUrl from '../worker/parse.worker.ts?worker&url';
import { localDate, monthOf } from '../core/dates.ts';
import { runGuarded, type PortLike } from '../core/guard.ts';
import { assertBalanced, monthFlow } from '../core/ledger.ts';
import { LIMITS } from '../core/limits.ts';
import type { Context, Parsed } from '../core/work.ts';
import type { Incoming, Op, Template } from '../core/types.ts';
import { DB_NAME } from '../store/db.ts';
import { Vault } from '../store/vault.ts';
import { toast } from './dom.ts';
import { scriptUrl } from './tt.ts';

export const dbName = DB_NAME;

const DEMO_DB = 'mm-demo';
const dropDemo = () => new Promise<void>((done) => {
  const req = indexedDB.deleteDatabase(DEMO_DB);
  req.onsuccess = req.onerror = req.onblocked = () => done();
});

/** `?demo`: a throwaway database of fake data with a random passphrase, rebuilt on every load. */
export const demo = __DEMO__ && new URLSearchParams(location.search).has('demo')
  ? {
      async open() {
        await dropDemo();
        const { demoOps } = await import('../../test/demo.ts');
        const { vault } = await Vault.create(crypto.randomUUID(), DEMO_DB);
        await vault.commit(demoOps(), 'demo data', false);
        session.vault = vault;
      },
      async wipe() {
        session.vault.close();
        await dropDemo();
        location.replace(location.pathname);
      }
    }
  : undefined;

export const session = { vault: null as unknown as Vault, month: monthOf(localDate()), render: () => {} };
export const state = () => session.vault.state;

export async function commit(ops: Op[], label: string, message = 'Saved') {
  for (const o of ops) if (o.t === 'txn' && o.v) assertBalanced(o.v.postings);
  const month = monthOf(localDate());
  const before = monthFlow(state(), month).byCategory;
  const added = ops.filter((o) => o.t === 'txn' && o.v && !state().txn.has(o.id)).length;
  if (added) {
    const s = state().settings.get('settings') ?? { id: 'settings' as const, expectedIncome: {}, txnsSinceBackup: 0 };
    ops = [...ops, { t: 'settings', id: s.id, v: { ...s, txnsSinceBackup: s.txnsSinceBackup + added } }];
  }
  await session.vault.commit(ops, label);

  // One combined alert per write, only for thresholds crossed just now.
  const after = monthFlow(state(), month).byCategory;
  const alerts: string[] = [];
  for (const a of state().account.values()) {
    if (!a.budget) continue;
    const x = before.get(a.id) ?? 0, y = after.get(a.id) ?? 0;
    for (const pct of [100, 80]) {
      const line = (a.budget * pct) / 100;
      if (x < line && y >= line) { alerts.push(`${a.name} at ${pct}%`); break; }
    }
  }
  toast(alerts.length ? `${message}. Budget: ${alerts.join(', ')}` : message);
  session.render();
}

const spawn = () => new Worker(scriptUrl(workerUrl), { type: 'module' }) as unknown as PortLike;
const options = { timeoutMs: LIMITS.parseTimeoutMs, startMs: LIMITS.workerStartMs, chunk: LIMITS.chunk };

export function parseAll(items: Incoming[], onProgress: (n: number) => void): Promise<Parsed[]> {
  const s = state();
  const context: Context = {
    accounts: [...s.account.values()], packs: [...s.pack.values()], rules: [...s.rule.values()],
    memory: [...s.memory.values()], today: localDate()
  };
  return runGuarded<Incoming, Context, Parsed>(spawn, context, items, {
    ...options,
    onProgress,
    onTimeout: (item) => ({
      hash: crypto.randomUUID(),
      draft: {
        cls: 'UNKNOWN', src: item.src, body: item.body.slice(0, LIMITS.messageChars), sender: item.sender, ts: item.ts,
        date: localDate(), dateAssumed: true, template: false, confidence: 0, timedOut: true
      }
    })
  });
}

/** Runs each template's own test vectors in the guarded worker. */
export async function testTemplates(templates: Template[]) {
  const context: Context = { accounts: [], packs: [], rules: [], memory: [], today: localDate() };
  const out = await runGuarded<{ test: Template }, Context, string | null>(spawn, context, templates.map((test) => ({ test })), {
    ...options, onTimeout: (i) => i.test.id
  });
  const failed = out.filter(Boolean);
  if (failed.length) throw new Error(`template tests failed or timed out: ${failed.join(', ')}`);
}
