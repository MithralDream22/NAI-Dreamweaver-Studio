// PNG text-chunk reading/writing (NovelAI stores generation settings in tEXt "Comment").

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
let CRC_TABLE = null;
function crc32(u8) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function isPng(u8) { return SIG.every((b, i) => u8[i] === b); }

/** Returns {key: text} from tEXt / iTXt chunks. */
export async function readPngText(blob) {
  const u8 = new Uint8Array(await blob.arrayBuffer());
  if (!isPng(u8)) return {};
  const dv = new DataView(u8.buffer);
  const out = {};
  let p = 8;
  const dec = new TextDecoder('latin1'), utf = new TextDecoder('utf-8');
  while (p + 8 <= u8.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]);
    const data = u8.subarray(p + 8, p + 8 + len);
    if (type === 'tEXt') {
      const z = data.indexOf(0);
      const raw = data.subarray(z + 1);
      let text;
      try { text = utf.decode(raw); } catch { text = dec.decode(raw); }
      out[dec.decode(data.subarray(0, z))] = text;
    } else if (type === 'iTXt') {
      const z = data.indexOf(0);
      const key = dec.decode(data.subarray(0, z));
      const comp = data[z + 1];
      let q = z + 3;
      q = data.indexOf(0, q) + 1; // language tag
      q = data.indexOf(0, q) + 1; // translated keyword
      let body = data.subarray(q);
      if (comp) body = new Uint8Array(await new Response(new Blob([body]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
      out[key] = utf.decode(body);
    } else if (type === 'IEND') break;
    p += 12 + len;
  }
  return out;
}

/** Adds/replaces text chunks (written as iTXt, uncompressed, UTF-8). early: put them right after the
 *  header instead of at the end (readers that stop at the image data, like AI Atelier, still see them). */
export async function writePngText(blob, entries, { early = false } = {}) {
  const u8 = new Uint8Array(await blob.arrayBuffer());
  if (!isPng(u8)) return blob;
  const dv = new DataView(u8.buffer);
  const parts = [u8.subarray(0, 8)];
  let p = 8;
  const keys = new Set(Object.keys(entries));
  const dec = new TextDecoder('latin1');
  while (p + 8 <= u8.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]);
    const chunk = u8.subarray(p, p + 12 + len);
    const mine = () => Object.entries(entries).filter(([, v]) => v != null).map(([k, v]) => makeChunk('iTXt', concat(latin(k), [0, 0, 0, 0, 0], new TextEncoder().encode(String(v)))));
    if (type === 'IEND') {
      if (!early) parts.push(...mine());
      parts.push(chunk);
      break;
    }
    if (early && type === 'IHDR') { parts.push(chunk, ...mine()); p += 12 + len; continue; }
    if (type === 'tEXt' || type === 'iTXt') {
      const data = u8.subarray(p + 8, p + 8 + len);
      const key = dec.decode(data.subarray(0, data.indexOf(0)));
      if (!keys.has(key)) parts.push(chunk);
    } else parts.push(chunk);
    p += 12 + len;
  }
  return new Blob(parts, { type: 'image/png' });
}

function latin(s) { return Uint8Array.from(String(s), (c) => c.charCodeAt(0) & 255); }
function concat(...arrs) {
  const n = arrs.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
}
function makeChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(latin(type), 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Parses NovelAI metadata from a PNG into a settings object (or null). */
export async function readNaiMeta(blob) {
  const t = await readPngText(blob);
  if (!t.Comment) return t.Description ? { prompt: t.Description, raw: t } : null;
  try {
    const c = JSON.parse(t.Comment);
    return { ...c, _source: t.Source, _software: t.Software, raw: t };
  } catch { return null; }
}
