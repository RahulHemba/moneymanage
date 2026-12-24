// Precaches the build; turns Share Target posts into sealed inbox items without leaving the device.
import { sealToInbox } from '../crypto/inbox.ts';
import { LIMITS } from '../core/limits.ts';
import { get, openDb, tx } from '../store/db.ts';

declare const __PRECACHE__: string[];
declare const __VERSION__: string;
const sw = self as unknown as {
  addEventListener(type: string, fn: (e: any) => void): void;
  skipWaiting(): void;
  clients: { claim(): Promise<void> };
  registration: { scope: string };
};
const CACHE = 'mm-' + __VERSION__;

sw.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(__PRECACHE__))));
sw.addEventListener('activate', (e) =>
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('mm-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => sw.clients.claim())
  )
);
// A new version waits until the user accepts it, never mid-write.
sw.addEventListener('message', (e) => e.data === 'activate' && sw.skipWaiting());

sw.addEventListener('fetch', (e) => {
  const req: Request = e.request;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (req.method === 'POST' && url.pathname.endsWith('/share')) return e.respondWith(receiveShare(req));
  if (req.method !== 'GET') return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // ignoreVary: module scripts send an Origin header the precache request did not, so
    // a server's "Vary: Origin" would otherwise miss the cache and blank the app offline.
    const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate', ignoreVary: true });
    if (hit) return hit;
    try {
      return await fetch(req);
    } catch (err) {
      const shell = req.mode === 'navigate' ? await cache.match('./') : undefined;
      if (shell) return shell;
      throw err;
    }
  })());
});

async function receiveShare(req: Request): Promise<Response> {
  let result = 'failed';
  try {
    const form = await req.formData();
    const body = [form.get('title'), form.get('text')].filter((v) => typeof v === 'string' && v).join(' ').slice(0, LIMITS.messageChars + 1);
    const db = await openDb();
    const meta = await get<{ inboxPublic: JsonWebKey }>(db, 'meta', 'vault');
    if (body && meta) {
      const item = await sealToInbox(meta.inboxPublic, { src: 'share', body });
      await tx(db, ['inbox'], 'readwrite', (s) => {
        const count = s('inbox').count();
        count.onsuccess = () => count.result < LIMITS.batchMessages && s('inbox').add(item);
        return () => {};
      });
      result = 'ok';
    } else result = meta ? 'empty' : 'no-vault';
    db.close();
  } catch { /* reported to the page */ }
  return Response.redirect(new URL('./#shared-' + result, sw.registration.scope).href, 303);
}
