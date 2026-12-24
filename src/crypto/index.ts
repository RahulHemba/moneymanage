// AES-256-GCM data key, wrapped by an Argon2id (or PBKDF2) passphrase key and by a random recovery key.
import { argon2id } from 'hash-wasm';

export interface KdfParams { alg: 'argon2id' | 'pbkdf2'; salt: string; iterations: number; memoryKiB?: number }
export interface Sealed { iv: Uint8Array<ArrayBuffer>; ct: ArrayBuffer }
export interface KeyRecord { kdf: KdfParams; recoverySalt: string; byPass: Sealed; byRecovery: Sealed }

const enc = new TextEncoder();
const dec = new TextDecoder();
export const b64 = (b: ArrayBuffer | Uint8Array) => {
  const u = new Uint8Array(b);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
export const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

export async function seal(key: CryptoKey, data: Uint8Array<ArrayBuffer>, aad: string): Promise<Sealed> {
  const iv = random(12);
  return { iv, ct: await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, data) };
}
export const open = (key: CryptoKey, s: Sealed, aad: string) =>
  crypto.subtle.decrypt({ name: 'AES-GCM', iv: s.iv, additionalData: enc.encode(aad) }, key, s.ct);
export const sealJson = (key: CryptoKey, v: unknown, aad: string) => seal(key, enc.encode(JSON.stringify(v)), aad);
export const openJson = async <T>(key: CryptoKey, s: Sealed, aad: string) => JSON.parse(dec.decode(await open(key, s, aad))) as T;

export function defaultKdf(): KdfParams {
  const salt = b64(random(16));
  return typeof WebAssembly === 'object'
    ? { alg: 'argon2id', salt, iterations: 3, memoryKiB: 65536 }
    : { alg: 'pbkdf2', salt, iterations: 600_000 };
}

export async function passphraseKey(passphrase: string, p: KdfParams): Promise<CryptoKey> {
  const usage: KeyUsage[] = ['encrypt', 'decrypt'];
  // Refuse downgraded or absurd parameters from a tampered backup.
  const sane = p.alg === 'argon2id'
    ? p.iterations >= 2 && p.iterations <= 10 && p.memoryKiB! >= 19456 && p.memoryKiB! <= 262144
    : p.alg === 'pbkdf2' && p.iterations >= 600_000 && p.iterations <= 5_000_000;
  if (!sane) throw new Error('unsupported key derivation settings');
  const pass = passphrase.normalize('NFC');
  if (p.alg === 'argon2id') {
    const raw = await argon2id({
      password: pass, salt: unb64(p.salt), iterations: p.iterations, memorySize: p.memoryKiB!,
      parallelism: 1, hashLength: 32, outputType: 'binary'
    });
    return crypto.subtle.importKey('raw', new Uint8Array(raw), 'AES-GCM', false, usage);
  }
  const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: unb64(p.salt), iterations: p.iterations },
    base, { name: 'AES-GCM', length: 256 }, false, usage
  );
}

const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ0123456789'; // 32 symbols
export function newRecoveryKey(): string {
  const s = Array.from(random(32), (b) => ALPHABET[b & 31]).join(''); // 160 bits
  return s.match(/.{4}/g)!.join('-');
}
async function recoveryKek(recovery: string, salt: string): Promise<CryptoKey> {
  const clean = recovery.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const base = await crypto.subtle.importKey('raw', enc.encode(clean), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: unb64(salt), info: enc.encode('mm-recovery') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

// The data key bytes exist only long enough to be wrapped; the returned CryptoKey is non-extractable.
const importDek = (raw: Uint8Array<ArrayBuffer>) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

export async function createKeys(passphrase: string, kdf = defaultKdf()) {
  const raw = random(32);
  const recovery = newRecoveryKey();
  const recoverySalt = b64(random(16));
  const record: KeyRecord = {
    kdf,
    recoverySalt,
    byPass: await seal(await passphraseKey(passphrase, kdf), raw, 'dek'),
    byRecovery: await seal(await recoveryKek(recovery, recoverySalt), raw, 'dek-recovery')
  };
  const dek = await importDek(raw);
  raw.fill(0);
  return { record, recovery, dek };
}

async function unwrapRaw(record: KeyRecord, secret: { passphrase: string } | { recovery: string }) {
  const bytes = 'passphrase' in secret
    ? await open(await passphraseKey(secret.passphrase, record.kdf), record.byPass, 'dek')
    : await open(await recoveryKek(secret.recovery, record.recoverySalt), record.byRecovery, 'dek-recovery');
  return new Uint8Array(bytes);
}

export async function unlockKeys(record: KeyRecord, secret: { passphrase: string } | { recovery: string }) {
  const raw = await unwrapRaw(record, secret);
  const dek = await importDek(raw);
  raw.fill(0);
  return dek;
}

/** Change the passphrase without re-encrypting data. The recovery key stays valid. */
export async function rewrap(record: KeyRecord, secret: { passphrase: string } | { recovery: string }, next: string): Promise<KeyRecord> {
  const raw = await unwrapRaw(record, secret);
  const kdf = defaultKdf();
  const byPass = await seal(await passphraseKey(next, kdf), raw, 'dek');
  raw.fill(0);
  return { ...record, kdf, byPass };
}
