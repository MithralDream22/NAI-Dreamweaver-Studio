// GIMP XCF reader / writer.
// Writes XCF version 0 (readable by every GIMP since 1.x and by ImageMagick): 8-bit RGBA layers with names,
// offsets, opacity, visibility, blend mode and alpha lock, RLE-compressed tiles, channels, and parasites
// (named data blobs GIMP keeps when it re-saves the file). Dreamweaver stores its own layer data
// (text, bubbles, shapes, object transforms, the inpaint mask) in parasites so a project re-opens fully
// editable, while GIMP simply sees ordinary layers.
// Reads XCF versions 0–12+ (32/64-bit offsets; none / RLE / zlib tiles; 8-bit RGB(A) and grey(A)).
// Format reference: GIMP's devel-docs/xcf.txt.

const PROP = {
  END: 0, ACTIVE_LAYER: 2, OPACITY: 6, MODE: 7, VISIBLE: 8, LOCK_ALPHA: 10, APPLY_MASK: 11, OFFSETS: 15,
  COLOR: 16, COMPRESSION: 17, RESOLUTION: 19, PARASITES: 21, GROUP_ITEM: 29, ITEM_PATH: 30, FLOAT_OPACITY: 33,
};
const TILE = 64;

// blend modes: ours ⇄ GIMP's layer mode numbers (legacy 0–22 for writing; 2.10+ modes also read)
const MODE_OUT = { 'source-over': 0, multiply: 3, screen: 4, overlay: 5, difference: 6, darken: 9, lighten: 10, hue: 11, saturation: 12, color: 13, luminosity: 14, 'color-dodge': 16, 'color-burn': 17, 'hard-light': 18, 'soft-light': 19 };
const MODE_IN = {
  0: 'source-over', 3: 'multiply', 4: 'screen', 5: 'overlay', 6: 'difference', 9: 'darken', 10: 'lighten', 11: 'hue', 12: 'saturation', 13: 'color', 14: 'luminosity', 16: 'color-dodge', 17: 'color-burn', 18: 'hard-light', 19: 'soft-light',
  23: 'overlay', 24: 'hue', 25: 'saturation', 26: 'color', 27: 'luminosity', 28: 'source-over', 30: 'multiply', 31: 'screen', 32: 'difference', 35: 'darken', 36: 'lighten',
  37: 'hue', 38: 'saturation', 39: 'color', 40: 'luminosity', 42: 'color-dodge', 43: 'color-burn', 44: 'hard-light', 45: 'soft-light', 52: 'difference', 56: 'luminosity',
};

// ------------------------------------------------------------------ writing

class Writer {
  constructor() { this.buf = new Uint8Array(1 << 20); this.dv = new DataView(this.buf.buffer); this.pos = 0; }
  need(n) {
    if (this.pos + n <= this.buf.length) return;
    let len = this.buf.length * 2; while (len < this.pos + n) len *= 2;
    const nb = new Uint8Array(len); nb.set(this.buf.subarray(0, this.pos));
    this.buf = nb; this.dv = new DataView(nb.buffer);
  }
  u8(v) { this.need(1); this.buf[this.pos++] = v; }
  u32(v) { this.need(4); this.dv.setUint32(this.pos, v >>> 0); this.pos += 4; }
  i32(v) { this.need(4); this.dv.setInt32(this.pos, v | 0); this.pos += 4; }
  f32(v) { this.need(4); this.dv.setFloat32(this.pos, v); this.pos += 4; }
  bytes(a) { this.need(a.length); this.buf.set(a, this.pos); this.pos += a.length; }
  str(s) { if (s == null || s === '') { this.u32(0); return; } const b = new TextEncoder().encode(s); this.u32(b.length + 1); this.bytes(b); this.u8(0); }
  slot() { const p = this.pos; this.u32(0); return p; }              // a 32-bit pointer to fill in later
  patch(slot, v = this.pos) { this.dv.setUint32(slot, v >>> 0); }
  prop(type, fill) { this.u32(type); const len = this.slot(); const start = this.pos; fill?.(); this.patch(len, this.pos - start); }
  done() { return this.buf.slice(0, this.pos); }
}

/** RLE as XCF stores it: per channel, short/long runs of equal or literal bytes. */
function rleChannel(w, data) {
  const n = data.length;
  let i = 0;
  while (i < n) {
    let j = i + 1;
    while (j < n && data[j] === data[i] && j - i < 32768) j++;
    const run = j - i;
    if (run >= 3) {
      if (run <= 127) { w.u8(run - 1); w.u8(data[i]); }
      else { w.u8(127); w.u8(run >> 8); w.u8(run & 255); w.u8(data[i]); }
      i = j;
      continue;
    }
    let k = i;
    while (k < n && k - i < 32768) {
      if (k + 2 < n && data[k] === data[k + 1] && data[k] === data[k + 2]) break;
      k++;
    }
    const lit = k - i;
    if (lit <= 127) w.u8(256 - lit);
    else { w.u8(128); w.u8(lit >> 8); w.u8(lit & 255); }
    w.bytes(data.subarray(i, k));
    i = k;
  }
}

/** Hierarchy → one level → 64×64 tiles, RLE. px = interleaved pixels (bpp per pixel), w×h. */
function writeHierarchy(w, px, width, height, bpp) {
  w.u32(width); w.u32(height); w.u32(bpp);
  const levelSlot = w.slot(); w.u32(0);
  w.patch(levelSlot);
  w.u32(width); w.u32(height);
  const tx = Math.ceil(width / TILE), ty = Math.ceil(height / TILE);
  const slots = [];
  for (let i = 0; i < tx * ty; i++) slots.push(w.slot());
  w.u32(0);
  const plane = new Uint8Array(TILE * TILE);
  let t = 0;
  for (let y0 = 0; y0 < height; y0 += TILE) for (let x0 = 0; x0 < width; x0 += TILE) {
    w.patch(slots[t++]);
    const tw = Math.min(TILE, width - x0), th = Math.min(TILE, height - y0), cnt = tw * th;
    for (let c = 0; c < bpp; c++) {
      let k = 0;
      for (let y = 0; y < th; y++) { let o = ((y0 + y) * width + x0) * bpp + c; for (let x = 0; x < tw; x++, o += bpp) plane[k++] = px[o]; }
      rleChannel(w, plane.subarray(0, cnt));
    }
  }
}
function writeParasites(w, list) {
  w.prop(PROP.PARASITES, () => {
    for (const p of list) {
      const data = typeof p.data === 'string' ? new TextEncoder().encode(p.data) : p.data;
      w.str(p.name); w.u32(p.flags ?? 1); w.u32(data.length); w.bytes(data);
    }
  });
}

/**
 * doc = { width, height, layers: [{name, x, y, width, height, rgba: Uint8ClampedArray, opacity 0..1, visible,
 *         blend, lockAlpha, active, parasites: [{name, data}]}] (top first),
 *         channels: [{name, gray: Uint8Array w*h, opacity, visible, color: [r,g,b]}], parasites: [...] }
 */
export function writeXcf(doc) {
  const w = new Writer();
  w.bytes(new TextEncoder().encode('gimp xcf file')); w.u8(0);
  w.u32(doc.width); w.u32(doc.height); w.u32(0);       // RGB image
  w.prop(PROP.COMPRESSION, () => w.u8(1));               // RLE
  w.prop(PROP.RESOLUTION, () => { w.f32(72); w.f32(72); });
  if (doc.parasites?.length) writeParasites(w, doc.parasites);
  w.prop(PROP.END);
  const lslots = doc.layers.map(() => w.slot()); w.u32(0);
  const cslots = (doc.channels || []).map(() => w.slot()); w.u32(0);
  doc.layers.forEach((L, i) => {
    w.patch(lslots[i]);
    w.u32(L.width); w.u32(L.height); w.u32(1); w.str(L.name || `Layer ${i + 1}`);
    if (L.active) w.prop(PROP.ACTIVE_LAYER);
    w.prop(PROP.OPACITY, () => w.u32(Math.round((L.opacity ?? 1) * 255)));
    w.prop(PROP.VISIBLE, () => w.u32(L.visible === false ? 0 : 1));
    w.prop(PROP.LOCK_ALPHA, () => w.u32(L.lockAlpha ? 1 : 0));
    w.prop(PROP.OFFSETS, () => { w.i32(L.x || 0); w.i32(L.y || 0); });
    w.prop(PROP.MODE, () => w.u32(MODE_OUT[L.blend] ?? 0));
    if (L.parasites?.length) writeParasites(w, L.parasites);
    w.prop(PROP.END);
    const hslot = w.slot(); w.u32(0);                      // hierarchy, no layer mask
    w.patch(hslot);
    writeHierarchy(w, L.rgba, L.width, L.height, 4);
  });
  (doc.channels || []).forEach((C, i) => {
    w.patch(cslots[i]);
    w.u32(doc.width); w.u32(doc.height); w.str(C.name);
    w.prop(PROP.OPACITY, () => w.u32(Math.round((C.opacity ?? 0.5) * 255)));
    w.prop(PROP.VISIBLE, () => w.u32(C.visible ? 1 : 0));
    w.prop(PROP.COLOR, () => { const c = C.color || [255, 0, 0]; w.u8(c[0]); w.u8(c[1]); w.u8(c[2]); });
    if (C.parasites?.length) writeParasites(w, C.parasites);
    w.prop(PROP.END);
    const hslot = w.slot();
    w.patch(hslot);
    writeHierarchy(w, C.gray, doc.width, doc.height, 1);
  });
  return w.done();
}

// ------------------------------------------------------------------ reading

class Reader {
  constructor(bytes) { this.b = bytes; this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); this.pos = 0; this.ptr64 = false; }
  u8() { return this.b[this.pos++]; }
  u32() { const v = this.dv.getUint32(this.pos); this.pos += 4; return v; }
  i32() { const v = this.dv.getInt32(this.pos); this.pos += 4; return v; }
  f32() { const v = this.dv.getFloat32(this.pos); this.pos += 4; return v; }
  ptr() { if (!this.ptr64) return this.u32(); const hi = this.u32(), lo = this.u32(); return hi * 4294967296 + lo; }
  str() { const n = this.u32(); if (!n) return ''; const s = new TextDecoder().decode(this.b.subarray(this.pos, this.pos + n - 1)); this.pos += n; return s; }
  bytes(n) { const a = this.b.subarray(this.pos, this.pos + n); this.pos += n; return a; }
}
function readProps(r, onProp) {
  for (let guard = 0; guard < 10000; guard++) {
    const type = r.u32(), len = r.u32();
    if (type === PROP.END) return;
    const end = r.pos + len;
    onProp(type, len);
    r.pos = end;
  }
}
function readParasites(r, len) {
  const end = r.pos + len, out = {};
  while (r.pos < end) { const name = r.str(); r.u32(); const size = r.u32(); out[name] = r.bytes(size).slice(); }
  return out;
}
async function inflate(bytes) {
  const ds = new DecompressionStream('deflate');
  const buf = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer();
  return new Uint8Array(buf);
}
/** Reads a hierarchy into interleaved pixels (bpp per pixel). */
async function readHierarchy(r, at, compression) {
  r.pos = at;
  const width = r.u32(), height = r.u32(), bpp = r.u32();
  const level = r.ptr();
  r.pos = level;
  const lw = r.u32(), lh = r.u32();
  const tiles = [];
  for (let p = r.ptr(); p; p = r.ptr()) tiles.push(p);
  const out = new Uint8Array(width * height * bpp);
  const tx = Math.ceil(lw / TILE);
  for (let t = 0; t < tiles.length; t++) {
    const x0 = (t % tx) * TILE, y0 = Math.floor(t / tx) * TILE;
    const tw = Math.min(TILE, lw - x0), th = Math.min(TILE, lh - y0), cnt = tw * th;
    r.pos = tiles[t];
    let inter;   // interleaved tile pixels
    if (compression === 1) {
      inter = new Uint8Array(cnt * bpp);
      for (let c = 0; c < bpp; c++) {
        let k = 0;
        while (k < cnt) {
          let n = r.u8();
          if (n >= 128) {
            let len = 256 - n;
            if (n === 128) { len = r.u8() * 256 + r.u8(); }
            for (let i = 0; i < len && k < cnt; i++) inter[(k++) * bpp + c] = r.u8();
          } else {
            let len = n + 1;
            if (n === 127) len = r.u8() * 256 + r.u8();
            const v = r.u8();
            for (let i = 0; i < len && k < cnt; i++) inter[(k++) * bpp + c] = v;
          }
        }
      }
    } else if (compression === 0) inter = r.bytes(cnt * bpp);
    else if (compression === 2) {
      const end = t + 1 < tiles.length ? tiles[t + 1] : r.pos + cnt * bpp * 2 + 1024;
      inter = await inflate(r.b.subarray(tiles[t], Math.min(end, r.b.length)));
    } else throw new Error('Unsupported XCF compression ' + compression);
    for (let y = 0; y < th; y++) out.set(inter.subarray(y * tw * bpp, (y + 1) * tw * bpp), ((y0 + y) * width + x0) * bpp);
  }
  return { width, height, bpp, px: out };
}
const toRGBA = ({ px, bpp, width, height }) => {
  const o = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += bpp) {
    const g = px[j];
    if (bpp === 4) { o[i * 4] = px[j]; o[i * 4 + 1] = px[j + 1]; o[i * 4 + 2] = px[j + 2]; o[i * 4 + 3] = px[j + 3]; }
    else if (bpp === 3) { o[i * 4] = px[j]; o[i * 4 + 1] = px[j + 1]; o[i * 4 + 2] = px[j + 2]; o[i * 4 + 3] = 255; }
    else if (bpp === 2) { o[i * 4] = o[i * 4 + 1] = o[i * 4 + 2] = g; o[i * 4 + 3] = px[j + 1]; }
    else { o[i * 4] = o[i * 4 + 1] = o[i * 4 + 2] = g; o[i * 4 + 3] = 255; }
  }
  return o;
};

/** Parse an XCF file. Returns {width, height, layers (top first), channels, parasites}. */
export async function readXcf(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const r = new Reader(bytes);
  const magic = new TextDecoder().decode(bytes.subarray(0, 9));
  if (magic !== 'gimp xcf ') throw new Error('Not a GIMP XCF file.');
  const tag = new TextDecoder().decode(bytes.subarray(9, 13));
  const version = tag === 'file' ? 0 : parseInt(tag.slice(1), 10);
  r.pos = 14;
  r.ptr64 = version >= 11;
  const width = r.u32(), height = r.u32(), baseType = r.u32();
  if (baseType === 2) throw new Error('Indexed-colour XCF files are not supported — convert the image to RGB in GIMP first.');
  if (version >= 4) {
    const prec = r.u32();
    const ok8 = version < 7 ? prec === 0 || prec === 1 : prec === 100 || prec === 150;
    if (!ok8) throw new Error('Only 8-bit XCF files can be opened — in GIMP use Image › Precision › 8 bit integer.');
  }
  let compression = 0, parasites = {};
  readProps(r, (type, len) => {
    if (type === PROP.COMPRESSION) compression = r.u8();
    else if (type === PROP.PARASITES) parasites = readParasites(r, len);
  });
  const lptr = []; for (let p = r.ptr(); p; p = r.ptr()) lptr.push(p);
  const cptr = []; for (let p = r.ptr(); p; p = r.ptr()) cptr.push(p);
  const layers = [];
  for (const at of lptr) {
    r.pos = at;
    const lw = r.u32(), lh = r.u32(), type = r.u32(), name = r.str();
    const L = { name, width: lw, height: lh, x: 0, y: 0, opacity: 1, visible: true, blend: 'source-over', lockAlpha: false, active: false, group: false, nested: false, parasites: {}, applyMask: true };
    readProps(r, (t, len) => {
      if (t === PROP.OPACITY) L.opacity = r.u32() / 255;
      else if (t === PROP.FLOAT_OPACITY) L.opacity = r.f32();
      else if (t === PROP.VISIBLE) L.visible = r.u32() !== 0;
      else if (t === PROP.MODE) L.blend = MODE_IN[r.u32()] || 'source-over';
      else if (t === PROP.LOCK_ALPHA) L.lockAlpha = r.u32() !== 0;
      else if (t === PROP.OFFSETS) { L.x = r.i32(); L.y = r.i32(); }
      else if (t === PROP.ACTIVE_LAYER) L.active = true;
      else if (t === PROP.GROUP_ITEM) L.group = true;
      else if (t === PROP.ITEM_PATH) L.nested = len > 4;      // inside a layer group
      else if (t === PROP.APPLY_MASK) L.applyMask = r.u32() !== 0;
      else if (t === PROP.PARASITES) L.parasites = readParasites(r, len);
    });
    const hptr = r.ptr(), mptr = r.ptr();
    // layer groups come in as one layer holding GIMP's rendered group; their members are skipped
    if (L.nested) continue;
    if (type > 3) throw new Error('Indexed-colour layers are not supported — convert the image to RGB in GIMP first.');
    const hier = await readHierarchy(r, hptr, compression);
    L.rgba = toRGBA(hier);
    if (mptr && L.applyMask) {
      // layer mask: multiply it into the alpha
      r.pos = mptr; r.u32(); r.u32(); r.str(); readProps(r, () => {});
      const mh = await readHierarchy(r, r.ptr(), compression);
      for (let i = 0; i < lw * lh; i++) L.rgba[i * 4 + 3] = Math.round((L.rgba[i * 4 + 3] * mh.px[i]) / 255);
    }
    layers.push(L);
  }
  const channels = [];
  for (const at of cptr) {
    r.pos = at;
    r.u32(); r.u32();
    const C = { name: r.str(), opacity: 0.5, visible: false, color: [255, 0, 0], parasites: {} };
    readProps(r, (t, len) => {
      if (t === PROP.OPACITY) C.opacity = r.u32() / 255;
      else if (t === PROP.VISIBLE) C.visible = r.u32() !== 0;
      else if (t === PROP.COLOR) C.color = [r.u8(), r.u8(), r.u8()];
      else if (t === PROP.PARASITES) C.parasites = readParasites(r, len);
    });
    const hier = await readHierarchy(r, r.ptr(), compression);
    C.gray = hier.px;
    channels.push(C);
  }
  return { version, width, height, layers, channels, parasites };
}
