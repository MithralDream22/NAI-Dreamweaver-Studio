// Canvas projects: save the layered canvas as a GIMP .xcf file and open it again with everything editable,
// plus flat image export (PNG / JPEG / WebP).
// GIMP sees ordinary pixel layers (names, opacity, blend modes, visibility, alpha lock) and the inpaint
// mask as a channel. Dreamweaver's own data (text / bubble / shape settings, object transforms and the
// original pixels of pasted images) rides along in XCF parasites, which GIMP keeps when it re-saves.

import * as atelier from '../atelier.js';
import { withSettings } from '../generate.js';
import { h, toast, makeCanvas, canvasToBlob, blobToCanvas, downloadBlob, modal, uid } from '../util.js';
import { slider, seg } from '../ui/widgets.js';
import { writeXcf, readXcf } from '../xcf.js';
import { drawObj, flatten, layerFull, splitFull } from './editor.js';
import { renderText } from './textTools.js';
import { renderShape } from './textshapes.js';

const DOC_PARASITE = 'dreamweaver-doc', LAYER_PARASITE = 'dreamweaver-layer';
const MASK_CHANNEL = 'Inpaint mask';

function alphaBox(data, w, hh) {
  let x0 = w, y0 = hh, x1 = -1, y1 = -1;
  for (let y = 0; y < hh; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) if (data[row + x * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
const canvasB64 = async (c) => { const b = await canvasToBlob(c); const u = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
const b64Canvas = (s) => blobToCanvas(new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))], { type: 'image/png' }));

/** Build the .xcf bytes for the current document. */
export async function projectBytes(E) {
  const doc = E.doc, W = doc.w, H = doc.h;
  const layers = [];
  for (const L of [...doc.layers].reverse()) {                 // XCF lists the top layer first
    // pixel layers include what is kept past the image edge (XCF layers may hang over the canvas)
    const fl = L.kind === 'raster' && L.outside ? layerFull(L) : null;
    const FW = fl ? fl.canvas.width : W, FH = fl ? fl.canvas.height : H, ox = fl ? fl.x : 0, oy = fl ? fl.y : 0;
    const full = makeCanvas(FW, FH), fx = full.getContext('2d', { willReadFrequently: true });
    if (fl) fx.drawImage(fl.canvas, 0, 0); else drawObj(fx, { ...L, visible: true, opacity: 1, blend: 'source-over' });
    const id = fx.getImageData(0, 0, FW, FH);
    const box0 = alphaBox(id.data, FW, FH) || { x: 0, y: 0, w: 1, h: 1 };
    const crop = fx.getImageData(box0.x, box0.y, box0.w, box0.h);
    const box = { x: box0.x + ox, y: box0.y + oy, w: box0.w, h: box0.h };
    const info = { id: L.id, kind: L.kind, name: L.name, group: L.group || null };
    if (L.kind === 'object') {
      Object.assign(info, { sub: L.sub, params: L.params || null, cx: L.cx, cy: L.cy, sx: L.sx, sy: L.sy, rot: L.rot, corners: L.corners || null, insetBorder: L.insetBorder || undefined, insetBorderWidth: L.insetBorderWidth || undefined });
      if (!L.params) info.src = await canvasB64(L.canvas);   // pasted images / stamps keep their original pixels
    }
    layers.push({
      name: L.name, x: box.x, y: box.y, width: box.w, height: box.h, rgba: crop.data,
      opacity: L.opacity ?? 1, visible: L.visible !== false, blend: L.blend, lockAlpha: !!L.lockAlpha, active: L.id === doc.activeId,
      parasites: [{ name: LAYER_PARASITE, data: JSON.stringify(info) }],
    });
  }
  const md = doc.mask.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  const gray = new Uint8Array(W * H); let any = false;
  for (let i = 0; i < gray.length; i++) { gray[i] = md[i * 4 + 3]; if (gray[i]) any = true; }
  const channels = any ? [{ name: MASK_CHANNEL, gray, opacity: 0.5, visible: false, color: [255, 60, 110] }] : [];
  const meta = { app: 'nai-dreamweaver-studio', v: 1, area: doc.area || null, sourceId: E.sourceId || null, groups: doc.groups || [] };
  return writeXcf({ width: W, height: H, layers, channels, parasites: [{ name: DOC_PARASITE, data: JSON.stringify(meta) }] });
}

/** Turn an .xcf file into the editor's document pieces. Works for Dreamweaver projects and plain GIMP files. */
export async function openProjectBytes(bytes, { newRasterLayer, makeObj }) {
  const x = await readXcf(bytes);
  const W = x.width, H = x.height;
  const dec = new TextDecoder();
  const parse = (u8) => { try { return u8 ? JSON.parse(dec.decode(u8)) : null; } catch { return null; } };
  const meta = parse(x.parasites[DOC_PARASITE]) || {};
  const layers = [];
  let activeId = null;
  for (const XL of [...x.layers].reverse()) {                  // back to bottom-first
    const info = parse(XL.parasites[LAYER_PARASITE]);
    const pix = makeCanvas(Math.max(1, XL.width), Math.max(1, XL.height));
    pix.getContext('2d').putImageData(new ImageData(XL.rgba, XL.width, XL.height), 0, 0);
    let L = null;
    if (info?.kind === 'object') {
      try {
        let cv = null;
        if (info.sub === 'text' && info.params) cv = renderText(info.params);
        else if (info.sub === 'shape' && info.params) cv = renderShape(info.params);
        else if (info.src) cv = await b64Canvas(info.src);
        if (cv) L = makeObj(cv, info.cx, info.cy, { id: info.id || uid(), sub: info.sub, params: info.params, sx: info.sx, sy: info.sy, rot: info.rot, corners: info.corners, insetBorder: !!info.insetBorder, insetBorderWidth: info.insetBorderWidth });
      } catch (e) { console.warn('object layer fell back to pixels', e); }
    }
    if (!L) {
      L = newRasterLayer(W, H, XL.name);
      if (info?.id && !layers.some((l) => l.id === info.id)) L.id = info.id;
      if (XL.x < 0 || XL.y < 0 || XL.x + XL.width > W || XL.y + XL.height > H) {
        // the layer hangs over the image edge: keep that part outside instead of cutting it off
        const sp = splitFull({ canvas: pix }, XL.x, XL.y, { w: W, h: H });
        L.canvas = sp.canvas; L.outside = sp.outside;
      } else L.canvas.getContext('2d').drawImage(pix, XL.x, XL.y);
    }
    Object.assign(L, { name: XL.name || L.name, opacity: XL.opacity, visible: XL.visible, blend: XL.blend || 'source-over' });
    if (L.kind === 'raster') L.lockAlpha = XL.lockAlpha;
    if (info?.group) L.group = info.group;
    if (XL.active) activeId = L.id;
    layers.push(L);
  }
  if (!layers.length) layers.push(newRasterLayer(W, H, 'Background'));
  const mask = makeCanvas(W, H);
  const ch = x.channels.find((c) => c.name === MASK_CHANNEL);
  if (ch) {
    const img = new ImageData(W, H);
    for (let i = 0; i < W * H; i++) { img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255; img.data[i * 4 + 3] = ch.gray[i]; }
    mask.getContext('2d').putImageData(img, 0, 0);
  }
  return { w: W, h: H, layers, groups: Array.isArray(meta.groups) ? meta.groups : [], activeId: activeId || layers[layers.length - 1].id, mask, area: meta.area || null, sourceId: meta.sourceId || null, fromGimp: !x.parasites[DOC_PARASITE] };
}

// ------------------------------------------------------------------ export

const EXPORT_KEY = 'ndws.export.v1';
export function openExportDialog(E, baseName) {
  const cfg = Object.assign({ format: 'png', quality: 0.92, scale: 1 }, JSON.parse(localStorage.getItem(EXPORT_KEY) || '{}'));
  const save = () => localStorage.setItem(EXPORT_KEY, JSON.stringify(cfg));
  const name = h('input.field', { value: baseName, spellcheck: false });
  const info = h('p.small.muted');
  const qual = slider('Quality', 0.5, 1, 0.01, cfg.quality, (v) => { cfg.quality = v; save(); });
  const sizeInfo = () => { info.textContent = `${Math.round(E.doc.w * cfg.scale)} × ${Math.round(E.doc.h * cfg.scale)} px · all visible layers flattened${cfg.format === 'jpeg' ? ' onto white' : ''}`; qual.classList.toggle('hidden', cfg.format === 'png'); };
  const ext = () => ({ png: 'png', jpeg: 'jpg', webp: 'webp' }[cfg.format]);
  async function run(ask) {
    let c = flatten();
    if (cfg.scale !== 1) {
      const s = makeCanvas(Math.round(c.width * cfg.scale), Math.round(c.height * cfg.scale));
      const sx = s.getContext('2d'); sx.imageSmoothingQuality = 'high'; sx.drawImage(c, 0, 0, s.width, s.height); c = s;
    }
    if (cfg.format === 'jpeg') { const f = makeCanvas(c.width, c.height), fx = f.getContext('2d'); fx.fillStyle = '#fff'; fx.fillRect(0, 0, f.width, f.height); fx.drawImage(c, 0, 0); c = f; }
    let blob = await new Promise((res) => c.toBlob(res, 'image/' + cfg.format, cfg.quality));
    if (E.meta) blob = await withSettings(blob, { ...E.meta, kind: 'edit' });   // keeps the settings for Re-use after an import
    const n = (name.value.trim() || baseName).replace(/\.(png|jpe?g|webp|xcf)$/i, '') + '.' + ext();
    atelier.saveTags(tags);
    const r = await downloadBlob(await atelier.tagBlob(blob, tags), n, { ask });
    if (r) { atelier.afterSave(r, tags); close(); }
  }
  const tags = atelier.lastTags();
  const tagSum = h('span.at-sum');
  const syncSum = () => { tagSum.textContent = atelier.tagSummary(tags); };
  const picker = atelier.tagPicker(tags, syncSum);
  syncSum();
  const tagNote = h('p.small.muted');
  const tagInfo = () => { tagNote.textContent = cfg.format === 'png' ? '' : 'JPEG and WebP can’t carry the tags inside the file: they only reach AI Atelier while it is running (desktop app).'; };
  const body = h('div.col',
    h('div.row', h('span.small.muted', 'Name'), name),
    h('div.row', h('span.small.muted', 'Format'), seg([['png', 'PNG'], ['jpeg', 'JPEG'], ['webp', 'WebP']], cfg.format, (v) => { cfg.format = v; save(); sizeInfo(); tagInfo(); })),
    qual,
    h('div.row', h('span.small.muted', 'Size'), seg([[0.5, '50%'], [1, '100%'], [2, '200%']], cfg.scale, (v) => { cfg.scale = +v; save(); sizeInfo(); })),
    info,
    h('details.at-export', { open: atelier.hasTags(tags) }, h('summary', '🗂️ AI Atelier: ', tagSum),
      h('div.row.at-top', h('span.grow'), atelier.linkMark(() => picker.refresh()), atelier.favButton(tags, syncSum)), picker.el, tagNote),
    h('div.row', h('span.grow'),
      h('button.btn', { on: { click: () => run(true) } }, 'Export as…'),
      h('button.btn.primary', { on: { click: () => run(false) } }, '⬇️ Export')));
  sizeInfo(); tagInfo();
  const { close } = modal('Export image', body);
}
