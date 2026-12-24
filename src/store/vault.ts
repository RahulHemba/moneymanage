// Encrypted store. Records are sealed one by one; the ledger lives in memory while unlocked.
import { b64, createKeys, open, openJson, passphraseKey, rewrap, seal, sealJson, unb64, unlockKeys, type KdfParams, type KeyRecord, type Sealed } from '../crypto/index.ts';
import { newInboxKeys, openFromInbox, type InboxItem } from '../crypto/inbox.ts';
import { assertBalanced, defaultOps } from '../core/ledger.ts';
import { cooldownMs, LIMITS } from '../core/limits.ts';
import { emptyState, type Incoming, type Op, type State, type Table } from '../core/types.ts';
import { DB_NAME, get, getAll, openDb, tx } from './db.ts';

const SCHEMA = 1;
const LOG_KEEP = 30;
interface Meta { schema: number; keys: KeyRecord; inboxPublic: JsonWebKey; inboxPrivate: Sealed }
interface Guard { failures: number; lockedUntil: number }
export interface LogEntry { seq: number; ts: number; label: string; before: Op[] }
interface BackupFile { magic: 'mmbk'; schema: number; kdf: KdfParams; iv: string; ct: string }

export type Secret = { passphrase: string } | { recovery: string };

export class Vault {
  state: State = emptyState();
  log: LogEntry[] = [];
  private seq = 0;
  private rev = 0;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(readonly db: IDBDatabase, private dek: CryptoKey, private meta: Meta) {}

  static async exists(name = DB_NAME) {
    const db = await openDb(name);
    const meta = await get<Meta>(db, 'meta', 'vault');
    db.close();
    return !!meta;
  }

  static async create(passphrase: string, name = DB_NAME, kdf?: KdfParams) {
    if (passphrase.length < 10) throw new Error('use at least 10 characters');
    const db = await openDb(name);
    if (await get(db, 'meta', 'vault')) throw new Error('a vault already exists');
    const { record, recovery, dek } = await createKeys(passphrase, kdf);
    const inbox = await newInboxKeys();
    const meta: Meta = {
      schema: SCHEMA, keys: record, inboxPublic: inbox.publicKey,
      inboxPrivate: await sealJson(dek, inbox.privateKey, 'inbox-key')
    };
    await tx(db, ['meta'], 'readwrite', (s) => { s('meta').put(meta, 'vault'); return () => {}; });
    const vault = new Vault(db, dek, meta);
    await vault.commit(defaultOps(), 'setup', false);
    return { vault, recovery };
  }

  /** Failed attempts are persisted and back off exponentially. The KDF is the real defence. */
  static async unlock(secret: Secret, name = DB_NAME, now = Date.now()) {
    const db = await openDb(name);
    const meta = await get<Meta>(db, 'meta', 'vault');
    if (!meta) throw new Error('no vault on this device');
    if (meta.schema > SCHEMA) throw new Error('data was written by a newer version of the app');
    const guard = (await get<Guard>(db, 'meta', 'guard')) ?? { failures: 0, lockedUntil: 0 };
    if (now < guard.lockedUntil) throw new Error(`too many attempts: wait ${Math.ceil((guard.lockedUntil - now) / 1000)} s`);
    const setGuard = (g: Guard) => tx(db, ['meta'], 'readwrite', (s) => { s('meta').put(g, 'guard'); return () => {}; });
    // Count the attempt before deriving, so closing the tab does not skip the penalty.
    const failures = guard.failures + 1;
    await setGuard({ failures, lockedUntil: now + cooldownMs(failures) });
    let dek: CryptoKey;
    try {
      dek = await unlockKeys(meta.keys, secret);
    } catch {
      throw new Error('passphrase' in secret ? 'wrong passphrase' : 'wrong recovery key');
    }
    await setGuard({ failures: 0, lockedUntil: 0 });
    const vault = new Vault(db, dek, meta);
    await vault.load();
    return vault;
  }

  private async load() {
    this.state = emptyState();
    this.log = [];
    const rows = await getAll<Sealed>(this.db, 'rec');
    for (let i = 0; i < rows.length; i += LIMITS.chunk) {
      await Promise.all(rows.slice(i, i + LIMITS.chunk).map(async ({ key, value }) => {
        const k = String(key), slash = k.indexOf('/');
        const table = k.slice(0, slash), id = k.slice(slash + 1);
        const v = await openJson<any>(this.dek, value, `${SCHEMA}/${k}`);
        if (table === 'log') this.log.push(v);
        else (this.state[table as Table] as Map<string, unknown>).set(id, v);
      }));
    }
    this.log.sort((a, b) => a.seq - b.seq);
    this.seq = this.log.at(-1)?.seq ?? 0;
    this.rev = (await get<number>(this.db, 'meta', 'rev')) ?? 0;
  }

  /** Serialised across this tab and, where Web Locks exist, across tabs. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = () => (globalThis.navigator?.locks ? (navigator.locks.request(`mm-write-${this.db.name}`, fn) as Promise<T>) : fn());
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  /** All-or-nothing write. Memory changes only after storage succeeded. */
  commit(ops: Op[], label: string, undoable = true, drop?: number): Promise<void> {
    if (!ops.length) return Promise.resolve();
    return this.exclusive(async () => {
      if (((await get<number>(this.db, 'meta', 'rev')) ?? 0) !== this.rev) throw new Error('data changed in another tab: reload');
      const before = ops.map((o) => ({ t: o.t, id: o.id, v: (this.state[o.t].get(o.id) ?? null) as any })) as Op[];
      const writes: [string, Sealed | null][] = [];
      for (let i = 0; i < ops.length; i += LIMITS.chunk) {
        writes.push(...(await Promise.all(ops.slice(i, i + LIMITS.chunk).map(async (o): Promise<[string, Sealed | null]> => {
          const key = `${o.t}/${o.id}`;
          return [key, o.v === null ? null : await sealJson(this.dek, o.v, `${SCHEMA}/${key}`)];
        }))));
      }
      let entry: LogEntry | undefined;
      if (undoable) {
        entry = { seq: this.seq + 1, ts: Date.now(), label, before };
        writes.push([`log/${entry.seq}`, await sealJson(this.dek, entry, `${SCHEMA}/log/${entry.seq}`)]);
      }
      if (drop !== undefined) writes.push([`log/${drop}`, null]);
      const expired = entry ? this.log.slice(0, Math.max(0, this.log.length + 1 - LOG_KEEP)) : [];
      for (const e of expired) writes.push([`log/${e.seq}`, null]);

      try {
        await tx(this.db, ['rec', 'meta'], 'readwrite', (s) => {
          const rec = s('rec');
          for (const [key, value] of writes) value === null ? rec.delete(key) : rec.put(value, key);
          s('meta').put(this.rev + 1, 'rev');
          return () => {};
        });
      } catch (e) {
        const quota = (e as DOMException)?.name === 'QuotaExceededError';
        throw new Error(quota ? 'storage is full: nothing was saved. Export a backup and free space.' : `save failed, nothing was written: ${(e as Error).message}`);
      }

      this.rev++;
      for (const o of ops) {
        const map = this.state[o.t] as Map<string, unknown>;
        if (o.v === null) map.delete(o.id);
        else map.set(o.id, o.v);
      }
      if (entry) {
        this.seq = entry.seq;
        this.log = [...this.log.slice(expired.length), entry];
      }
      if (drop !== undefined) this.log = this.log.filter((e) => e.seq !== drop);
    });
  }

  async undo(): Promise<string | undefined> {
    const last = this.log.at(-1);
    if (!last) return;
    await this.commit(last.before, 'undo', false, last.seq);
    return last.label;
  }

  async changePassphrase(current: Secret, next: string) {
    if (next.length < 10) throw new Error('use at least 10 characters');
    const meta = { ...this.meta, keys: await rewrap(this.meta.keys, current, next) };
    await tx(this.db, ['meta'], 'readwrite', (s) => { s('meta').put(meta, 'vault'); return () => {}; });
    this.meta = meta;
  }

  /** Reads shared items; `clear` removes only those already turned into records. */
  async readInbox(): Promise<{ items: Incoming[]; clear: () => Promise<void> }> {
    const rows = (await getAll<InboxItem>(this.db, 'inbox')).slice(0, LIMITS.batchMessages);
    const priv = await openJson<JsonWebKey>(this.dek, this.meta.inboxPrivate, 'inbox-key');
    const items: Incoming[] = [];
    for (const r of rows) {
      try { items.push(await openFromInbox<Incoming>(priv, r.value)); } catch { /* sealed for an older vault */ }
    }
    const clear = () => tx(this.db, ['inbox'], 'readwrite', (s) => {
      for (const r of rows) s('inbox').delete(r.key);
      return () => {};
    });
    return { items, clear };
  }

  // ---- backup / restore ----

  /** Encrypted with a passphrase of the user's choice, independent of this device's keys. */
  async backup(passphrase: string, kdf: KdfParams): Promise<string> {
    const dump = Object.fromEntries(Object.entries(this.state).map(([t, m]) => [t, [...(m as Map<string, unknown>).entries()]]));
    const sealed = await seal(await passphraseKey(passphrase, kdf), new TextEncoder().encode(JSON.stringify(dump)), `mmbk/${SCHEMA}`);
    const file: BackupFile = { magic: 'mmbk', schema: SCHEMA, kdf, iv: b64(sealed.iv), ct: b64(sealed.ct) };
    return JSON.stringify(file);
  }

  /** Decrypts and validates without writing, so the user can preview counts first. */
  static async readBackup(text: string, passphrase: string): Promise<State> {
    let f: BackupFile;
    try { f = JSON.parse(text) as BackupFile; } catch { throw new Error('not a backup file'); }
    if (f.magic !== 'mmbk') throw new Error('not a backup file');
    if (f.schema > SCHEMA) throw new Error('backup is from a newer version of the app');
    let pt: ArrayBuffer;
    try {
      pt = await open(await passphraseKey(passphrase, f.kdf), { iv: unb64(f.iv), ct: unb64(f.ct).buffer }, `mmbk/${f.schema}`);
    } catch {
      throw new Error('wrong passphrase or damaged file');
    }
    const dump = JSON.parse(new TextDecoder().decode(pt)) as Record<string, [string, unknown][]>;
    const state = emptyState();
    for (const t of Object.keys(state) as Table[]) (state as any)[t] = new Map(dump[t] ?? []);
    for (const t of state.txn.values()) assertBalanced(t.postings);
    return state;
  }

  /** replace: current data becomes the backup. merge: only records that are missing are added. */
  async restore(from: State, mode: 'replace' | 'merge'): Promise<number> {
    const ops: Op[] = [];
    for (const t of Object.keys(this.state) as Table[]) {
      const mine = this.state[t] as Map<string, unknown>, theirs = from[t] as Map<string, unknown>;
      for (const [id, v] of theirs) if (mode === 'replace' || !mine.has(id)) ops.push({ t, id, v } as Op);
      if (mode === 'replace') for (const id of mine.keys()) if (!theirs.has(id)) ops.push({ t, id, v: null } as Op);
    }
    await this.commit(ops, `restore (${mode})`);
    return ops.length;
  }

  close() {
    this.state = emptyState();
    this.log = [];
    this.db.close();
  }
}
