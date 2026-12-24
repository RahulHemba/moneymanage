// Write-only inbox: the service worker can encrypt shared text while the vault is locked, but cannot read it.
const enc = new TextEncoder();
const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const;

export interface InboxItem { epk: JsonWebKey; iv: Uint8Array<ArrayBuffer>; ct: ArrayBuffer }

async function shared(priv: CryptoKey, pub: CryptoKey, usage: KeyUsage) {
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const base = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode('mm-inbox') },
    base, { name: 'AES-GCM', length: 256 }, false, [usage]
  );
}

export async function newInboxKeys() {
  const pair = await crypto.subtle.generateKey(CURVE, true, ['deriveBits']);
  return {
    publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey),
    privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey)
  };
}

export async function sealToInbox(publicJwk: JsonWebKey, value: unknown): Promise<InboxItem> {
  const pub = await crypto.subtle.importKey('jwk', publicJwk, CURVE, false, []);
  const eph = await crypto.subtle.generateKey(CURVE, true, ['deriveBits']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, await shared(eph.privateKey, pub, 'encrypt'), enc.encode(JSON.stringify(value))
  );
  return { epk: await crypto.subtle.exportKey('jwk', eph.publicKey), iv, ct };
}

export async function openFromInbox<T>(privateJwk: JsonWebKey, item: InboxItem): Promise<T> {
  const priv = await crypto.subtle.importKey('jwk', privateJwk, CURVE, false, ['deriveBits']);
  const epk = await crypto.subtle.importKey('jwk', item.epk, CURVE, false, []);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: item.iv }, await shared(priv, epk, 'decrypt'), item.ct);
  return JSON.parse(new TextDecoder().decode(pt)) as T;
}
