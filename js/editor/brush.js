// Brushworks — pressure-sensitive paint engine (port of the Brushworks userscript). Paints on the active
// pixel layer (respecting its alpha lock); optionally adds each stroke to the inpaint mask as well.
// The inpaint mask has its own simpler tool (mask.js).

import { h, clear, toast, clamp, makeCanvas, hexToRgb, rgbToHex, rgbToHsv, hsvToRgb, lsGet, lsSet, debounce, popover } from '../util.js';
import { slider, switchEl, seg, select } from '../ui/widgets.js';
import { captureRect, clampRect } from './editor.js';

const DEFAULT_PRESETS = {
  taper: { id: 'taper', name: 'Taper Pen', icon: '🖋️', kind: 'brush', tip: 'taper', size: 10, hardness: 0.9, opacity: 1, stabilizer: 4, blend: 'source-over', pressureSize: true, pressureOpacity: false },
  ink: { id: 'ink', name: 'Hard Ink', icon: '✒️', kind: 'brush', tip: 'round', size: 8, hardness: 0.92, opacity: 1, stabilizer: 3, blend: 'source-over', pressureSize: true, pressureOpacity: false },
  soft: { id: 'soft', name: 'Soft Air', icon: '💨', kind: 'brush', tip: 'round', size: 56, hardness: 0.1, opacity: 0.65, stabilizer: 1, blend: 'source-over', pressureSize: false, pressureOpacity: true },
  smudge: { id: 'smudge', name: 'Smudge', icon: '👆', kind: 'smudge', tip: 'round', size: 36, hardness: 0.35, opacity: 0.72, stabilizer: 1, blend: 'source-over', pressureSize: true, pressureOpacity: false },
  eraser: { id: 'eraser', name: 'Eraser', icon: '🧽', kind: 'eraser', tip: 'round', size: 28, hardness: 0.85, opacity: 1, stabilizer: 1, blend: 'source-over', pressureSize: true, pressureOpacity: false, eraseMode: 'alpha' },
  fill: { id: 'fill', name: 'Fill', icon: '🪣', kind: 'fill', tolerance: 26, grow: 1, contiguous: true, opacity: 1 },
  picker: { id: 'picker', name: 'Eyedropper', icon: '💧', kind: 'picker' },
};
const ORDER = ['taper', 'ink', 'soft', 'smudge', 'eraser', 'fill', 'picker'];
const KEY = 'ndws.brush.v1';

export const brushState = {
  active: 'taper', lastBrush: 'taper', fg: '#000000', bg: '#ffffff',
  recent: ['#000000', '#ffffff', '#ff4081', '#00e5ff', '#ffeb3b', '#3ddc84'],
  palette: ['#000000', '#ffffff', '#f5c6a5', '#8d5524', '#ff4081', '#7c4dff', '#2196f3', '#4caf50', '#ffeb3b', '#ff9800', '#9e9e9e', '#e91e63'],
  autoMask: false, sampleAll: true, presets: JSON.parse(JSON.stringify(DEFAULT_PRESETS)), more: false, pickerOpen: true,
};
(() => {
  const s = lsGet(KEY, null);
  if (!s) return;
  for (const k of ['active', 'lastBrush', 'fg', 'bg', 'recent', 'palette', 'autoMask', 'sampleAll', 'more', 'pickerOpen']) if (k in s) brushState[k] = s[k];
  if (s.presets) for (const id of ORDER) if (s.presets[id]) brushState.presets[id] = { ...DEFAULT_PRESETS[id], ...s.presets[id] };
})();
const save = debounce(() => lsSet(KEY, brushState), 200);
const preset = () => brushState.presets[brushState.active] || brushState.presets.taper;

let E = null;
// stroke state
let stroke = null;   // { layer, canvas, ctx, bounds, smooth, dist, preset, eraseByPen, before?, sprite }
let lastDrawn = null, hover = null, scratch = null, smudgeCarry = null;

function getScratch() {
  if (!scratch || scratch.width !== E.doc.w || scratch.height !== E.doc.h) scratch = makeCanvas(E.doc.w, E.doc.h);
  return scratch;
}

export function setFg(hex) {
  brushState.fg = hex;
  brushState.recent = [hex, ...brushState.recent.filter((c) => c !== hex)].slice(0, 10);
  save();
  E?.emit('color');
}

function strokeColor(p, eraseByPen) {
  if (p.kind === 'eraser' || eraseByPen) return p.eraseMode === 'bg' ? brushState.bg : '#ffffff';
  return brushState.fg;
}
const isAlphaErase = (p, byPen) => (p.kind === 'eraser' || byPen) && p.eraseMode !== 'bg';
/** Where colour / fill samples come from: all visible layers or only the active one. */
const sampleCanvas = () => (brushState.sampleAll ? E.composite() : (E.active()?.kind === 'raster' ? E.active().canvas : E.composite()));

function makeSprite(color, hardness, size) {
  const d = Math.max(2, Math.ceil(size));
  const c = makeCanvas(d, d);
  const x = c.getContext('2d');
  const r = d / 2;
  const { r: cr, g, b } = hexToRgb(color);
  if (hardness >= 0.95 || r <= 1.5) { x.fillStyle = color; x.beginPath(); x.arc(r, r, r, 0, Math.PI * 2); x.fill(); }
  else {
    const gr = x.createRadialGradient(r, r, r * hardness, r, r, r);
    gr.addColorStop(0, `rgba(${cr},${g},${b},1)`); gr.addColorStop(1, `rgba(${cr},${g},${b},0)`);
    x.fillStyle = gr; x.fillRect(0, 0, d, d);
  }
  return c;
}

function grow(b, x, y, r) {
  const pad = Math.ceil(r + 3);
  if (!b.set) { Object.assign(b, { minX: x - pad, minY: y - pad, maxX: x + pad, maxY: y + pad, set: true }); return; }
  b.minX = Math.min(b.minX, x - pad); b.minY = Math.min(b.minY, y - pad); b.maxX = Math.max(b.maxX, x + pad); b.maxY = Math.max(b.maxY, y + pad);
}

function dab(x, y, pressure) {
  const p = stroke.preset;
  const pv = Math.pow(clamp(pressure, 0.02, 1), 0.85);
  let size = p.size;
  if (p.pressureSize) size = Math.max(1, size * (0.1 + 0.9 * pv));
  if (p.tip === 'taper') size = Math.max(1, size * (0.25 + 0.75 * Math.min(1, stroke.dist / Math.max(8, size * 1.5))));
  const alpha = p.pressureOpacity ? Math.max(0.05, 0.12 + 0.88 * pv) : 1;
  const r = size / 2;
  grow(stroke.bounds, x, y, r);
  stroke.ctx.globalAlpha = alpha;
  stroke.ctx.drawImage(stroke.sprite, x - r, y - r, size, size);
}

function smudgeDab(x, y, pressure) {
  const p = stroke.preset;
  const pv = Math.pow(clamp(pressure, 0.05, 1), 0.85);
  const size = Math.min(96, Math.max(4, Math.round(p.pressureSize ? p.size * (0.25 + 0.75 * pv) : p.size)));
  const r = Math.floor(size / 2), d = r * 2;
  if (d < 2) return;
  const sx = Math.round(x - r), sy = Math.round(y - r);
  grow(stroke.bounds, x, y, r);
  const img = stroke.layer.canvas, ictx = img.getContext('2d');
  if (!smudgeCarry || smudgeCarry.width !== d) {
    smudgeCarry = makeCanvas(d, d);
    smudgeCarry.getContext('2d').drawImage(img, sx, sy, d, d, 0, 0, d, d);
    return;
  }
  const m = makeCanvas(d, d), mx = m.getContext('2d');
  mx.drawImage(smudgeCarry, 0, 0);
  mx.globalCompositeOperation = 'destination-in';
  const gr = mx.createRadialGradient(r, r, r * p.hardness * 0.6, r, r, r);
  gr.addColorStop(0, `rgba(255,255,255,${p.opacity})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
  mx.fillStyle = gr; mx.fillRect(0, 0, d, d);
  ictx.drawImage(m, sx, sy);
  const cx = smudgeCarry.getContext('2d');
  cx.globalAlpha = 1 - Math.min(0.92, p.opacity * 0.88);
  cx.drawImage(img, sx, sy, d, d, 0, 0, d, d);
  cx.globalAlpha = 1;
}

function beginStroke(pos, pressure, eraseByPen) {
  const p = preset();
  const smudge = p.kind === 'smudge';
  const layer = E.rasterTarget();
  if (!layer.visible) { toast('The active layer is hidden.', { ms: 1800 }); return; }
  const c = getStrokeCanvas();
  stroke = {
    layer, canvas: c, ctx: c.getContext('2d'), bounds: {}, smooth: { ...pos }, dist: 0, preset: p, eraseByPen, smudge,
    sprite: makeSprite(strokeColor(p, eraseByPen), p.hardness ?? 0.9, Math.max(4, p.size * 1.02)),
    before: smudge ? captureRect(layer.canvas, 0, 0, E.doc.w, E.doc.h) : null,
  };
  stroke.ctx.clearRect(0, 0, c.width, c.height);
  smudgeCarry = null;
  const fromLast = E.keys.shift && lastDrawn && !smudge;
  if (smudge) smudgeDab(pos.x, pos.y, pressure);
  else if (fromLast) {
    const dx = pos.x - lastDrawn.x, dy = pos.y - lastDrawn.y, dist = Math.hypot(dx, dy);
    const step = Math.max(1.5, p.size * 0.16), n = Math.max(1, Math.ceil(dist / step));
    for (let i = 0; i <= n; i++) { stroke.dist += step; dab(lastDrawn.x + (dx * i) / n, lastDrawn.y + (dy * i) / n, pressure); }
  } else dab(pos.x, pos.y, pressure);
  stroke.smooth = { ...pos };
  lastDrawn = { ...pos };
}
let strokeCanvas = null;
function getStrokeCanvas() {
  if (!strokeCanvas || strokeCanvas.width !== E.doc.w || strokeCanvas.height !== E.doc.h) strokeCanvas = makeCanvas(E.doc.w, E.doc.h);
  return strokeCanvas;
}

function continueStroke(pos, pressure) {
  const p = stroke.preset;
  const a = p.stabilizer > 0 ? 1 / (1 + p.stabilizer * 0.65) : 1;
  const nx = stroke.smooth.x + (pos.x - stroke.smooth.x) * a, ny = stroke.smooth.y + (pos.y - stroke.smooth.y) * a;
  const dx = nx - stroke.smooth.x, dy = ny - stroke.smooth.y, dist = Math.hypot(dx, dy);
  const step = Math.max(1.4, p.size * 0.16);
  if (dist < step * 0.45) return;
  const n = Math.max(1, Math.floor(dist / step));
  for (let i = 1; i <= n; i++) {
    const x = stroke.smooth.x + (dx * i) / n, y = stroke.smooth.y + (dy * i) / n;
    if (stroke.smudge) smudgeDab(x, y, pressure);
    else { stroke.dist += step; dab(x, y, pressure); }
  }
  stroke.smooth = { x: nx, y: ny };
  lastDrawn = { x: nx, y: ny };
}

/** Composite the stroke canvas onto a layer canvas (ctx) the way the finished stroke will look. */
function applyStroke(ctx, s, r, layer) {
  const p = s.preset;
  ctx.save();
  ctx.globalAlpha = p.opacity ?? 1;
  const erase = isAlphaErase(p, s.eraseByPen);
  if (erase) ctx.globalCompositeOperation = layer.lockAlpha ? 'source-atop' : 'destination-out';
  else if (layer.lockAlpha) ctx.globalCompositeOperation = 'source-atop';
  else ctx.globalCompositeOperation = p.kind === 'eraser' || s.eraseByPen ? 'source-over' : (p.blend || 'source-over');
  if (erase && layer.lockAlpha) {
    // erasing on an alpha-locked layer paints the background colour instead
    const t = makeCanvas(r.w, r.h), tx = t.getContext('2d');
    tx.drawImage(s.canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    tx.globalCompositeOperation = 'source-in'; tx.fillStyle = brushState.bg; tx.fillRect(0, 0, r.w, r.h);
    ctx.drawImage(t, r.x, r.y);
  } else ctx.drawImage(s.canvas, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
  ctx.restore();
}

function endStroke() {
  const s = stroke;
  stroke = null;
  if (!s || !s.bounds.set) return;
  const r = clampRect(s.bounds.minX, s.bounds.minY, s.bounds.maxX - s.bounds.minX, s.bounds.maxY - s.bounds.minY);
  if (!r) return;
  const p = s.preset;
  const L = s.layer;
  if (s.smudge) { E.pushRect(L.id, r, captureRect(s.before, r.x, r.y, r.w, r.h), 'Smudge'); return; }
  const alsoMask = brushState.autoMask && !(p.kind === 'eraser' || s.eraseByPen);
  const bImg = captureRect(L.canvas, r.x, r.y, r.w, r.h);
  applyStroke(L.canvas.getContext('2d'), s, r, L);
  if (alsoMask) {
    const bMask = captureRect(E.doc.mask, r.x, r.y, r.w, r.h);
    const white = makeCanvas(r.w, r.h), wx = white.getContext('2d');
    wx.drawImage(s.canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    wx.globalCompositeOperation = 'source-in'; wx.fillStyle = '#fff'; wx.fillRect(0, 0, r.w, r.h);
    E.doc.mask.getContext('2d').drawImage(white, r.x, r.y);
    const aImg = captureRect(L.canvas, r.x, r.y, r.w, r.h), aMask = captureRect(E.doc.mask, r.x, r.y, r.w, r.h);
    const put = (cv, c) => { const x = cv.getContext('2d'); x.save(); x.globalCompositeOperation = 'copy'; x.drawImage(c, r.x, r.y); x.restore(); };
    const lid = L.id;
    E.pushCustom(() => { const l = E.layer(lid); if (l) put(l.canvas, bImg); put(E.doc.mask, bMask); E.changed(); E.maskChanged(); },
      () => { const l = E.layer(lid); if (l) put(l.canvas, aImg); put(E.doc.mask, aMask); E.changed(); E.maskChanged(); }, 'Paint + mask');
    E.changed(); E.maskChanged(); E.emit('pixels', L.id);
  } else E.pushRect(L.id, r, bImg, p.name);
  s.ctx.clearRect(0, 0, s.canvas.width, s.canvas.height);
}

// ------------------------------------------------------------------ fill / picker

function pickColor(pt) {
  const x = clamp(Math.round(pt.x), 0, E.doc.w - 1), y = clamp(Math.round(pt.y), 0, E.doc.h - 1);
  const d = sampleCanvas().getContext('2d', { willReadFrequently: true }).getImageData(x, y, 1, 1).data;
  if (d[3] < 5) return;
  setFg(rgbToHex(d[0], d[1], d[2]));
}

function floodFill(pt) {
  const p = preset();
  const W = E.doc.w, H = E.doc.h;
  const sx = clamp(Math.round(pt.x), 0, W - 1), sy = clamp(Math.round(pt.y), 0, H - 1);
  const data = sampleCanvas().getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  const i0 = (sy * W + sx) * 4;
  const tr = data[i0], tg = data[i0 + 1], tb = data[i0 + 2], ta = data[i0 + 3];
  const tol = p.tolerance ?? 26, tolSq = tol * tol * 3;
  const match = (i) => { const dr = data[i] - tr, dg = data[i + 1] - tg, db = data[i + 2] - tb, da = data[i + 3] - ta; return dr * dr + dg * dg + db * db + da * da <= tolSq; };
  let mask = new Uint8Array(W * H);
  let minX = sx, maxX = sx, minY = sy, maxY = sy;
  if (p.contiguous !== false) {
    const st = [sx, sy];
    while (st.length) {
      const y = st.pop(), x = st.pop();
      let lx = x; while (lx >= 0 && !mask[y * W + lx] && match((y * W + lx) * 4)) lx--; lx++;
      let rx = x; while (rx < W && !mask[y * W + rx] && match((y * W + rx) * 4)) rx++; rx--;
      if (rx < lx) continue;
      minX = Math.min(minX, lx); maxX = Math.max(maxX, rx); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      let up = false, dn = false;
      for (let cx = lx; cx <= rx; cx++) {
        mask[y * W + cx] = 1;
        if (y > 0) { const u = !mask[(y - 1) * W + cx] && match(((y - 1) * W + cx) * 4); if (!up && u) { st.push(cx, y - 1); up = true; } else if (up && !u) up = false; }
        if (y < H - 1) { const d = !mask[(y + 1) * W + cx] && match(((y + 1) * W + cx) * 4); if (!dn && d) { st.push(cx, y + 1); dn = true; } else if (dn && !d) dn = false; }
      }
    }
  } else {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (match((y * W + x) * 4)) { mask[y * W + x] = 1; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  }
  const g = clamp(p.grow || 0, 0, 3);
  for (let k = 0; k < g; k++) {
    const nx = new Uint8Array(mask);
    for (let y = Math.max(1, minY - 1); y <= Math.min(H - 2, maxY + 1); y++) for (let x = Math.max(1, minX - 1); x <= Math.min(W - 2, maxX + 1); x++) {
      const q = y * W + x;
      if (!mask[q] && (mask[q - 1] || mask[q + 1] || mask[q - W] || mask[q + W])) nx[q] = 1;
    }
    mask = nx;
  }
  minX = Math.max(0, minX - g); minY = Math.max(0, minY - g); maxX = Math.min(W - 1, maxX + g); maxY = Math.min(H - 1, maxY + g);
  const rw = maxX - minX + 1, rh = maxY - minY + 1;
  const out = makeCanvas(rw, rh), ox = out.getContext('2d');
  const img = ox.createImageData(rw, rh);
  const { r: fr, g: fg, b: fb } = hexToRgb(brushState.fg);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    if (!mask[(y + minY) * W + x + minX]) continue;
    const i = (y * rw + x) * 4;
    img.data[i] = fr; img.data[i + 1] = fg; img.data[i + 2] = fb; img.data[i + 3] = 255;
  }
  ox.putImageData(img, 0, 0);
  const L = E.rasterTarget();
  const commit = E.beginEdit(L.id, { x: minX, y: minY, w: rw, h: rh });
  const ctx = L.canvas.getContext('2d');
  ctx.save(); ctx.globalAlpha = p.opacity ?? 1; if (L.lockAlpha) ctx.globalCompositeOperation = 'source-atop'; ctx.drawImage(out, minX, minY); ctx.restore();
  commit('Fill');
}

// ------------------------------------------------------------------ tool definition

let previewCv = null;
export const brushTool = {
  id: 'brush', icon: '🖌️', label: 'Brush', short: 'Brush', key: 'B', cursor: 'none', allowMouse: false,
  help: 'Paints on the active layer. Pen pressure, pen eraser end, Shift+click for straight lines, Alt to pick a colour, [ ] size, 1–7 presets, E eraser, G fill, I eyedropper, X swap colours, D reset colours.',
  init(e) { E = e; },
  onDown(pos, ev, pressure) {
    const p = preset();
    if (E.keys.alt || p.kind === 'picker') { pickColor(pos); E.refreshPanel(); return; }
    if (p.kind === 'fill') { floodFill(pos); return; }
    const byPen = ev.pointerType === 'pen' && (ev.button === 5 || (ev.buttons & 32) !== 0);
    beginStroke(pos, pressure, byPen);
  },
  onMove(pos, ev, pressure) { hover = pos; if (stroke) continueStroke(pos, pressure); },
  onHover(pos) { hover = pos; },
  onLeave() { hover = null; },
  onUp() { endStroke(); },
  onCancel() {
    if (stroke?.smudge && stroke.before) { const x = stroke.layer.canvas.getContext('2d'); x.save(); x.globalCompositeOperation = 'copy'; x.drawImage(stroke.before, 0, 0); x.restore(); }
    stroke = null; strokeCanvas?.getContext('2d').clearRect(0, 0, strokeCanvas.width, strokeCanvas.height);
  },
  /** Live preview: the active layer with the unfinished stroke applied (opacity, blend, erase, alpha lock). */
  previewLayer(L) {
    if (!stroke || stroke.smudge || stroke.layer !== L || !stroke.bounds.set) return null;
    if (!previewCv || previewCv.width !== E.doc.w || previewCv.height !== E.doc.h) previewCv = makeCanvas(E.doc.w, E.doc.h);
    const x = previewCv.getContext('2d');
    x.save(); x.globalCompositeOperation = 'copy'; x.drawImage(L.canvas, 0, 0); x.restore();
    const b = stroke.bounds;
    const r = clampRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
    if (r) applyStroke(x, stroke, r, L);
    return previewCv;
  },
  previewMask() {
    if (!stroke || stroke.smudge || !brushState.autoMask || stroke.preset.kind === 'eraser' || stroke.eraseByPen) return null;
    const s = getScratch(), x = s.getContext('2d');
    x.globalCompositeOperation = 'copy'; x.globalAlpha = 1; x.drawImage(E.doc.mask, 0, 0);
    x.globalCompositeOperation = 'source-over';
    const t = getStrokeCanvas();
    x.drawImage(t, 0, 0);
    return s;
  },
  drawScreen(ctx) {
    if (!hover) return;
    const p = preset();
    const s = E.toScreen(hover.x, hover.y), r = E.viewRect();
    const cx = s.x - r.left, cy = s.y - r.top;
    ctx.save();
    if (p.kind === 'fill' || p.kind === 'picker' || E.keys.alt) {
      ctx.strokeStyle = '#000'; ctx.lineWidth = 3; cross(ctx, cx, cy); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; cross(ctx, cx, cy);
    } else {
      const rad = Math.max(1.5, (p.size * E.view.zoom) / 2);
      ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.lineWidth = 2.5; ctx.stroke();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; ctx.stroke();
    }
    ctx.restore();
  },
  statusText() { const L = E.active(); return (L?.lockAlpha ? '🔒 alpha locked · ' : '') + (brushState.autoMask ? 'painting + masking' : preset().name); },
  onKey(e) {
    const k = e.key;
    if (/^[1-7]$/.test(k)) { selectPreset(ORDER[+k - 1]); return true; }
    if (k === '[' || k === ']') { stepSize(k === ']' ? 1 : -1); return true; }
    const l = k.toLowerCase();
    if (l === 'x') { [brushState.fg, brushState.bg] = [brushState.bg, brushState.fg]; save(); E.refreshPanel(); E.emit('color'); return true; }
    if (l === 'd') { brushState.fg = '#000000'; brushState.bg = '#ffffff'; save(); E.refreshPanel(); E.emit('color'); return true; }
    if (l === 'e') { selectPreset('eraser'); return true; }
    if (l === 'g') { selectPreset('fill'); return true; }
    if (l === 'i') { selectPreset('picker'); return true; }
    if (l === 'b') { selectPreset(brushState.lastBrush); return true; }
    if (k === 'Alt') { E.requestDraw(); return true; }
    return false;
  },
  onKeyUp() { E.requestDraw(); },
  options(el) { buildOptions(el); },
  panel(el) { buildPanel(el); },
};

function cross(ctx, x, y) { ctx.beginPath(); ctx.moveTo(x - 8, y); ctx.lineTo(x + 8, y); ctx.moveTo(x, y - 8); ctx.lineTo(x, y + 8); ctx.stroke(); }

function selectPreset(id) {
  brushState.active = id;
  if (['taper', 'ink', 'soft', 'smudge'].includes(id)) brushState.lastBrush = id;
  save();
  if (E.tool?.id !== 'brush') E.setTool('brush'); else E.refreshPanel();
  E.requestDraw();
}
const sizeMax = (p) => (p.kind === 'smudge' ? 96 : 300);
function stepSize(dir) {
  const p = preset();
  if (!p.size) return;
  const f = p.size < 10 ? 1 : p.size < 40 ? 2 : 5;
  p.size = clamp(p.size + dir * f, 1, sizeMax(p));
  save(); E.refreshPanel(); E.requestDraw();
}

/** Size slider on a square-root scale (fine control for small brushes). */
function sizeSlider(p, compact = false) {
  const max = sizeMax(p);
  const toS = (s) => Math.round(Math.sqrt(Math.max(0, (s - 1) / (max - 1))) * 1000);
  const fromS = (v) => Math.max(1, Math.round(1 + (max - 1) * (v / 1000) ** 2));
  const num = h('input.field.num', { type: 'number', min: 1, max, value: p.size });
  const rng = h('input', { type: 'range', min: 0, max: 1000, value: toS(p.size) });
  rng.addEventListener('input', () => { p.size = fromS(+rng.value); num.value = p.size; save(); E.requestDraw(); });
  num.addEventListener('change', () => { p.size = clamp(+num.value || 1, 1, max); rng.value = toS(p.size); save(); });
  return h('div.slider' + (compact ? '.compact' : ''), { title: 'Brush size ([ and ])' }, h('span.lbl', 'Size'), rng, num);
}

/** Options bar: preset strip and the settings used every few seconds. */
function buildOptions(el) {
  const p = preset();
  const strip = h('div.opt-group');
  ORDER.forEach((id, i) => {
    const q = brushState.presets[id];
    strip.append(h('button.opt-btn' + (id === brushState.active ? '.on' : ''), { title: `${q.name} (${i + 1})`, on: { click: () => selectPreset(id) } }, q.icon));
  });
  el.append(strip, h('span.opt-sep'), h('b.opt-title', p.name));
  if (p.size != null) el.append(sizeSlider(p, true));
  if (p.opacity != null) el.append(slider('Opacity', 0.05, 1, 0.01, p.opacity, (v) => { p.opacity = v; save(); }));
  if (p.kind === 'fill') el.append(slider('Tolerance', 0, 120, 1, p.tolerance, (v) => { p.tolerance = v; save(); }));
  if (p.kind !== 'picker') el.append(h('span.opt-sep'), switchEl('🎭 Also mask', brushState.autoMask, (v) => { brushState.autoMask = v; save(); E.requestDraw(); }, 'Add every stroke to the inpaint mask as well (paint and mark for inpainting in one go)'));
}

function buildPanel(el) {
  const p = preset();
  const grid = h('div.tool-grid');
  ORDER.forEach((id, i) => {
    const q = brushState.presets[id];
    grid.append(h('button.btn' + (id === brushState.active ? '.on' : ''), { title: `${q.name} (${i + 1})`, on: { click: () => selectPreset(id) } }, h('span', { style: { fontSize: '17px' } }, q.icon), h('span', q.name.split(' ')[0])));
  });
  el.append(grid);
  const L = E.active();
  el.append(h('div.small.muted', L ? `Paints on: ${L.name}${L.kind === 'object' ? ' (will become a pixel layer)' : ''}${L.lockAlpha ? ' · alpha locked' : ''}` : 'Paints on a new layer'));
  const box = h('div.col');
  if (p.size != null) {
    const max = sizeMax(p);
    box.append(sizeSlider(p),
      h('div.row.wrap', [2, 5, 10, 20, 40, 80, 150].filter((s) => s <= max).map((s) => h('button.chip' + (p.size === s ? '.on' : ''), { on: { click: () => { p.size = s; save(); E.refreshPanel(); } } }, s))));
  }
  if (p.opacity != null) box.append(slider('Opacity', 0.05, 1, 0.01, p.opacity, (v) => { p.opacity = v; save(); }));
  if (p.kind === 'eraser') box.append(h('div.row', h('span.small.muted', 'Erase'), seg([['alpha', 'To transparent'], ['bg', 'Paint background colour']], p.eraseMode, (v) => { p.eraseMode = v; save(); })));
  if (p.kind === 'fill') {
    box.append(slider('Tolerance', 0, 120, 1, p.tolerance, (v) => { p.tolerance = v; save(); }),
      slider('Edge grow', 0, 3, 1, p.grow, (v) => { p.grow = v; save(); }, { title: 'Grow the fill under line-art edges to avoid halos' }),
      switchEl('Connected area only', p.contiguous, (v) => { p.contiguous = v; save(); }));
  }
  if (p.kind === 'fill' || p.kind === 'picker') box.append(switchEl('Sample all layers', brushState.sampleAll, (v) => { brushState.sampleAll = v; save(); }, 'Look at the visible image (on) or only the active layer (off)'));
  if (p.kind === 'brush' || p.kind === 'smudge' || p.kind === 'eraser') {
    const more = h('div.col' + (brushState.more ? '' : '.hidden'),
      slider('Hardness', 0, 1, 0.01, p.hardness, (v) => { p.hardness = v; save(); }),
      slider('Stabilizer', 0, 12, 1, p.stabilizer, (v) => { p.stabilizer = v; save(); }),
      p.kind === 'brush' ? h('div.row', h('span.small.muted', { style: { minWidth: '80px' } }, 'Blend'), select([['source-over', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'], ['darken', 'Darken'], ['lighten', 'Lighten'], ['color', 'Color'], ['luminosity', 'Luminosity']], p.blend, (v) => { p.blend = v; save(); })) : null,
      switchEl('Pressure → size', p.pressureSize, (v) => { p.pressureSize = v; save(); }),
      switchEl('Pressure → opacity', p.pressureOpacity, (v) => { p.pressureOpacity = v; save(); }));
    box.append(h('button.btn.small', { on: { click: () => { brushState.more = !brushState.more; save(); more.classList.toggle('hidden'); } } }, brushState.more ? 'Fewer options' : 'More options'), more);
  }
  el.append(box, colorSection());
}

/** Foreground / background swatch for the ribbon; opens the full colour picker. */
export function colorButton() {
  const fg = h('span.cb-fg'), bg = h('span.cb-bg');
  const btn = h('button.rb-color', { title: 'Colour (X swaps, D resets)' }, fg, bg);
  const paint = () => { fg.style.background = brushState.fg; bg.style.background = brushState.bg; };
  paint();
  btn.addEventListener('click', () => {
    if (btn.classList.contains('open')) { document.querySelector('.popover')?._close?.(); return; }
    popover(btn, colorSection(), { cls: '.color-pop', onClose: () => { paint(); E.refreshPanel(); } });
  });
  E.on('color', paint);
  return btn;
}

// ------------------------------------------------------------------ colour UI (swatches, HSV picker, recent, palette)

export function colorSection() {
  const hex = h('input.field', { value: brushState.fg, style: { width: '96px', fontFamily: 'var(--mono)' } });
  hex.addEventListener('change', () => { if (/^#?[0-9a-f]{6}$/i.test(hex.value)) { setFg('#' + hex.value.replace('#', '')); redraw(); } });
  const fg = h('div.fg', { title: 'Foreground', style: { background: brushState.fg } });
  const bg = h('div.bg', { title: 'Background (click to swap, X)', style: { background: brushState.bg }, on: { click: () => { [brushState.fg, brushState.bg] = [brushState.bg, brushState.fg]; save(); redraw(); E?.emit('color'); } } });
  const sv = h('canvas', { width: 220, height: 150 }), hue = h('canvas', { width: 18, height: 150 });
  let hsv = (() => { const c = hexToRgb(brushState.fg); return rgbToHsv(c.r, c.g, c.b); })();
  const drawSv = () => {
    const x = sv.getContext('2d'), W = sv.width, H = sv.height;
    const c = hsvToRgb(hsv.h, 1, 1);
    x.fillStyle = `rgb(${c.r},${c.g},${c.b})`; x.fillRect(0, 0, W, H);
    let g = x.createLinearGradient(0, 0, W, 0); g.addColorStop(0, '#fff'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, W, H);
    g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, '#000'); x.fillStyle = g; x.fillRect(0, 0, W, H);
    x.strokeStyle = hsv.v > 0.5 ? '#000' : '#fff'; x.lineWidth = 2; x.beginPath(); x.arc(hsv.s * W, (1 - hsv.v) * H, 6, 0, Math.PI * 2); x.stroke();
  };
  const drawHue = () => {
    const x = hue.getContext('2d'), H = hue.height;
    const g = x.createLinearGradient(0, 0, 0, H);
    for (let i = 0; i <= 6; i++) g.addColorStop(i / 6, `hsl(${i * 60},100%,50%)`);
    x.fillStyle = g; x.fillRect(0, 0, hue.width, H);
    x.fillStyle = '#fff'; x.fillRect(0, (hsv.h / 360) * H - 2, hue.width, 4);
  };
  const fromHsv = () => { const c = hsvToRgb(hsv.h, hsv.s, hsv.v); brushState.fg = rgbToHex(c.r, c.g, c.b); fg.style.background = brushState.fg; hex.value = brushState.fg; drawSv(); drawHue(); E?.emit('color'); };
  const drag = (cv, fn) => cv.addEventListener('pointerdown', (e) => {
    cv.setPointerCapture(e.pointerId);
    const mv = (ev) => { const r = cv.getBoundingClientRect(); fn(clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)); fromHsv(); };
    mv(e);
    cv.addEventListener('pointermove', mv);
    cv.addEventListener('pointerup', () => { cv.removeEventListener('pointermove', mv); setFg(brushState.fg); redrawLists(); }, { once: true });
  });
  drag(sv, (x, y) => { hsv.s = x; hsv.v = 1 - y; });
  drag(hue, (x, y) => { hsv.h = y * 359.9; });
  const recent = h('div.palette'), pal = h('div.palette');
  const redrawLists = () => {
    clear(recent); clear(pal);
    for (const c of brushState.recent) recent.append(h('button', { style: { background: c }, title: c, on: { click: () => { setFg(c); redraw(); } } }));
    brushState.palette.forEach((c, i) => {
      const b = h('button', { style: { background: c }, title: c + ' · right-click to store the current colour', on: { click: () => { setFg(c); redraw(); } } });
      b.addEventListener('contextmenu', (e) => { e.preventDefault(); brushState.palette[i] = brushState.fg; save(); redrawLists(); });
      pal.append(b);
    });
  };
  const redraw = () => { const c = hexToRgb(brushState.fg); hsv = rgbToHsv(c.r, c.g, c.b); fg.style.background = brushState.fg; bg.style.background = brushState.bg; hex.value = brushState.fg; drawSv(); drawHue(); redrawLists(); };
  const pickerBox = h('div.cp' + (brushState.pickerOpen ? '' : '.hidden'), sv, hue);
  const el = h('div.card.col', h('div.label', 'Colour'),
    h('div.swatches', h('div.sw-stack', fg, bg), h('div.col', hex, h('div.row',
      h('button.btn.small', { title: 'Reset to black / white (D)', on: { click: () => { brushState.fg = '#000000'; brushState.bg = '#ffffff'; save(); redraw(); } } }, '◐'),
      h('button.btn.small', { title: 'Show / hide picker', on: { click: () => { brushState.pickerOpen = !brushState.pickerOpen; save(); pickerBox.classList.toggle('hidden'); } } }, '🎨')))),
    pickerBox, h('div.small.muted', 'Recent'), recent, h('div.small.muted', 'Palette (right-click a swatch to store the current colour)'), pal);
  redraw();
  return el;
}
