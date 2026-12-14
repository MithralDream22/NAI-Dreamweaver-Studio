// Tiny promise wrapper around IndexedDB. One database, a few object stores.

const DB_NAME = 'nai-dreamweaver-studio';
const DB_VERSION = 1;
const STORES = {
  images: { keyPath: 'id', indexes: ['created'] },   // generation history {id, created, blob, thumb, w, h, meta, fav}
  stamps: { keyPath: 'id', indexes: ['created'] },   // stamp library {id, name, folder, fav, created, blob, thumb, w, h}
  assets: { keyPath: 'id' },                         // vibe / reference images {id, kind, blob, thumb, encodings}
  kv: { keyPath: 'k' },                              // misc cache {k, v}
};

let dbp = null;
export function openDb() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, def] of Object.entries(STORES)) {
        if (db.objectStoreNames.contains(name)) continue;
        const st = db.createObjectStore(name, { keyPath: def.keyPath });
        for (const ix of def.indexes || []) st.createIndex(ix, ix);
      }
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
  return dbp;
}

function wrap(req) {
  return new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
}

export async function put(store, value) {
  const db = await openDb();
  return wrap(db.transaction(store, 'readwrite').objectStore(store).put(value));
}
export async function get(store, key) {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).get(key));
}
export async function del(store, key) {
  const db = await openDb();
  return wrap(db.transaction(store, 'readwrite').objectStore(store).delete(key));
}
export async function all(store) {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).getAll());
}
export async function clearStore(store) {
  const db = await openDb();
  return wrap(db.transaction(store, 'readwrite').objectStore(store).clear());
}
/** Newest first, without loading full blobs into memory more than needed. */
export async function listByCreated(store, limit = 500) {
  const db = await openDb();
  return new Promise((res, rej) => {
    const out = [];
    const req = db.transaction(store).objectStore(store).index('created').openCursor(null, 'prev');
    req.onsuccess = () => {
      const c = req.result;
      if (!c || out.length >= limit) return res(out);
      out.push(c.value); c.continue();
    };
    req.onerror = () => rej(req.error);
  });
}
export async function kvGet(k, fallback = null) { const r = await get('kv', k).catch(() => null); return r ? r.v : fallback; }
export async function kvSet(k, v) { return put('kv', { k, v }); }
