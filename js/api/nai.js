// NovelAI HTTP client. Every endpoint used by the app lives here.
// The image host answers CORS preflights for any origin, so this runs as a
// plain static web page (no proxy needed).

import { state } from '../state.js';

export const IMAGE_HOST = 'https://image.novelai.net';
export const API_HOST = 'https://api.novelai.net';

export class NaiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function headers(json = true) {
  const key = (state.settings.apiKey || '').trim();
  if (!key) throw new NaiError(401, 'No NovelAI API key set. Add your persistent API token in Settings.');
  const h = { Authorization: 'Bearer ' + key };
  if (json) h['Content-Type'] = 'application/json';
  return h;
}

async function post(path, body, signal) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      res = await fetch(IMAGE_HOST + path, { method: 'POST', headers: headers(), body: JSON.stringify(body), signal });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      lastErr = new NaiError(0, 'Network error: ' + e.message);
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    if (res.ok) return res;
    let msg = '';
    try { const t = await res.text(); try { msg = JSON.parse(t).message || t; } catch { msg = t; } } catch { /* */ }
    if (res.status === 429 && attempt < 2) { await new Promise((r) => setTimeout(r, 2500 * (attempt + 1))); lastErr = new NaiError(429, msg); continue; }
    throw new NaiError(res.status, explain(res.status, msg));
  }
  throw lastErr;
}

function explain(status, msg) {
  if (status === 401) return 'NovelAI rejected the API key (401). Check it in Settings.';
  if (status === 402) return 'Not enough Anlas or an active subscription is required (402). ' + (msg || '');
  if (status === 429) return 'NovelAI is busy or you have a generation running elsewhere (429). Try again in a moment.';
  return `NovelAI error ${status}: ${msg || 'unknown error'}`;
}

// ------------------------------------------------------------------ zip

/** Extracts every file from a zip (store / deflate). Returns [{name, data:Uint8Array}] */
export async function unzip(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Response is not a zip archive');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    const lNameLen = dv.getUint16(local + 26, true), lExtra = dv.getUint16(local + 28, true);
    const start = local + 30 + lNameLen + lExtra;
    const raw = u8.subarray(start, start + csize);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else throw new Error('Unsupported zip compression ' + method);
    out.push({ name, data });
    p += 46 + nameLen + extraLen + commLen;
  }
  return out;
}

async function firstImage(res) {
  const ct = res.headers.get('content-type') || '';
  const buf = await res.arrayBuffer();
  if (ct.includes('image/')) return new Blob([buf], { type: ct.split(';')[0] });
  const files = await unzip(buf);
  const img = files.find((f) => /\.(png|webp|jpg)$/i.test(f.name)) || files[0];
  if (!img || !img.data.length) throw new Error('NovelAI returned an empty image. If you used Vibe Transfer and Precise Reference together, remove one.');
  const type = /\.webp$/i.test(img.name) ? 'image/webp' : /\.jpg$/i.test(img.name) ? 'image/jpeg' : 'image/png';
  return new Blob([img.data], { type });
}

// ------------------------------------------------------------------ endpoints

/** POST /ai/generate-image -> Blob (PNG with NovelAI metadata) */
export async function generateImage(body, signal) {
  const res = await post('/ai/generate-image', body, signal);
  return firstImage(res);
}

/** POST /ai/encode-vibe -> base64 of the binary vibe vector */
export async function encodeVibe(imageB64, model, informationExtracted, signal) {
  const res = await post('/ai/encode-vibe', { image: imageB64, model, information_extracted: informationExtracted }, signal);
  const u8 = new Uint8Array(await res.arrayBuffer());
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

/** POST /ai/augment-image (Director Tools) -> Blob */
export async function augmentImage({ image, width, height, reqType, defry, prompt }, signal) {
  const body = { image, width, height, req_type: reqType };
  if (defry != null) body.defry = defry;
  if (prompt) body.prompt = prompt;
  const res = await post('/ai/augment-image', body, signal);
  return firstImage(res);
}

/** GET subscription (Anlas + tier + V5 usage battery). Returns null on failure. */
export async function getSubscription() {
  if (!(state.settings.apiKey || '').trim()) return null;
  for (const host of [IMAGE_HOST, API_HOST]) {
    try {
      const res = await fetch(host + '/user/subscription', { headers: headers(false) });
      if (res.status === 401) return { error: 'unauthorized' };
      if (!res.ok) continue;
      const j = await res.json();
      const steps = j.trainingStepsLeft || {};
      return {
        tier: j.tier ?? 0,
        active: !!j.active,
        anlas: (steps.fixedTrainingStepsLeft || 0) + (steps.purchasedTrainingSteps || 0),
        // Opus V5 allowance: {percent 0-100, isNegative, timeUntilNextPercent (s)}
        usage: j.usage && typeof j.usage.percent === 'number' ? { percent: j.usage.percent, isNegative: !!j.usage.isNegative, secondsPerPercent: +j.usage.timeUntilNextPercent || 0 } : null,
        isOpus: (j.tier ?? 0) >= 3,
      };
    } catch { /* try next host */ }
  }
  return null;
}
