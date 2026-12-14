// Brushworks — pressure-sensitive paint engine (port of the Brushworks userscript), extended so the
// same brush paints either the image or the inpaint mask (Q toggles), or both at once ("Also mask").

import { h, clear, clamp, makeCanvas, hexToRgb, rgbToHex, rgbToHsv, hsvToRgb, lsGet, lsSet, debounce } from '../util.js';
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
  target: 'image', autoMask: false, presets: JSON.parse(JSON.stringify(DEFAULT_PRESETS)), more: false, pickerOpen: true,
};
(() => {
  const s = lsGet(KEY, null);
  if (!s) return;
  for (const k of ['active', 'lastBrush', 'fg', 'bg', 'recent', 'palette', 'autoMask', 'more', 'pickerOpen']) if (k in s) brushState[k] = s[k];
  if (s.presets) for (const id of ORDER) if (s.presets[id]) brushState.presets[id] = { ...DEFAULT_PRESETS[id], ...s.presets[id] };
})();
const save = debounce(() => lsSet(KEY, { ...brushState, target: undefined }), 200);
const preset = () => brushState.presets[brushState.active] || brushState.presets.taper;

let E = null;
// stroke state
let stroke = null;   // { canvas, ctx, bounds, smooth, last, dist, preset, eraseByPen, before?, sprite }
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
  if (brushState.target === 'mask') return '#ffffff';
  if (p.kind === 'eraser' || eraseByPen) return p.eraseMode === 'bg' ? brushState.bg : '#ffffff';
  return brushState.fg;
}
const isAlphaErase = (p, byPen) => (p.kind === 'eraser' || byPen) && (brushState.target === 'mask' || p.eraseMode !== 'bg');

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
  const img = E.doc.image, ictx = E.ctx('image');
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
  const smudge = p.kind === 'smudge' && brushState.target === 'image';
  const c = getStrokeCanvas();
  stroke = {
    canvas: c, ctx: c.getContext('2d'), bounds: {}, smooth: { ...pos }, dist: 0, preset: p, eraseByPen, smudge,
    sprite: makeSprite(strokeColor(p, eraseByPen), p.hardness ?? 0.9, Math.max(4, p.size * 1.02)),
    before: smudge ? captureRect(E.doc.image, 0, 0, E.doc.w, E.doc.h) : null,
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

function endStroke() {
  const s = stroke;
  stroke = null;
  if (!s || !s.bounds.set) return;
  const r = clampRect(s.bounds.minX, s.bounds.minY, s.bounds.maxX - s.bounds.minX, s.bounds.maxY - s.bounds.minY);
  if (!r) return;
  const p = s.preset;
  if (s.smudge) { E.pushRect('image', r, captureRect(s.before, r.x, r.y, r.w, r.h), 'Smudge'); return; }
  const target = brushState.target;
  const alphaErase = isAlphaErase(p, s.eraseByPen);
  const apply = (tgt, erase) => {
    const ctx = E.ctx(tgt);
    ctx.save();
    ctx.globalAlpha = p.opacity ?? 1;
    ctx.globalCompositeOperation = erase ? 'destination-out' : (tgt === 'mask' || p.kind === 'eraser' || s.eraseByPen ? 'source-over' : (p.blend || 'source-over'));
    ctx.drawImage(s.canvas, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    ctx.restore();
  };
  const alsoMask = target === 'image' && brushState.autoMask && !(p.kind === 'eraser' || s.eraseByPen);
  const bImg = captureRect(E.doc[target], r.x, r.y, r.w, r.h);
  const bMask = alsoMask ? captureRect(E.doc.mask, r.x, r.y, r.w, r.h) : null;
  apply(target, alphaErase);
  if (alsoMask) {
    // the stroke shape (in white) also goes into the mask
    const white = makeCanvas(r.w, r.h), wx = white.getContext('2d');
    wx.drawImage(s.canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    wx.globalCompositeOperation = 'source-in'; wx.fillStyle = '#fff'; wx.fillRect(0, 0, r.w, r.h);
    E.ctx('mask').drawImage(white, r.x, r.y);
    const aImg = captureRect(E.doc.image, r.x, r.y, r.w, r.h), aMask = captureRect(E.doc.mask, r.x, r.y, r.w, r.h);
    const put = (tgt, c) => { const x = E.ctx(tgt); x.save(); x.globalCompositeOperation = 'copy'; x.drawImage(c, r.x, r.y); x.restore(); };
    E.pushCustom(() => { put('image', bImg); put('mask', bMask); E.maskChanged(); }, () => { put('image', aImg); put('mask', aMask); E.maskChanged(); }, 'Paint + mask');
    E.maskChanged();
  } else {
    E.pushRect(target, r, bImg, target === 'mask' ? 'Mask stroke' : p.name);
    if (target === 'mask') E.maskChanged();
  }
  s.ctx.clearRect(0, 0, s.canvas.width, s.canvas.height);
  E.emit('changed');
}

// ------------------------------------------------------------------ fill / picker

function pickColor(pt) {
  const x = clamp(Math.round(pt.x), 0, E.doc.w - 1), y = clamp(Math.round(pt.y), 0, E.doc.h - 1);
  const d = E.doc.image.getContext('2d', { willReadFrequently: true }).getImageData(x, y, 1, 1).data;
  if (d[3] < 5) return;
  setFg(rgbToHex(d[0], d[1], d[2]));
}

function floodFill(pt) {
  const p = preset();
  const W = E.doc.w, H = E.doc.h;
  const sx = clamp(Math.round(pt.x), 0, W - 1), sy = clamp(Math.round(pt.y), 0, H - 1);
  const data = E.doc.image.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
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
  const target = brushState.target;
  const out = makeCanvas(rw, rh), ox = out.getContext('2d');
  const img = ox.createImageData(rw, rh);
  const { r: fr, g: fg, b: fb } = target === 'mask' ? { r: 255, g: 255, b: 255 } : hexToRgb(brushState.fg);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    if (!mask[(y + minY) * W + x + minX]) continue;
    const i = (y * rw + x) * 4;
    img.data[i] = fr; img.data[i + 1] = fg; img.data[i + 2] = fb; img.data[i + 3] = 255;
  }
  ox.putImageData(img, 0, 0);
  const commit = E.beginEdit(target, { x: minX, y: minY, w: rw, h: rh });
  const ctx = E.ctx(target);
  ctx.save(); ctx.globalAlpha = p.opacity ?? 1; ctx.drawImage(out, minX, minY); ctx.restore();
  commit(target === 'mask' ? 'Mask fill' : 'Fill');
  E.emit('changed');
}

// ------------------------------------------------------------------ tool definition

export const brushTool = {
  id: 'brush', icon: '🖌️', label: 'Brush', key: 'B', cursor: 'none', sepAfter: true, allowMouse: false,
  help: 'Pen pressure, pen eraser end, Shift+click for straight lines, Alt to pick a colour, [ ] size, 1–7 presets, X swap colours, D reset colours, Q paint image / mask.',
  init(e) { E = e; },
  activate() {},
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
  onCancel() { if (stroke?.smudge && stroke.before) { const x = E.ctx('image'); x.save(); x.globalCompositeOperation = 'copy'; x.drawImage(stroke.before, 0, 0); x.restore(); } stroke = null; strokeCanvas?.getContext('2d').clearRect(0, 0, strokeCanvas.width, strokeCanvas.height); },
  previewImage() {
    if (!stroke || stroke.smudge || brushState.target !== 'image' || !isAlphaErase(stroke.preset, stroke.eraseByPen)) return null;
    const s = getScratch(), x = s.getContext('2d');
    x.globalCompositeOperation = 'copy'; x.globalAlpha = 1; x.drawImage(E.doc.image, 0, 0);
    x.globalCompositeOperation = 'destination-out'; x.globalAlpha = stroke.preset.opacity ?? 1; x.drawImage(stroke.canvas, 0, 0);
    x.globalCompositeOperation = 'source-over'; x.globalAlpha = 1;
    return s;
  },
  drawAboveImage(ctx) {
    if (!stroke || stroke.smudge || brushState.target !== 'image' || isAlphaErase(stroke.preset, stroke.eraseByPen)) return;
    ctx.save();
    ctx.globalAlpha = stroke.preset.opacity ?? 1;
    if (stroke.preset.kind !== 'eraser' && !stroke.eraseByPen) ctx.globalCompositeOperation = stroke.preset.blend || 'source-over';
    ctx.drawImage(stroke.canvas, 0, 0);
    ctx.restore();
  },
  previewMask() {
    const auto = stroke && brushState.target === 'image' && brushState.autoMask && !(stroke.preset.kind === 'eraser' || stroke.eraseByPen);
    if (!stroke || stroke.smudge || (brushState.target !== 'mask' && !auto)) return null;
    const s = getScratch(), x = s.getContext('2d');
    x.globalCompositeOperation = 'copy'; x.globalAlpha = 1; x.drawImage(E.doc.mask, 0, 0);
    x.globalCompositeOperation = isAlphaErase(stroke.preset, stroke.eraseByPen) && !auto ? 'destination-out' : 'source-over';
    x.globalAlpha = auto ? 1 : (stroke.preset.opacity ?? 1);
    x.drawImage(stroke.canvas, 0, 0);
    x.globalCompositeOperation = 'source-in'; x.globalAlpha = 1; x.fillStyle = E.maskView.color; x.fillRect(0, 0, s.width, s.height);
    x.globalCompositeOperation = 'source-over';
    return s;
  },
  drawScreen(ctx) {
    if (!hover) return;
    const p = preset();
    const s = E.toScreen(hover.x, hover.y), r = viewRect();
    const cx = s.x - r.left, cy = s.y - r.top;
    ctx.save();
    if (p.kind === 'fill' || p.kind === 'picker' || E.keys.alt) {
      ctx.strokeStyle = '#000'; ctx.lineWidth = 3; cross(ctx, cx, cy); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; cross(ctx, cx, cy);
    } else {
      const rad = Math.max(1.5, (p.size * E.view.zoom) / 2);
      ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.lineWidth = 2.5; ctx.stroke();
      ctx.strokeStyle = brushState.target === 'mask' ? E.maskView.color : '#fff'; ctx.lineWidth = 1.2; ctx.stroke();
    }
    ctx.restore();
  },
  statusText() { return brushState.target === 'mask' ? 'painting MASK (Q)' : (brushState.autoMask ? 'painting image + mask' : 'painting image (Q = mask)'); },
  onKey(e) {
    const k = e.key;
    if (/^[1-7]$/.test(k)) { selectPreset(ORDER[+k - 1]); return true; }
    if (k === '[' || k === ']') { stepSize(k === ']' ? 1 : -1); return true; }
    const l = k.toLowerCase();
    if (l === 'x') { [brushState.fg, brushState.bg] = [brushState.bg, brushState.fg]; save(); E.refreshPanel(); return true; }
    if (l === 'd') { brushState.fg = '#000000'; brushState.bg = '#ffffff'; save(); E.refreshPanel(); return true; }
    if (l === 'e') { selectPreset('eraser'); return true; }
    if (l === 'g') { selectPreset('fill'); return true; }
    if (l === 'i') { selectPreset('picker'); return true; }
    if (l === 'b') { selectPreset(brushState.lastBrush); return true; }
    if (k === 'Alt') { E.requestDraw(); return true; }
    return false;
  },
  onKeyUp() { E.requestDraw(); },
  panel(el) { buildPanel(el); },
};

function viewRect() { return document.querySelector('.ed-view canvas.view').getBoundingClientRect(); }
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

function buildPanel(el) {
  const p = preset();
  const targetSeg = seg([['image', '🖼️ Image'], ['mask', '🎭 Mask']], brushState.target, (v) => { brushState.target = v; E.refreshPanel(); E.requestDraw(); }, '.block');
  targetSeg.title = 'What the brush paints (Q)';
  el.append(h('div.card.col', h('div.label', 'Paint on'), targetSeg,
    brushState.target === 'image' ? switchEl('Also add strokes to the mask', brushState.autoMask, (v) => { brushState.autoMask = v; save(); }, 'Paint and mark the area for inpainting in one stroke') : h('p.small.muted', 'White = area NovelAI regenerates. Eraser removes mask. Fill masks a colour region of the image.')));
  const grid = h('div.tool-grid');
  ORDER.forEach((id, i) => {
    const q = brushState.presets[id];
    grid.append(h('button.btn' + (id === brushState.active ? '.on' : ''), { title: `${q.name} (${i + 1})`, on: { click: () => selectPreset(id) } }, h('span', { style: { fontSize: '17px' } }, q.icon), h('span', q.name.split(' ')[0])));
  });
  el.append(grid);
  const box = h('div.col');
  if (p.size != null) {
    const max = sizeMax(p);
    const toS = (s) => Math.round(Math.sqrt(Math.max(0, (s - 1) / (max - 1))) * 1000);
    const fromS = (v) => Math.max(1, Math.round(1 + (max - 1) * (v / 1000) ** 2));
    const num = h('input.field.num', { type: 'number', min: 1, max, value: p.size });
    const rng = h('input', { type: 'range', min: 0, max: 1000, value: toS(p.size) });
    rng.addEventListener('input', () => { p.size = fromS(+rng.value); num.value = p.size; save(); E.requestDraw(); });
    num.addEventListener('change', () => { p.size = clamp(+num.value || 1, 1, max); rng.value = toS(p.size); save(); });
    box.append(h('div.slider', h('span.lbl', 'Size'), rng, num),
      h('div.row.wrap', [2, 5, 10, 20, 40, 80, 150].filter((s) => s <= max).map((s) => h('button.chip' + (p.size === s ? '.on' : ''), { on: { click: () => { p.size = s; save(); E.refreshPanel(); } } }, s))));
  }
  if (p.opacity != null) box.append(slider('Opacity', 0.05, 1, 0.01, p.opacity, (v) => { p.opacity = v; save(); }));
  if (p.kind === 'eraser') box.append(h('div.row', h('span.small.muted', 'Erase'), seg([['alpha', 'To transparent'], ['bg', 'Paint background colour']], p.eraseMode, (v) => { p.eraseMode = v; save(); })));
  if (p.kind === 'fill') {
    box.append(slider('Tolerance', 0, 120, 1, p.tolerance, (v) => { p.tolerance = v; save(); }),
      slider('Edge grow', 0, 3, 1, p.grow, (v) => { p.grow = v; save(); }, { title: 'Grow the fill under line-art edges to avoid halos' }),
      switchEl('Connected area only', p.contiguous, (v) => { p.contiguous = v; save(); }));
  }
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

// ------------------------------------------------------------------ colour UI (swatches, HSV picker, recent, palette)

export function colorSection() {
  const hex = h('input.field', { value: brushState.fg, style: { width: '96px', fontFamily: 'var(--mono)' } });
  hex.addEventListener('change', () => { if (/^#?[0-9a-f]{6}$/i.test(hex.value)) { setFg('#' + hex.value.replace('#', '')); redraw(); } });
  const fg = h('div.fg', { title: 'Foreground', style: { background: brushState.fg } });
  const bg = h('div.bg', { title: 'Background (click to swap, X)', style: { background: brushState.bg }, on: { click: () => { [brushState.fg, brushState.bg] = [brushState.bg, brushState.fg]; save(); redraw(); } } });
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
  const fromHsv = () => { const c = hsvToRgb(hsv.h, hsv.s, hsv.v); brushState.fg = rgbToHex(c.r, c.g, c.b); fg.style.background = brushState.fg; hex.value = brushState.fg; drawSv(); drawHue(); };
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
