import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { Vault } from '../src/store/vault.ts';
import { getAll } from '../src/store/db.ts';
import { createKeys, unlockKeys, rewrap, defaultKdf, seal, open, type KdfParams } from '../src/crypto/index.ts';
import { newInboxKeys, openFromInbox, sealToInbox } from '../src/crypto/inbox.ts';
import { monthFlow } from '../src/core/ledger.ts';
import { stateOps, synthState } from './generator.ts';

// Weakest accepted settings, to keep tests quick.
const fast = (): KdfParams => ({ ...defaultKdf(), iterations: 2, memoryKiB: 19456 });
let n = 0;
const make = async () => {
  const name = 'mm-test-' + ++n;
  const pass = crypto.randomUUID();
  return { name, pass, ...(await Vault.create(pass, name, fast())) };
};

describe('crypto', () => {
  it('unlocks with passphrase or recovery key, also after rewrap', async () => {
    const { record, recovery, dek } = await createKeys('first passphrase', fast());
    const box = await seal(dek, new Uint8Array([1, 2, 3]), 'a');
    const read = async (k: CryptoKey) => [...new Uint8Array(await open(k, box, 'a'))];
    expect(await read(await unlockKeys(record, { recovery: recovery.toLowerCase() }))).toEqual([1, 2, 3]);
    const next = await rewrap(record, { passphrase: 'first passphrase' }, 'second passphrase');
    expect(await read(await unlockKeys(next, { passphrase: 'second passphrase' }))).toEqual([1, 2, 3]);
    expect(await read(await unlockKeys(next, { recovery }))).toEqual([1, 2, 3]);
    await expect(unlockKeys(next, { passphrase: 'first passphrase' })).rejects.toThrow();
    await expect(open(dek, box, 'b')).rejects.toThrow();
  });
  it('works with the PBKDF2 fallback and refuses weakened parameters', async () => {
    const kdf: KdfParams = { alg: 'pbkdf2', salt: defaultKdf().salt, iterations: 600_000 };
    const { record } = await createKeys('some passphrase', kdf);
    await expect(unlockKeys(record, { passphrase: 'some passphrase' })).resolves.toBeDefined();
    await expect(createKeys('some passphrase', { ...kdf, iterations: 1000 })).rejects.toThrow(/unsupported/);
  });
  it('seals inbox items that only the private key opens', async () => {
    const a = await newInboxKeys(), b = await newInboxKeys();
    const item = await sealToInbox(a.publicKey, { body: 'hi' });
    expect(await openFromInbox(a.privateKey, item)).toEqual({ body: 'hi' });
    await expect(openFromInbox(b.privateKey, item)).rejects.toThrow();
  });
});

describe('vault', () => {
  it('persists, encrypts, undoes', async () => {
    const { vault, name, pass } = await make();
    const s = synthState(200);
    await vault.commit(stateOps(s), 'import');
    const stored = JSON.stringify((await getAll(vault.db, 'rec')).map((r) => [r.key, new TextDecoder().decode((r.value as { ct: ArrayBuffer }).ct)]));
    expect(stored).not.toContain('SYNTH-');
    vault.close();
    const back = await Vault.unlock({ passphrase: pass }, name);
    expect(back.state.txn.size).toBe(200);
    expect(monthFlow(back.state, '2031-01')).toEqual(monthFlow(s, '2031-01'));
    expect(await back.undo()).toBe('import');
    expect(back.state.txn.size).toBe(0);
  });

  it('writes nothing when storage fails', async () => {
    const { vault, name, pass } = await make();
    const put = IDBObjectStore.prototype.put;
    let calls = 0;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      if (++calls === 50) throw new DOMException('full', 'QuotaExceededError');
      return put.apply(this, args);
    });
    await expect(vault.commit(stateOps(synthState(100)), 'import')).rejects.toThrow(/storage is full/);
    spy.mockRestore();
    expect(vault.state.txn.size).toBe(0);
    vault.close();
    expect((await Vault.unlock({ passphrase: pass }, name)).state.txn.size).toBe(0);
  });

  it('refuses a write on top of another tab’s change', async () => {
    const { vault, name, pass } = await make();
    const other = await Vault.unlock({ passphrase: pass }, name);
    await vault.commit(stateOps(synthState(1)), 'a');
    await expect(other.commit(stateOps(synthState(1, 5)), 'b')).rejects.toThrow(/another tab/);
  });

  it('cools down after repeated wrong passphrases', async () => {
    const { name, pass } = await make();
    const now = Date.now();
    for (let i = 0; i < 3; i++) await expect(Vault.unlock({ passphrase: 'wrong wrong' }, name, now)).rejects.toThrow(/wrong/);
    await expect(Vault.unlock({ passphrase: pass }, name, now)).rejects.toThrow(/wait 2 s/);
    await expect(Vault.unlock({ passphrase: pass }, name, now + 2001)).resolves.toBeDefined();
  });

  it('backs up, restores into an empty vault identically, and merges without duplicates', async () => {
    const a = await make(), b = await make();
    await a.vault.commit(stateOps(synthState(100)), 'import');
    const file = await a.vault.backup('backup passphrase', fast());
    expect(file).not.toContain('SYNTH-');
    await expect(Vault.readBackup(file, 'nope nope nope')).rejects.toThrow(/wrong passphrase/);
    const data = await Vault.readBackup(file, 'backup passphrase');
    await b.vault.restore(data, 'replace');
    expect(b.vault.state.txn).toEqual(a.vault.state.txn);
    expect(await b.vault.restore(data, 'merge')).toBe(0);
  });
});
