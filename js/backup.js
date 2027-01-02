// One-file backup of everything worth moving to another device: settings (and, if wanted, the NovelAI key),
// prompt state, chunks, hotkeys, tool settings, stamps, saved vibes and precise references.
// The image history is left out. Blobs travel as base64 inside the JSON.

import * as db from './db.js';
import { state, saveAll } from './state.js';

const APP = 'nai-dreamweaver-studio';
// kv entries that are only caches (downloaded tag wikis / groups) or tied to this device (a folder handle)
const KV_SKIP = /^(wiki:|groups:|tags:|downloadDir$)/;

function b64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function unb64(s) { const bin = atob(s), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; }

/** Plain JSON copy of a stored record: Blobs and byte arrays become {$blob} / {$u8}; handles are dropped. */
async function pack(v) {
  if (v instanceof Blob) return { $blob: b64(new Uint8Array(await v.arrayBuffer())), type: v.type };
  if (v instanceof ArrayBuffer) return { $u8: b64(new Uint8Array(v)), ab: true };
  if (ArrayBuffer.isView(v)) return { $u8: b64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)), kind: v.constructor.name };
  if (typeof FileSystemHandle !== 'undefined' && v instanceof FileSystemHandle) return undefined;
  if (Array.isArray(v)) return Promise.all(v.map(pack));
  if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) { const p = await pack(x); if (p !== undefined) o[k] = p; } return o; }
  return v;
}
function unpack(v) {
  if (Array.isArray(v)) return v.map(unpack);
  if (v && typeof v === 'object') {
    if (typeof v.$blob === 'string') return new Blob([unb64(v.$blob)], { type: v.type || '' });
    if (typeof v.$u8 === 'string') { const u8 = unb64(v.$u8); if (v.ab) return u8.buffer; const C = globalThis[v.kind]; return C && C !== Uint8Array && C.BYTES_PER_ELEMENT ? new C(u8.buffer) : u8; }
    const o = {}; for (const [k, x] of Object.entries(v)) o[k] = unpack(x); return o;
  }
  return v;
}

export async function makeBackup({ withKey = true } = {}) {
  saveAll();
  const ls = {};
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('ndws.')) ls[k] = localStorage.getItem(k); }
  if (!withKey && ls['ndws.settings.v1']) { try { const s = JSON.parse(ls['ndws.settings.v1']); delete s.apiKey; ls['ndws.settings.v1'] = JSON.stringify(s); } catch { /* leave it */ } }
  const stamps = await db.all('stamps'), assets = await db.all('assets'), kv = (await db.all('kv')).filter((r) => !KV_SKIP.test(String(r.k)));
  const data = { app: APP, kind: 'backup', v: 2, created: new Date().toISOString(), withKey, ls, stores: { stamps: await pack(stamps), assets: await pack(assets), kv: await pack(kv) } };
  return new Blob([JSON.stringify(data)], { type: 'application/json' });
}

/** What a file holds, for the confirmation. Throws for a file that isn't a Dreamweaver backup / settings file. */
export function describe(d) {
  if (d?.app !== APP) throw new Error('This isn’t a Dreamweaver settings file.');
  if (d.kind !== 'backup') return { old: true };
  let chunks = 0; try { chunks = (JSON.parse(d.ls['ndws.chunks.v1'] || '{}').items || JSON.parse(d.ls['ndws.chunks.v1'] || '{}').chunks || []).length; } catch { /* unknown shape */ }
  return { stamps: d.stores?.stamps?.length || 0, assets: d.stores?.assets?.length || 0, withKey: !!d.withKey, created: d.created, chunks };
}

/** Replaces this device's settings, stamps, vibes and references with the backup's. The history stays. */
export async function restoreBackup(d) {
  if (d.kind !== 'backup') return restoreOld(d);
  const keepKey = state.settings.apiKey;
  for (const k of Object.keys(localStorage)) if (k.startsWith('ndws.')) localStorage.removeItem(k);
  for (const [k, v] of Object.entries(d.ls || {})) localStorage.setItem(k, v);
  if (!d.withKey && keepKey) {   // the file has no key: keep the one this device has
    const s = JSON.parse(localStorage.getItem('ndws.settings.v1') || '{}'); s.apiKey = keepKey; localStorage.setItem('ndws.settings.v1', JSON.stringify(s));
  }
  for (const store of ['stamps', 'assets']) {
    await db.clearStore(store);
    for (const r of unpack(d.stores?.[store] || [])) await db.put(store, r);
  }
  for (const r of unpack(d.stores?.kv || [])) await db.put('kv', r);
  window.__ndwsSkipSave = true;   // don't let the page write its old state back while reloading
}

/** Files from "Export settings & chunks" before 1.20. */
function restoreOld(d) {
  const key = state.settings.apiKey;
  Object.assign(state.settings, d.settings || {}, { apiKey: key });
  Object.assign(state.gen, d.gen || {});
  Object.assign(state.chunks, d.chunks || {});
  saveAll();
}
