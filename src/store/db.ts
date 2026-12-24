export const DB_NAME = 'mm';
export type StoreName = 'meta' | 'rec' | 'inbox';

export function openDb(name = DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('meta');
      req.result.createObjectStore('rec');
      req.result.createObjectStore('inbox', { autoIncrement: true });
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
}

/** Runs `work` in one transaction: everything commits or nothing does. */
export function tx<T>(db: IDBDatabase, stores: StoreName[], mode: IDBTransactionMode, work: (s: (n: StoreName) => IDBObjectStore) => () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let done: () => T;
    t.oncomplete = () => resolve(done());
    t.onabort = () => reject(t.error ?? new Error('storage write aborted'));
    try {
      done = work((n) => t.objectStore(n));
    } catch (e) {
      t.abort();
      reject(e);
    }
  });
}

export const get = <T>(db: IDBDatabase, store: StoreName, key: IDBValidKey) =>
  tx<T | undefined>(db, [store], 'readonly', (s) => {
    const r = s(store).get(key);
    return () => r.result as T | undefined;
  });

export const getAll = <T>(db: IDBDatabase, store: StoreName) =>
  tx<{ key: IDBValidKey; value: T }[]>(db, [store], 'readonly', (s) => {
    const k = s(store).getAllKeys();
    const v = s(store).getAll();
    return () => v.result.map((value, i) => ({ key: k.result[i]!, value: value as T }));
  });
