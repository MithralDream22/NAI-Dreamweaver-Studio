// Selections (rectangle, polygon, outline-aware magic wand, refine brush), cut / copy / paste,
// floating objects and selection ⇄ inpaint mask. Port of NovelAI Creative Studio Core.

import { h, clamp, makeCanvas, toast, lsGet, lsSet, debounce, blobToCanvas } from '../util.js';
import { slider, switchEl, seg } from '../ui/widgets.js';
import { captureRect, clampRect, makeObj, drawObj, bakeObj, objBounds } from './editor.js';
import { createTransformer, transformButtons } from './transform.js';
import { saveStampFromCanvas } from './stamps.js';
import { brushState } from './brush.js';

let E = null;
const cfg = Object.assign({ shape: 'rect', tolerance: 18, gap: 2, grow: 1, feather: 0, fillInside: true, brush: 24 }, lsGet('ndws.select.v1', {}));
const saveCfg = debounce(() => lsSet('ndws.select.v1', cfg), 200);

// selection state
let W = 0, H = 0;
let alpha = null;          // Uint8Array selection (0..255) or null
let ops = [];              // wand/raster op log for live re-tuning
let src = null;            // { data, w, h } image pixels for the wand
let barrier = null;        // outline barrier from the last wand op
let overlay = null, overlayBounds = null, selCanvasCache = null;
let drawing = null;        // in-progress rect/poly/brush/wand-drag
let poly = null;           // [{x,y}] polygon points in progress
let hover = null;
let transformer = null;

export function hasSelection() { return !!alpha && !!overlayBounds; }

function ensureSrc() {
  if (src && src.w === E.doc.w && src.h === E.doc.h) return src;
  const d = E.doc.image.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, E.doc.w, E.doc.h).data;
  src = { data: d, w: E.doc.w, h: E.doc.h };
  return src;
}

// ------------------------------------------------------------------ mask algorithms (from Core)

function floodFrom(w, hh, seeds, passable) {
  const out = new Uint8Array(w * hh), st = seeds.slice();
  while (st.length) {
    const y = st.pop(), x = st.pop(), row = y * w;
    if (out[row + x] || !passable(row + x)) continue;
    let lx = x, rx = x;
    while (lx > 0 && !out[row + lx - 1] && passable(row + lx - 1)) lx--;
    while (rx < w - 1 && !out[row + rx + 1] && passable(row + rx + 1)) rx++;
    for (let cx = lx; cx <= rx; cx++) out[row + cx] = 1;
    for (let k = 0; k < 2; k++) {
      const ny = k ? y + 1 : y - 1;
      if (ny < 0 || ny >= hh) continue;
      const nr = ny * w;
      let span = false;
      for (let cx = lx; cx <= rx; cx++) {
        const ok = !out[nr + cx] && passable(nr + cx);
        if (ok && !span) { st.push(cx, ny); span = true; } else if (!ok) span = false;
      }
    }
  }
  return out;
}
function dilate(m, w, hh, r) {
  if (r <= 0) return m;
  const tmp = new Uint8Array(w * hh), out = new Uint8Array(w * hh);
  for (let y = 0; y < hh; y++) {
    const row = y * w; let c = 0;
    for (let x = 0; x < Math.min(r, w); x++) c += m[row + x];
    for (let x = 0; x < w; x++) { if (x + r < w) c += m[row + x + r]; if (x - r - 1 >= 0) c -= m[row + x - r - 1]; tmp[row + x] = c > 0 ? 1 : 0; }
  }
  for (let x = 0; x < w; x++) {
    let c = 0;
    for (let y = 0; y < Math.min(r, hh); y++) c += tmp[y * w + x];
    for (let y = 0; y < hh; y++) { if (y + r < hh) c += tmp[(y + r) * w + x]; if (y - r - 1 >= 0) c -= tmp[(y - r - 1) * w + x]; out[y * w + x] = c > 0 ? 1 : 0; }
  }
  return out;
}
const inv01 = (m) => { const o = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) o[i] = m[i] ? 0 : 1; return o; };
const erode = (m, w, hh, r) => (r <= 0 ? m : inv01(dilate(inv01(m), w, hh, r)));
function enclosedFill(bar, w, hh) {
  const seeds = [];
  for (let x = 0; x < w; x++) { seeds.push(x, 0); if (hh > 1) seeds.push(x, hh - 1); }
  for (let y = 1; y < hh - 1; y++) { seeds.push(0, y); if (w > 1) seeds.push(w - 1, y); }
  const outside = floodFrom(w, hh, seeds, (p) => !bar[p]);
  const out = new Uint8Array(w * hh);
  for (let p = 0; p < out.length; p++) out[p] = bar[p] || !outside[p] ? 1 : 0;
  return out;
}
function lum(s, p) { const i = p * 4, a = s.data[i + 3] / 255; return (0.299 * s.data[i] + 0.587 * s.data[i + 1] + 0.114 * s.data[i + 2]) * a + 255 * (1 - a); }
function snapToLine(s, x, y) {
  const r = clamp(Math.round(7 / E.view.zoom), 2, 12);
  let best = null, bestL = lum(s, y * s.w + x) - 50;
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const xx = x + dx, yy = y + dy;
    if (xx < 0 || yy < 0 || xx >= s.w || yy >= s.h || dx * dx + dy * dy > r * r) continue;
    const l = lum(s, yy * s.w + xx);
    if (l < bestL) { bestL = l; best = { x: xx, y: yy }; }
  }
  return best || { x, y };
}
function colorMatch(s, sx, sy, tolPct) {
  const t = Math.round(tolPct * 2.55), d = s.data, i0 = (sy * s.w + sx) * 4;
  const r0 = d[i0], g0 = d[i0 + 1], b0 = d[i0 + 2], a0 = d[i0 + 3];
  return (p) => { const i = p * 4; return Math.abs(d[i] - r0) <= t && Math.abs(d[i + 1] - g0) <= t && Math.abs(d[i + 2] - b0) <= t && Math.abs(d[i + 3] - a0) <= t; };
}
function wandResult(op) {
  const s = ensureSrc(), { w, h: hh } = s;
  const match = colorMatch(s, op.x, op.y, op.tol);
  const region = floodFrom(w, hh, [op.x, op.y], match);
  const close = (m) => (op.gap > 0 ? erode(dilate(m, w, hh, op.gap), w, hh, op.gap) : m);
  let res = op.fill ? enclosedFill(close(region), w, hh) : region;
  if (op.grow > 0) res = dilate(res, w, hh, op.grow); else if (op.grow < 0) res = erode(res, w, hh, -op.grow);
  const lines = new Uint8Array(w * hh);
  for (let p = 0; p < lines.length; p++) if (match(p)) lines[p] = 1;
  return { res, bar: close(lines) };
}
function combine(m, vals, mode, isAlpha, x0 = 0, y0 = 0, rw = W, rh = H) {
  for (let y = 0; y < rh; y++) {
    const my = y + y0; if (my < 0 || my >= H) continue;
    for (let x = 0; x < rw; x++) {
      const mx = x + x0; if (mx < 0 || mx >= W) continue;
      const rv = vals[y * rw + x], v = isAlpha ? rv : rv ? 255 : 0, p = my * W + mx;
      if (mode === 'replace') m[p] = v;
      else if (mode === 'add') { if (v > m[p]) m[p] = v; }
      else if (v) m[p] = (m[p] * (255 - v) / 255) | 0;
    }
  }
}
function applyOp(m, op) {
  if (op.type === 'wand') { const { res, bar } = wandResult(op); barrier = bar; combine(m, res, op.mode, false); }
  else if (op.type === 'region') {
    if (!barrier) return;
    const b = barrier;
    let comp = floodFrom(W, H, [op.x, op.y], (p) => !b[p]);
    if (op.grow > 0) comp = dilate(comp, W, H, op.grow);
    combine(m, comp, op.mode, false);
  } else if (op.type === 'raster') combine(m, op.alpha, op.mode, true, op.x || 0, op.y || 0, op.w || W, op.h || H);
  else if (op.type === 'invert') for (let i = 0; i < m.length; i++) m[i] = 255 - m[i];
}
function replay() {
  W = E.doc.w; H = E.doc.h;
  const m = new Uint8Array(W * H);
  barrier = null;
  let start = 0;
  for (let i = ops.length - 1; i >= 0; i--) if (ops[i].mode === 'replace') { start = i; break; }
  for (let i = start; i < ops.length; i++) applyOp(m, ops[i]);
  alpha = m;
  finish();
}
function addOp(op) {
  W = E.doc.w; H = E.doc.h;
  if (!alpha || alpha.length !== W * H) alpha = new Uint8Array(W * H);
  if (op.mode === 'replace') { alpha.fill(0); }
  ops.push(op);
  applyOp(alpha, op);
  finish();
}
/** Build overlay (tint + checkered edge) and bounds after alpha changes. */
function finish() {
  selCanvasCache = null;
  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let y = 0; y < H; y++) {
    const row = y * W; let has = false;
    for (let x = 0; x < W; x++) if (alpha[row + x]) { has = true; if (x < minX) minX = x; if (x > maxX) maxX = x; }
    if (has) { if (y < minY) minY = y; maxY = y; }
  }
  if (maxX < 0) { overlay = null; overlayBounds = null; E.requestDraw(); updateHud(); return; }
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  overlayBounds = { x: minX, y: minY, w: bw, h: bh };
  const ov = new ImageData(bw, bh), o = ov.data;
  for (let y = 0; y < bh; y++) {
    const my = y + minY;
    for (let x = 0; x < bw; x++) {
      const mx = x + minX, a = alpha[my * W + mx], i = (y * bw + x) * 4;
      if (!a) continue;
      const inside = a >= 128;
      const edge = inside && (mx === 0 || my === 0 || mx === W - 1 || my === H - 1 || alpha[my * W + mx - 1] < 128 || alpha[my * W + mx + 1] < 128 || alpha[(my - 1) * W + mx] < 128 || alpha[(my + 1) * W + mx] < 128);
      if (edge) { const on = ((mx + my) >> 2) & 1; o[i] = o[i + 1] = o[i + 2] = on ? 0 : 255; o[i + 3] = 255; }
      else { o[i] = 0; o[i + 1] = 229; o[i + 2] = 255; o[i + 3] = inside ? 55 : Math.round(a * 0.4); }
    }
  }
  overlay = makeCanvas(bw, bh);
  overlay.getContext('2d').putImageData(ov, 0, 0);
  E.requestDraw();
  updateHud();
}

/** Selection as an alpha canvas (feathered). */
export function selectionCanvas() {
  if (!alpha) return null;
  if (selCanvasCache) return selCanvasCache;
  const c = makeCanvas(W, H), x = c.getContext('2d');
  const img = x.createImageData(W, H);
  for (let i = 0; i < alpha.length; i++) { const j = i * 4; img.data[j] = img.data[j + 1] = img.data[j + 2] = 255; img.data[j + 3] = alpha[i]; }
  x.putImageData(img, 0, 0);
  if (cfg.feather > 0) {
    const s = makeCanvas(W, H), sx = s.getContext('2d');
    sx.filter = `blur(${cfg.feather}px)`; sx.drawImage(c, 0, 0);
    selCanvasCache = s;
  } else selCanvasCache = c;
  return selCanvasCache;
}

export function clearSelection() { alpha = null; ops = []; overlay = null; overlayBounds = null; barrier = null; selCanvasCache = null; poly = null; drawing = null; E.requestDraw(); updateHud(); }

function rasterFromPath(build) {
  const c = makeCanvas(E.doc.w, E.doc.h), x = c.getContext('2d');
  x.fillStyle = '#fff'; x.beginPath(); build(x); x.fill();
  const d = x.getImageData(0, 0, c.width, c.height).data;
  const a = new Uint8Array(c.width * c.height);
  for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
  return a;
}
const modeFrom = (ev) => (ev?.shiftKey ? 'add' : ev?.altKey ? 'sub' : 'replace');

// ------------------------------------------------------------------ cut / copy / floating

function extract(cut) {
  const sc = selectionCanvas();
  if (!sc || !overlayBounds) return null;
  const f = cfg.feather * 2;
  const r = clampRect(overlayBounds.x - f, overlayBounds.y - f, overlayBounds.w + f * 2, overlayBounds.h + f * 2);
  const crop = makeCanvas(r.w, r.h), cx = crop.getContext('2d');
  cx.drawImage(E.doc.image, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  cx.globalCompositeOperation = 'destination-in';
  cx.drawImage(sc, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  let cutEntry = null;
  if (cut) {
    const commit = E.beginEdit('image', r);
    const ix = E.ctx('image');
    ix.save(); ix.globalCompositeOperation = 'destination-out'; ix.drawImage(sc, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h); ix.restore();
    commit('Cut');
    cutEntry = E.undoStack[E.undoStack.length - 1];
    src = null;
  }
  return { crop, r, cutEntry };
}

function floatFrom(cut, toLayer = false) {
  const ex = extract(cut);
  if (!ex) { toast('Select something first.'); return; }
  clearSelection();
  const obj = makeObj(ex.crop, ex.r.x + ex.r.w / 2, ex.r.y + ex.r.h / 2, { name: cut ? 'Cut' : 'Copy' });
  if (toLayer) { E.emit('toLayer', obj); return; }
  E.startFloating(obj, {
    kind: cut ? 'cut' : 'copy', tool: 'select',
    onDiscard: () => { if (ex.cutEntry && E.undoStack[E.undoStack.length - 1] === ex.cutEntry) { E.undo(); E.redoStack.pop(); } },
  });
}

export function placeCanvas(canvas, name = 'Pasted') {
  const vr = document.querySelector('.ed-view').getBoundingClientRect();
  const c = E.toDoc({ clientX: vr.left + vr.width / 2, clientY: vr.top + vr.height / 2 });
  const obj = makeObj(canvas, clamp(c.x, 0, E.doc.w), clamp(c.y, 0, E.doc.h), { name });
  const k = Math.min(1, (E.doc.w * 0.9) / canvas.width, (E.doc.h * 0.9) / canvas.height);
  obj.sx = obj.sy = k;
  E.startFloating(obj, { kind: 'paste', tool: 'select' });
}

export async function pasteFromClipboard() {
  try {
    const items = await navigator.clipboard.read();
    for (const it of items) {
      const type = it.types.find((t) => t.startsWith('image/'));
      if (type) { placeCanvas(await blobToCanvas(await it.getType(type)), 'Pasted'); return; }
    }
    toast('The clipboard has no image.');
  } catch { toast('Clipboard access was blocked. Drop the image onto the canvas instead.'); }
}

async function copyToClipboard() {
  const ex = extract(false);
  if (!ex) return;
  try {
    const blob = await new Promise((r) => ex.crop.toBlob(r, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toast('Copied to clipboard.', { kind: 'ok' });
  } catch { toast('Clipboard access was blocked.'); }
}

function fillSelection(target, erase) {
  const sc = selectionCanvas();
  if (!sc) return;
  const r = clampRect(overlayBounds.x - cfg.feather * 2, overlayBounds.y - cfg.feather * 2, overlayBounds.w + cfg.feather * 4, overlayBounds.h + cfg.feather * 4);
  const commit = E.beginEdit(target, r);
  const ctx = E.ctx(target);
  ctx.save();
  if (erase) { ctx.globalCompositeOperation = 'destination-out'; ctx.drawImage(sc, 0, 0); }
  else {
    const t = makeCanvas(E.doc.w, E.doc.h), tx = t.getContext('2d');
    tx.drawImage(sc, 0, 0); tx.globalCompositeOperation = 'source-in';
    tx.fillStyle = target === 'mask' ? '#fff' : brushState.fg; tx.fillRect(0, 0, t.width, t.height);
    ctx.drawImage(t, 0, 0);
  }
  ctx.restore();
  commit(target === 'mask' ? (erase ? 'Selection removed from mask' : 'Selection to mask') : erase ? 'Delete selection' : 'Fill selection');
  if (target === 'image') src = null;
  E.emit('changed');
}

function maskToSelection() {
  const d = E.doc.mask.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, E.doc.w, E.doc.h).data;
  const a = new Uint8Array(E.doc.w * E.doc.h);
  for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
  ops = [];
  addOp({ type: 'raster', alpha: a, mode: 'replace' });
}

function invertSel() { if (!alpha) { W = E.doc.w; H = E.doc.h; alpha = new Uint8Array(W * H); ops = []; } addOp({ type: 'invert', mode: 'invert' }); }

// ------------------------------------------------------------------ HUD

function updateHud() {
  if (!E || E.tool?.id !== 'select') return;
  if (E.floating) {
    const o = E.floating.obj;
    const b = objBounds(o);
    E.setHud([
      ...transformButtons(E, o),
      h('button.btn', { title: 'Bake a copy and keep the object floating', on: { click: () => bakeObj(o, 'Stamp copy') } }, '📌 Stamp copy'),
      h('button.btn', { title: 'Keep it editable on the object layer', on: { click: () => { const f = E.floating; E.floating = null; E.emit('toLayer', f.obj); E.emit('floating'); } } }, '▤ To layer'),
      h('button.btn', { title: 'Save to the Stamp Library', on: { click: () => saveStampFromCanvas(renderObj(o), o.name) } }, '💾 Stamp'),
      h('button.btn.primary', { title: 'Commit (Enter)', on: { click: () => E.commitFloating() } }, '✓'),
      h('button.btn', { title: 'Discard (Esc)', on: { click: () => E.discardFloating() } }, '✕'),
    ], { x: b.x + b.w / 2, y: b.y + b.h });
    return;
  }
  if (hasSelection()) {
    const b = overlayBounds;
    E.setHud([
      h('button.btn', { title: 'Cut into a floating object (Enter)', on: { click: () => floatFrom(true) } }, '✂️ Cut'),
      h('button.btn', { title: 'Copy into a floating object', on: { click: () => floatFrom(false) } }, '📋 Copy'),
      h('button.btn', { title: 'Cut onto the object layer', on: { click: () => floatFrom(true, true) } }, 'Cut→Layer'),
      h('button.btn', { title: 'Copy onto the object layer', on: { click: () => floatFrom(false, true) } }, 'Copy→Layer'),
      h('button.btn', { title: 'Add the selection to the inpaint mask', on: { click: () => fillSelection('mask', false) } }, '🎭 → Mask'),
      h('button.btn', { title: 'Remove the selection from the inpaint mask', on: { click: () => fillSelection('mask', true) } }, '🎭 −'),
      h('button.btn', { title: 'Save to the Stamp Library', on: { click: () => { const ex = extract(false); if (ex) saveStampFromCanvas(ex.crop); } } }, '💾 Stamp'),
      h('button.btn', { title: 'Invert (Ctrl+Shift+I)', on: { click: invertSel } }, '⇆'),
      h('button.btn', { title: 'Deselect (Ctrl+D)', on: { click: clearSelection } }, '✕'),
    ], { x: b.x + b.w / 2, y: b.y + b.h });
    return;
  }
  E.setHud(null);
}
function renderObj(o) {
  const b = objBounds(o), c = makeCanvas(b.w, b.h), x = c.getContext('2d');
  x.translate(-b.x, -b.y); drawObj(x, { ...o, opacity: 1 });
  return c;
}

// ------------------------------------------------------------------ tool

export const selectTool = {
  id: 'select', icon: '⬚', label: 'Select & Move', key: 'V/M/W', cursor: 'crosshair', keepsFloating: true, allowMouse: true,
  help: 'Rect: drag. Polygon: click points, close on the first point / double-click / Enter, Backspace removes a point. Wand: click an outline, drag sideways to tune tolerance, Shift adds, Alt subtracts. Ctrl+C / Ctrl+X / Ctrl+V, Ctrl+D deselect, Ctrl+Shift+I invert.',
  init(e) {
    E = e;
    transformer = createTransformer(E, () => E.floating?.obj, () => updateHud());
    E.on('floating', updateHud);
    E.on('changed', () => { src = null; });
    E.on('doc', () => { clearSelection(); src = null; });
    E.on('placeCanvas', (c, n) => placeCanvas(c, n));
    E.on('selectShape', (s) => { cfg.shape = s; saveCfg(); E.refreshPanel(); });
    E.hasSelection = hasSelection;
    E.selectionCanvas = selectionCanvas;
  },
  activate() { updateHud(); },
  deactivate() { poly = null; drawing = null; },
  onDown(p, ev) {
    if (E.floating) {
      if (transformer.down(p)) return;
      E.commitFloating();
      return;
    }
    const mode = modeFrom(ev);
    const ip = { x: clamp(Math.floor(p.x), 0, E.doc.w - 1), y: clamp(Math.floor(p.y), 0, E.doc.h - 1) };
    if (cfg.shape === 'rect') drawing = { type: 'rect', a: p, b: p, mode };
    else if (cfg.shape === 'poly') {
      if (!poly) poly = { pts: [p], mode };
      else if (poly.pts.length > 2 && Math.hypot(p.x - poly.pts[0].x, p.y - poly.pts[0].y) < 10 / E.view.zoom) closePoly();
      else poly.pts.push(p);
    } else if (cfg.shape === 'wand') {
      const s = ensureSrc();
      if (mode !== 'replace' && barrier && cfg.fillInside) addOp({ type: 'region', x: ip.x, y: ip.y, grow: cfg.grow, mode });
      else {
        const seed = cfg.fillInside ? snapToLine(s, ip.x, ip.y) : ip;
        if (mode === 'replace') ops = [];
        addOp({ type: 'wand', x: seed.x, y: seed.y, tol: cfg.tolerance, gap: cfg.gap, grow: cfg.grow, fill: cfg.fillInside, mode });
      }
      drawing = { type: 'wandDrag', x0: ev.clientX, tol0: cfg.tolerance };
    } else if (cfg.shape === 'brush' || cfg.shape === 'erase') {
      W = E.doc.w; H = E.doc.h;
      if (!alpha) alpha = new Uint8Array(W * H);
      drawing = { type: 'brush', c: makeCanvas(W, H), last: p };
      brushDab(p);
    }
  },
  onMove(p, ev) {
    hover = p;
    if (E.floating) { transformer.move(p, E.keys); return; }
    if (!drawing) return;
    if (drawing.type === 'rect') drawing.b = p;
    else if (drawing.type === 'wandDrag') {
      const dx = ev.clientX - drawing.x0;
      if (Math.abs(dx) > 6) {
        const t = clamp(Math.round(drawing.tol0 + dx / 4), 0, 100);
        if (t !== cfg.tolerance) { cfg.tolerance = t; retuneLast({ tol: t }); E.status('Tolerance ' + t); }
      }
    } else if (drawing.type === 'brush') {
      const d = Math.hypot(p.x - drawing.last.x, p.y - drawing.last.y), step = Math.max(1, cfg.brush / 5);
      for (let t = step; t <= d; t += step) brushDab({ x: drawing.last.x + ((p.x - drawing.last.x) * t) / d, y: drawing.last.y + ((p.y - drawing.last.y) * t) / d });
      drawing.last = p;
    }
  },
  onHover(p) {
    hover = p;
    if (E.floating) document.querySelector('.ed-view').style.cursor = transformer.cursorAt(p) || 'default';
    else document.querySelector('.ed-view').style.cursor = 'crosshair';
  },
  onUp() {
    if (E.floating) { if (transformer.up()) updateHud(); return; }
    const d = drawing; drawing = null;
    if (!d) return;
    if (d.type === 'rect') {
      const x = Math.min(d.a.x, d.b.x), y = Math.min(d.a.y, d.b.y), w = Math.abs(d.b.x - d.a.x), hh = Math.abs(d.b.y - d.a.y);
      if (w < 2 || hh < 2) { if (d.mode === 'replace') clearSelection(); return; }
      if (d.mode === 'replace') ops = [];
      addOp({ type: 'raster', alpha: rasterFromPath((c) => c.rect(x, y, w, hh)), mode: d.mode });
    } else if (d.type === 'brush') {
      const x = d.c.getContext('2d').getImageData(0, 0, W, H).data;
      const a = new Uint8Array(W * H);
      for (let i = 0; i < a.length; i++) a[i] = x[i * 4 + 3];
      addOp({ type: 'raster', alpha: a, mode: cfg.shape === 'erase' ? 'sub' : 'add' });
    }
  },
  onCancel() { drawing = null; },
  onUndo() {
    // while a selection is being built, Ctrl+Z steps back through selection operations first
    if (poly) { poly.pts.pop(); if (!poly.pts.length) poly = null; E.requestDraw(); return true; }
    if (!E.floating && ops.length) { ops.pop(); if (ops.length) replay(); else clearSelection(); return true; }
    return false;
  },
  onKey(e) {
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (poly && (e.key === 'Enter')) { closePoly(); return true; }
    if (poly && e.key === 'Backspace') { poly.pts.pop(); if (!poly.pts.length) poly = null; E.requestDraw(); return true; }
    if (poly && e.key === 'Escape') { poly = null; E.requestDraw(); return true; }
    if (mod && k === 'd') { clearSelection(); return true; }
    if (mod && e.shiftKey && k === 'i') { invertSel(); return true; }
    if (mod && k === 'c' && hasSelection()) { copyToClipboard(); return true; }
    if (mod && k === 'x' && hasSelection()) { floatFrom(true); return true; }
    if (mod && k === 'a') { ops = []; W = E.doc.w; H = E.doc.h; alpha = new Uint8Array(W * H).fill(255); ops.push({ type: 'raster', alpha: alpha.slice(), mode: 'replace' }); finish(); return true; }
    if (!mod && e.key === 'Enter' && hasSelection() && !E.floating) { floatFrom(true); return true; }
    if (!mod && (e.key === 'Delete' || e.key === 'Backspace') && hasSelection() && !E.floating) { fillSelection('image', true); return true; }
    if (!mod && e.key === 'Escape' && hasSelection() && !E.floating) { clearSelection(); return true; }
    if (E.floating && e.key.startsWith('Arrow')) {
      const s = e.shiftKey ? 10 : 1, o = E.floating.obj;
      if (e.key === 'ArrowLeft') o.cx -= s; if (e.key === 'ArrowRight') o.cx += s; if (e.key === 'ArrowUp') o.cy -= s; if (e.key === 'ArrowDown') o.cy += s;
      E.requestDraw(); return true;
    }
    if (cfg.shape === 'brush' || cfg.shape === 'erase') {
      if (e.key === '[' || e.key === ']') { cfg.brush = clamp(cfg.brush + (e.key === ']' ? 4 : -4), 2, 400); saveCfg(); E.requestDraw(); return true; }
    }
    return false;
  },
  drawOverlay(ctx) {
    const z = E.view.zoom;
    if (overlay && overlayBounds) { ctx.save(); ctx.imageSmoothingEnabled = false; ctx.drawImage(overlay, overlayBounds.x, overlayBounds.y); ctx.restore(); }
    ctx.save();
    ctx.lineWidth = 1.5 / z; ctx.setLineDash([5 / z, 4 / z]); ctx.strokeStyle = '#00e5ff';
    if (drawing?.type === 'rect') { const a = drawing.a, b = drawing.b; ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y)); }
    if (poly) {
      ctx.beginPath(); poly.pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      if (hover) ctx.lineTo(hover.x, hover.y);
      ctx.stroke(); ctx.setLineDash([]);
      for (const q of poly.pts) { ctx.fillStyle = '#fff'; ctx.fillRect(q.x - 3 / z, q.y - 3 / z, 6 / z, 6 / z); }
      ctx.strokeStyle = '#ffb8e4'; ctx.beginPath(); ctx.arc(poly.pts[0].x, poly.pts[0].y, 9 / z, 0, Math.PI * 2); ctx.stroke();
    }
    if (drawing?.type === 'brush') { ctx.globalAlpha = 0.4; ctx.drawImage(drawing.c, 0, 0); }
    ctx.restore();
    if (E.floating) transformer.draw(ctx);
    if (hover && (cfg.shape === 'brush' || cfg.shape === 'erase') && !E.floating) {
      ctx.save(); ctx.strokeStyle = '#00e5ff'; ctx.lineWidth = 1.5 / z; ctx.beginPath(); ctx.arc(hover.x, hover.y, cfg.brush / 2, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
    }
  },
  panel(el) {
    if (E.floating) {
      const o = E.floating.obj;
      el.append(h('div.card.col', h('div.label', 'Floating object'),
        slider('Opacity', 0, 1, 0.01, o.opacity, (v) => { o.opacity = v; E.requestDraw(); }),
        h('div.row.wrap', ...transformButtons(E, o, () => E.refreshPanel())),
        h('p.small.muted', 'Drag inside to move, corners to scale, the pink dot to rotate (Shift snaps 15°). Arrow keys nudge. Enter commits, Esc discards.')));
    }
    el.append(h('div.label', 'Selection shape'),
      seg([['rect', '▭ Rect'], ['poly', '⬠ Polygon'], ['wand', '🪄 Wand']], ['brush', 'erase'].includes(cfg.shape) ? '' : cfg.shape, (v) => { cfg.shape = v; poly = null; saveCfg(); E.refreshPanel(); }, '.block'),
      h('div.row', seg([['brush', '🖌 Paint selection'], ['erase', '🧽 Erase selection']], ['brush', 'erase'].includes(cfg.shape) ? cfg.shape : '', (v) => { cfg.shape = v; saveCfg(); E.refreshPanel(); }, '.block')));
    if (cfg.shape === 'wand') {
      el.append(h('div.col',
        switchEl('Select inside outlines (line art)', cfg.fillInside, (v) => { cfg.fillInside = v; saveCfg(); }),
        slider('Tolerance', 0, 100, 1, cfg.tolerance, (v) => { cfg.tolerance = v; saveCfg(); retuneLast({ tol: v }); }),
        slider('Gap close', 0, 12, 1, cfg.gap, (v) => { cfg.gap = v; saveCfg(); retuneLast({ gap: v }); }, { title: 'Bridge small breaks in the outline' }),
        slider('Grow', -8, 12, 1, cfg.grow, (v) => { cfg.grow = v; saveCfg(); retuneLast({ grow: v }); }),
        h('p.small.muted', 'Click an outline: selects the line and everything inside. Shift+click adds / Alt+click removes an enclosed area. Drag sideways right after clicking to tune tolerance.')));
    }
    if (cfg.shape === 'brush' || cfg.shape === 'erase') el.append(slider('Brush size', 2, 400, 1, cfg.brush, (v) => { cfg.brush = v; saveCfg(); }));
    el.append(slider('Feather', 0, 30, 1, cfg.feather, (v) => { cfg.feather = v; selCanvasCache = null; saveCfg(); }, { title: 'Soft edge for cut, copy, fill and → Mask' }),
      h('div.row.wrap',
        h('button.btn.small', { on: { click: invertSel } }, '⇆ Invert'),
        h('button.btn.small', { on: { click: clearSelection } }, '✕ Deselect'),
        h('button.btn.small', { title: 'Turn the inpaint mask into a selection', on: { click: maskToSelection } }, '🎭 Mask → Selection'),
        h('button.btn.small', { title: 'Fill the selection with the foreground colour', on: { click: () => fillSelection('image', false) } }, '🪣 Fill'),
        h('button.btn.small', { title: 'Paste an image from the clipboard (Ctrl+V)', on: { click: pasteFromClipboard } }, '📥 Paste')));
  },
};

function brushDab(p) {
  const x = drawing.c.getContext('2d');
  x.fillStyle = '#fff'; x.beginPath(); x.arc(p.x, p.y, cfg.brush / 2, 0, Math.PI * 2); x.fill();
  E.requestDraw();
}
function closePoly() {
  if (!poly || poly.pts.length < 3) { poly = null; return; }
  const pts = poly.pts, mode = poly.mode;
  poly = null;
  if (mode === 'replace') ops = [];
  addOp({ type: 'raster', alpha: rasterFromPath((c) => { pts.forEach((q, i) => (i ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y))); c.closePath(); }), mode });
}
function retuneLast(patch) {
  for (let i = ops.length - 1; i >= 0; i--) {
    if (ops[i].type === 'wand') { if (patch.tol != null) ops[i].tol = patch.tol; if (patch.gap != null) ops[i].gap = patch.gap; if (patch.grow != null) ops[i].grow = patch.grow; replay(); return; }
    if (ops[i].type === 'region' && patch.grow != null) { ops[i].grow = patch.grow; }
  }
}
// double-click closes a polygon
document.addEventListener('dblclick', (e) => { if (E && poly && e.target.classList?.contains('view')) closePoly(); });
