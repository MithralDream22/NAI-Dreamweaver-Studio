// Inpaint mask: its own tool (hard pen / eraser) and a NovelAI-style display (colour, opacity, border,
// pattern) kept in a popover so it doesn't clutter the workspace. White in the mask = area NovelAI redraws;
// it is sent quantised to the 8×8 latent grid ("Show 8px blocks" previews exactly that).

import { h, clamp, makeCanvas, lsGet, lsSet, popover } from '../util.js';
import { seg, slider, switchEl } from '../ui/widgets.js';
import * as gen from '../generate.js';
import { clampRect, captureRect, drawOutline, outlineCursor } from './editor.js';
import { hasSelection, selectionCanvas } from './select.js';
import { areaTool, areaControls, areaOf } from './area.js';
import { notchedSize } from './sizeSlider.js';
import * as hotkeys from '../hotkeys.js';

let E = null;

// ------------------------------------------------------------------ display

export const MASK_COLORS = ['#ffffff', '#1a1a1a', '#ff4d6d', '#ff9f43', '#ffd93d', '#6bdb77', '#3ddbd9', '#4d8bff', '#a66bff', '#ff6bd6'];
export const MASK_PATTERNS = [
  ['solid', 'Solid'], ['diagonal', 'Diagonal lines'], ['crosshatch', 'Crosshatch'], ['dots', 'Dots'],
  ['grid', 'Grid'], ['checker', 'Checkerboard'], ['hearts', 'Hearts'],
];
const KEY = 'ndws.maskView.v2';
const view = Object.assign({ show: true, color: '#ff4d6d', opacity: 0.5, border: true, pattern: 'solid', blocks: false }, lsGet(KEY, {}));
const saveView = () => lsSet(KEY, view);

/** Draw a pattern tile (s×s) in colour col. Used for the overlay and for the pattern icons. */
function drawTile(x, id, col, s) {
  x.clearRect(0, 0, s, s);
  x.fillStyle = col; x.strokeStyle = col;
  const k = s / 16;
  switch (id) {
    case 'solid': x.fillRect(0, 0, s, s); break;
    case 'diagonal':
      x.lineWidth = 3 * k; x.beginPath();
      for (let o = -s; o <= s; o += s / 2) { x.moveTo(o, s); x.lineTo(o + s, 0); }
      x.stroke(); break;
    case 'crosshatch':
      x.lineWidth = 2.2 * k; x.beginPath();
      for (let o = -s; o <= s; o += s / 2) { x.moveTo(o, s); x.lineTo(o + s, 0); x.moveTo(o, 0); x.lineTo(o + s, s); }
      x.stroke(); break;
    case 'dots':
      x.beginPath(); x.arc(s / 4, s / 4, 2.6 * k, 0, Math.PI * 2); x.arc((3 * s) / 4, (3 * s) / 4, 2.6 * k, 0, Math.PI * 2); x.fill(); break;
    case 'grid':
      x.fillRect(0, 0, s, 2 * k); x.fillRect(0, 0, 2 * k, s); break;
    case 'checker':
      x.fillRect(0, 0, s / 2, s / 2); x.fillRect(s / 2, s / 2, s / 2, s / 2); break;
    case 'hearts': {
      const heart = (cx, cy, r) => {
        x.beginPath();
        x.moveTo(cx, cy + r * 0.9);
        x.bezierCurveTo(cx - r * 1.4, cy - r * 0.1, cx - r * 0.7, cy - r * 1.2, cx, cy - r * 0.45);
        x.bezierCurveTo(cx + r * 0.7, cy - r * 1.2, cx + r * 1.4, cy - r * 0.1, cx, cy + r * 0.9);
        x.fill();
      };
      heart(s / 4, s / 4 + k, 3.4 * k); heart((3 * s) / 4, (3 * s) / 4 + k, 3.4 * k);
      break;
    }
  }
}
let tileCache = null;
function patternCanvas() {
  const key = view.pattern + view.color;
  if (tileCache?.key === key) return tileCache.c;
  const c = makeCanvas(16, 16);
  drawTile(c.getContext('2d'), view.pattern, view.color, 16);
  tileCache = { key, c };
  return c;
}

let cache = null;   // { tint, border, bw }
let work = null;
function workCanvas(i) {
  work ||= [];
  if (!work[i] || work[i].width !== E.doc.w || work[i].height !== E.doc.h) work[i] = makeCanvas(E.doc.w, E.doc.h);
  return work[i];
}
function render(src) {
  const W = E.doc.w, H = E.doc.h;
  let m = src;
  if (view.blocks) m = gen.encodeMaskAlpha(src, W, H);
  const tint = workCanvas(0), tx = tint.getContext('2d');
  tx.globalCompositeOperation = 'copy';
  tx.fillStyle = tx.createPattern(patternCanvas(), 'repeat');
  tx.fillRect(0, 0, W, H);
  tx.globalCompositeOperation = 'destination-in';
  tx.drawImage(m, 0, 0);
  tx.globalCompositeOperation = 'source-over';
  let border = null;
  const bw = clamp(Math.round(1.6 / E.view.zoom), 1, 8);
  if (view.border) {
    border = workCanvas(1);
    const bx = border.getContext('2d');
    bx.globalCompositeOperation = 'copy';
    bx.drawImage(m, 0, 0);
    bx.globalCompositeOperation = 'source-over';
    for (let a = 0; a < 8; a++) bx.drawImage(m, Math.round(Math.cos((a * Math.PI) / 4) * bw), Math.round(Math.sin((a * Math.PI) / 4) * bw));
    bx.globalCompositeOperation = 'source-in'; bx.fillStyle = view.color; bx.fillRect(0, 0, W, H);
    bx.globalCompositeOperation = 'destination-out'; bx.drawImage(m, 0, 0);
    bx.globalCompositeOperation = 'source-over';
  }
  return { tint, border, bw };
}

export const maskDisplay = {
  view,
  visible: () => view.show || E?.tool?.id === 'mask',
  toggle() { view.show = !view.show; saveView(); E.requestDraw(); },
  invalidate() { cache = null; },
  draw(ctx, override) {
    if (!E?.doc) return;
    const bw = clamp(Math.round(1.6 / E.view.zoom), 1, 8);
    const c = override ? render(override) : (cache && (!view.border || cache.bw === bw) ? cache : (cache = render(E.doc.mask)));
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = view.opacity;
    ctx.drawImage(c.tint, 0, 0);
    if (c.border) { ctx.globalAlpha = Math.min(1, view.opacity + 0.45); ctx.drawImage(c.border, 0, 0); }
    ctx.restore();
    if (override) cache = null;
  },
};

/** NAI-style mask display settings (lives in a popover). */
function displaySettings() {
  const el = h('div.mask-pop.col');
  const redraw = () => { cache = null; tileCache = null; saveView(); E.requestDraw(); fill(); };
  const fill = () => {
    el.replaceChildren(
      h('div.label', 'Mask colour'),
      h('div.mask-colors', MASK_COLORS.map((c) => h('button.mask-sw' + (c === view.color ? '.on' : ''), { title: c, style: { background: c }, on: { click: () => { view.color = c; redraw(); } } }))),
      h('div.row', h('span.label.grow', 'Mask opacity'), h('b.small', Math.round(view.opacity * 100) + '%')),
      (() => { const r = h('input', { type: 'range', min: 10, max: 100, step: 5, value: Math.round(view.opacity * 100) }); r.addEventListener('input', () => { view.opacity = +r.value / 100; saveView(); E.requestDraw(); el.querySelector('.row b').textContent = r.value + '%'; }); return r; })(),
      switchEl('Border', view.border, (v) => { view.border = v; redraw(); }, 'Outline the masked area so it stays visible on busy images'),
      h('div.label', 'Mask pattern'),
      h('div.mask-patterns', MASK_PATTERNS.map(([id, name]) => {
        const c = h('canvas', { width: 28, height: 28 });
        drawTile(c.getContext('2d'), id, getComputedStyle(document.body).getPropertyValue('--text') || '#fff', 28);
        return h('button.mask-pat' + (id === view.pattern ? '.on' : ''), { title: name, on: { click: () => { view.pattern = id; redraw(); } } }, c);
      })),
      switchEl('Show 8px blocks', view.blocks, (v) => { view.blocks = v; redraw(); }, 'Preview the mask exactly as NovelAI receives it (snapped to the 8×8 pixel grid)'),
      switchEl('Show mask with other tools (H)', view.show, (v) => { view.show = v; redraw(); }));
  };
  fill();
  return el;
}
export function maskDisplayButton(label = '🎨 Display ▾') {
  const b = h('button.btn.small', { title: 'Mask colour, opacity, border and pattern' }, label);
  b.addEventListener('click', () => { if (b.classList.contains('open')) document.querySelector('.popover')?._close?.(); else popover(b, displaySettings()); });
  return b;
}

// ------------------------------------------------------------------ operations

export function maskOp(op) {
  const commit = E.beginEdit('mask');
  const ctx = E.doc.mask.getContext('2d');
  const W = E.doc.w, H = E.doc.h;
  ctx.save();
  if (op === 'clear') ctx.clearRect(0, 0, W, H);
  else if (op === 'all') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); }
  else if (op === 'invert') {
    const inv = makeCanvas(W, H), ix = inv.getContext('2d');
    ix.fillStyle = '#fff'; ix.fillRect(0, 0, W, H);
    ix.globalCompositeOperation = 'destination-out'; ix.drawImage(E.doc.mask, 0, 0);
    ctx.globalCompositeOperation = 'copy'; ctx.drawImage(inv, 0, 0);
  } else if (op === 'fromSelection' || op === 'subtractSelection') {
    const sel = selectionCanvas();
    if (sel) {
      const t = makeCanvas(W, H), tx = t.getContext('2d');
      tx.drawImage(sel, 0, 0);
      tx.globalCompositeOperation = 'source-in'; tx.fillStyle = '#fff'; tx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = op === 'fromSelection' ? 'source-over' : 'destination-out';
      ctx.drawImage(t, 0, 0);
    }
  } else if (op === 'fromLayer') {
    // everything visible on the active layer becomes mask (handy for "redraw exactly this object")
    const L = E.active();
    if (L) {
      const t = makeCanvas(W, H), tx = t.getContext('2d');
      E.drawLayer(tx, L);
      tx.globalCompositeOperation = 'source-in'; tx.fillStyle = '#fff'; tx.fillRect(0, 0, W, H);
      ctx.drawImage(t, 0, 0);
    }
  } else if (op === 'grow' || op === 'shrink') {
    const src = captureRect(E.doc.mask, 0, 0, W, H);
    const r = 8;
    if (op === 'grow') { for (let a = 0; a < 16; a++) ctx.drawImage(src, Math.cos((a * Math.PI) / 8) * r, Math.sin((a * Math.PI) / 8) * r); }
    else {
      const inv = makeCanvas(W, H), ix = inv.getContext('2d');
      ix.fillStyle = '#fff'; ix.fillRect(0, 0, W, H);
      ix.globalCompositeOperation = 'destination-out'; ix.drawImage(src, 0, 0);
      ctx.globalCompositeOperation = 'destination-out';
      for (let a = 0; a < 16; a++) ctx.drawImage(inv, Math.cos((a * Math.PI) / 8) * r, Math.sin((a * Math.PI) / 8) * r);
    }
  }
  ctx.restore();
  commit({ clear: 'Clear mask', all: 'Mask everything', invert: 'Invert mask', fromSelection: 'Selection → mask', subtractSelection: 'Selection − mask', fromLayer: 'Layer → mask', grow: 'Grow mask', shrink: 'Shrink mask' }[op] || 'Mask');
  E.refreshPanel();
}

// ------------------------------------------------------------------ tool

const TKEY = 'ndws.maskTool.v1';
const ts = Object.assign({ mode: 'pen', size: 48, snap: true, square: false }, lsGet(TKEY, {}));
const saveTs = () => lsSet(TKEY, ts);
let stroke = null, hover = null, strokeCv = null, previewCv = null;

function strokeCanvas() {
  if (!strokeCv || strokeCv.width !== E.doc.w || strokeCv.height !== E.doc.h) strokeCv = makeCanvas(E.doc.w, E.doc.h);
  return strokeCv;
}
function seg2(x, a, b, w) {
  x.lineWidth = w; x.lineCap = 'round'; x.lineJoin = 'round';
  x.beginPath(); x.moveTo(a.x, a.y); x.lineTo(b.x + 0.01, b.y); x.stroke();
}
function grow(b, p, r) {
  b.x0 = Math.min(b.x0, p.x - r); b.y0 = Math.min(b.y0, p.y - r); b.x1 = Math.max(b.x1, p.x + r); b.y1 = Math.max(b.y1, p.y + r);
}
function setMode(m) { ts.mode = m; saveTs(); E.refreshPanel(); E.syncCursor?.(); E.requestDraw(); }
export const MASK_SIZES = [25, 50, 100, 150, 200, 250];
function setSize(v) { ts.size = clamp(Math.round(v), 1, 400); saveTs(); E.refreshOptions(); E.refreshNode?.(); E.requestDraw(); }
/** Size slider that stops only at the presets. */
const sizeSlider = () => notchedSize({ presets: MASK_SIZES, get: () => ts.size, max: 400, title: 'Mask brush size ([ and ], 1–6)',
  set: (v, final) => { ts.size = v; saveTs(); E.requestDraw(); if (final) { E.refreshOptions(); } } });
/** Editing the generation area (🎯 Focus / 🧵 Re-Stitch box) is part of the mask tool. */
export const areaEditing = () => E?.tool?.id === 'mask' && ts.mode === 'area';
export function editArea() { if (E.tool?.id !== 'mask') E.setTool('mask'); setMode('area'); }
function stepSize(dir) {
  if (ts.snap && ts.mode !== 'area') { ts.size = clamp((Math.max(1, Math.round(ts.size / B)) + dir) * B, B, 400); saveTs(); E.refreshOptions(); E.requestDraw(); return; }   // one block at a time
  const f = ts.size < 10 ? 1 : ts.size < 40 ? 2 : 5;
  ts.size = clamp(ts.size + dir * f, 1, 400); saveTs(); E.refreshOptions(); E.requestDraw();
}

/** Is the 8×8 block preview on? Brush hovers follow it too. */
export const blocksView = () => !!view.blocks;

const B = 8;
/**
 * The brush is a fixed pattern of whole 8×8 blocks, like NovelAI's mask brush: its size is a number of
 * blocks across, and it jumps from block to block instead of sliding a circle under the grid,
 * so it always has the same shape. Odd sizes sit on the block under the pointer, even sizes on the nearest grid corner.
 */
const fpCache = new Map();
function footprint(size, square) {
  const n = Math.max(1, Math.round(size / B)), key = n + (square ? 's' : 'r');
  if (fpCache.has(key)) return fpCache.get(key);
  const offs = [], lo = -Math.floor(n / 2), r2 = (n / 2) ** 2;
  for (let dj = lo; dj < lo + n; dj++) for (let di = lo; di < lo + n; di++) {
    // centre of block (di, dj) relative to the brush centre, in blocks
    const cx = n % 2 ? di : di + 0.5, cy = n % 2 ? dj : dj + 0.5;
    if (square || n <= 2 || cx * cx + cy * cy <= r2) offs.push([di, dj]);
  }
  const fp = { n, offs }; fpCache.set(key, fp); return fp;
}
/** The block the brush is anchored to at (x, y). */
function anchor(x, y, n) { return n % 2 ? [Math.floor(x / B), Math.floor(y / B)] : [Math.round(x / B), Math.round(y / B)]; }
function blocksAt(x, y, size, square = false, out = new Set()) {
  const W = E.doc?.w ?? Infinity, H = E.doc?.h ?? Infinity, { n, offs } = footprint(size, square), [ai, aj] = anchor(x, y, n);
  const mi = Math.ceil(W / B), mj = Math.ceil(H / B);
  for (const [di, dj] of offs) { const i = ai + di, j = aj + dj; if (i >= 0 && j >= 0 && i < mi && j < mj) out.add(i + ',' + j); }
  return out;
}
/** Fill the blocks a brush covers going from a to b (block-snapped stroke). */
function blockSeg(x, a, b, size, square) {
  const d = Math.hypot(b.x - a.x, b.y - a.y), n = Math.max(1, Math.ceil(d / 4));
  const on = new Set();
  for (let k = 0; k <= n; k++) blocksAt(a.x + ((b.x - a.x) * k) / n, a.y + ((b.y - a.y) * k) / n, size, square, on);
  for (const key of on) { const [i, j] = key.split(',').map(Number); x.fillRect(i * B, j * B, B, B); }
}
/** Outline of the mask brush's fixed block pattern at (x, y). */
function drawFootprintCursor(ctx, x, y, size, color, dashed, square) {
  const on = blocksAt(x, y, size, square);
  if (!on.size) return;
  const rect = E.viewRect();
  const pt = (ix, iy) => { const p = E.toScreen(ix, iy); return [p.x - rect.left, p.y - rect.top]; };
  ctx.save(); ctx.beginPath();
  for (const k of on) {
    const [i, j] = k.split(',').map(Number), X = i * B, Y = j * B;
    const edge = (ax, ay, bx, by) => { const a = pt(ax, ay), b = pt(bx, by); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); };
    if (!on.has(i + ',' + (j - 1))) edge(X, Y, X + B, Y);
    if (!on.has(i + ',' + (j + 1))) edge(X, Y + B, X + B, Y + B);
    if (!on.has((i - 1) + ',' + j)) edge(X, Y, X, Y + B);
    if (!on.has((i + 1) + ',' + j)) edge(X + B, Y, X + B, Y + B);
  }
  ctx.strokeStyle = 'rgba(0,0,0,.75)'; ctx.lineWidth = 3; ctx.stroke();
  ctx.strokeStyle = color; ctx.lineWidth = 1.5;
  if (dashed) ctx.setLineDash([4, 3]);
  ctx.stroke(); ctx.restore();
}
/** One stroke step: 8 px blocks (default, as NovelAI receives the mask) or a smooth round pen. */
function paintSeg(x, a, b) {
  if (ts.snap) blockSeg(x, a, b, ts.size, ts.square);
  else seg2(x, a, b, ts.size);
}
/**
 * Outline of the 8×8 blocks a round brush of `size` at image point (x, y) would switch on —
 * any touched block counts, as when NovelAI receives the mask.
 */
export function drawBlockCursor(ctx, E, x, y, size, color, dashed = false, square = false) {
  const r = Math.max(0.5, size / 2), B = 8;
  const W = E.doc?.w ?? Infinity, H = E.doc?.h ?? Infinity;
  const c0 = Math.max(0, Math.floor((x - r) / B)), c1 = Math.min(Math.ceil(W / B) - 1, Math.floor((x + r) / B));
  const r0 = Math.max(0, Math.floor((y - r) / B)), r1 = Math.min(Math.ceil(H / B) - 1, Math.floor((y + r) / B));
  if (c1 < c0 || r1 < r0) return;
  const on = new Set();
  for (let j = r0; j <= r1; j++) for (let i = c0; i <= c1; i++) {
    if (square) { on.add(i + ',' + j); continue; }
    const nx = clamp(x, i * B, i * B + B), ny = clamp(y, j * B, j * B + B);   // nearest point of the block
    if ((nx - x) ** 2 + (ny - y) ** 2 < r * r) on.add(i + ',' + j);
  }
  if (!on.size) on.add(Math.floor(x / B) + ',' + Math.floor(y / B));
  const rect = E.viewRect();
  const pt = (ix, iy) => { const p = E.toScreen(ix, iy); return [p.x - rect.left, p.y - rect.top]; };
  ctx.save();
  ctx.beginPath();
  for (const k of on) {
    const [i, j] = k.split(',').map(Number), X = i * B, Y = j * B;
    const edge = (ax, ay, bx, by) => { const a = pt(ax, ay), b = pt(bx, by); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); };
    if (!on.has(i + ',' + (j - 1))) edge(X, Y, X + B, Y);
    if (!on.has(i + ',' + (j + 1))) edge(X, Y + B, X + B, Y + B);
    if (!on.has((i - 1) + ',' + j)) edge(X, Y, X, Y + B);
    if (!on.has((i + 1) + ',' + j)) edge(X + B, Y, X + B, Y + B);
  }
  ctx.strokeStyle = 'rgba(0,0,0,.75)'; ctx.lineWidth = 3; ctx.stroke();
  ctx.strokeStyle = color; ctx.lineWidth = 1.5;
  if (dashed) ctx.setLineDash([4, 3]);
  ctx.stroke();
  // faint centre ring so the actual brush stays visible
  const s = pt(x, y);
  ctx.setLineDash([]); ctx.globalAlpha = 0.45; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(s[0], s[1], Math.max(1.5, r * E.view.zoom), 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

export const maskTool = {
  id: 'mask', icon: '🎭', label: 'Inpaint mask', short: 'Mask', key: 'Q', cursor: () => (ts.mode === 'area' ? 'crosshair' : view.blocks || ts.snap ? 'crosshair' : outlineCursor(ts.size)),
  get help() { const k = hotkeys.keyText; return `Paint the area NovelAI should redraw. ${k('mask.toggle')} or ${k('eraser')} switches pen ⇄ eraser, ${k('sizeDown')} / ${k('sizeUp')} size, Shift+click for straight lines, the pen's eraser end erases. ${k('maskView')} shows the mask with other tools; ${k('tool.mask')} goes back to the previous tool. All keys: Settings → Hotkeys.`; },
  init(e) { E = e; E.editArea = editArea; E.areaEditing = areaEditing; E.on('mask', () => { if (E.tool?.id === 'mask' && !stroke) E.refreshPanel(); }); },
  onDown(pos, ev) {
    if (ts.mode === 'area') { areaTool.onDown(pos, ev); return; }
    const byPen = ev.pointerType === 'pen' && (ev.button === 5 || (ev.buttons & 32) !== 0);
    const erase = ts.mode === 'eraser' || byPen;
    const c = strokeCanvas(), x = c.getContext('2d');
    x.clearRect(0, 0, c.width, c.height);
    x.strokeStyle = '#fff'; x.fillStyle = '#fff';
    const r = ts.size / 2;
    const b = { x0: pos.x - r, y0: pos.y - r, x1: pos.x + r, y1: pos.y + r };
    const from = E.keys.shift && stroke === null && maskTool._last ? maskTool._last : pos;
    if (from !== pos) grow(b, from, r);
    paintSeg(x, from, pos);
    stroke = { erase, last: pos, b };
    maskTool._last = pos;
  },
  onMove(pos, ev) {
    hover = pos;
    if (ts.mode === 'area') { areaTool.onMove(pos, ev); return; }
    if (!stroke) return;
    const x = strokeCanvas().getContext('2d');
    paintSeg(x, stroke.last, pos);
    grow(stroke.b, pos, ts.size / 2 + B);
    stroke.last = pos;
    maskTool._last = pos;
  },
  onHover(pos) { hover = pos; if (ts.mode === 'area') areaTool.onHover(pos); },
  onLeave() { hover = null; },
  onUp(pos, ev) {
    if (ts.mode === 'area') { areaTool.onUp(pos, ev); return; }
    const s = stroke;
    stroke = null;
    if (!s) return;
    const r = clampRect(s.b.x0 - B - 2, s.b.y0 - B - 2, s.b.x1 - s.b.x0 + 2 * B + 4, s.b.y1 - s.b.y0 + 2 * B + 4);
    if (!r) return;
    const commit = E.beginEdit('mask', r);
    const ctx = E.doc.mask.getContext('2d');
    ctx.save();
    ctx.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over';
    ctx.drawImage(strokeCv, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    ctx.restore();
    strokeCv.getContext('2d').clearRect(0, 0, strokeCv.width, strokeCv.height);
    commit(s.erase ? 'Erase mask' : 'Mask stroke');
  },
  onCancel() { stroke = null; strokeCv?.getContext('2d').clearRect(0, 0, strokeCv.width, strokeCv.height); },
  previewMask() {
    if (!stroke) return null;
    if (!previewCv || previewCv.width !== E.doc.w || previewCv.height !== E.doc.h) previewCv = makeCanvas(E.doc.w, E.doc.h);
    const x = previewCv.getContext('2d');
    x.globalCompositeOperation = 'copy'; x.drawImage(E.doc.mask, 0, 0);
    x.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
    x.drawImage(strokeCv, 0, 0);
    x.globalCompositeOperation = 'source-over';
    return previewCv;
  },
  drawScreen(ctx) {
    if (!hover || ts.mode === 'area') return;
    if (ts.snap) { drawFootprintCursor(ctx, hover.x, hover.y, ts.size, view.color, ts.mode === 'eraser', ts.square); return; }
    if (view.blocks) { drawBlockCursor(ctx, E, hover.x, hover.y, ts.size, view.color, ts.mode === 'eraser'); return; }
    drawOutline(ctx, hover.x, hover.y, ts.size, view.color, ts.mode === 'eraser');
  },
  statusText() { return `${ts.mode === 'eraser' ? 'mask eraser' : 'mask pen'} (${hotkeys.keyText('mask.toggle')})`; },
  onKey(e) {
    if (e.ctrlKey || e.metaKey) return false;   // Ctrl shortcuts belong to the editor
    // the mask's keys are rebindable hotkeys (registered below); only the area box keys stay here
    if (ts.mode === 'area' && areaTool.onKey(e)) return true;
    return false;
  },
  options(el) {
    el.append(
      seg([['pen', '✏️ Pen'], ['eraser', '🧽 Eraser'], ['area', '🎯 Area']], ts.mode, setMode),
      h('kbd', { title: 'X: pen ⇄ eraser · A: edit the generation area' }, 'X'),
      maskDisplayButton('🎨 Display ▾'));
    if (ts.mode !== 'area') el.append(sizeSlider(), snapSwitches());
    el.append(
      h('button.btn.small', { title: 'Invert mask (Shift+I)', on: { click: () => maskOp('invert') } }, '⇆ Invert'),
      h('button.btn.small', { title: 'Mask everything', on: { click: () => maskOp('all') } }, '■ All'),
      h('button.btn.small.danger', { title: 'Clear mask (Delete)', on: { click: () => maskOp('clear') } }, '✕ Clear'));
  },
  /** Small floating settings at the top left of the canvas. */
  node(el) {
    if (ts.mode === 'area') { el.append(h('span.small', '🎯 Drag the generation area'), h('button.btn.small', { on: { click: () => setMode('pen') } }, '✏️ Back to mask')); return; }
    el.append(h('button.node-ic', { title: `${ts.mode === 'eraser' ? 'Eraser — click for the pen' : 'Pen — click for the eraser'} (${hotkeys.keyText('mask.toggle')})`, on: { click: () => setMode(ts.mode === 'eraser' ? 'pen' : 'eraser') } }, ts.mode === 'eraser' ? '🧽' : '✏️'), sizeSlider(), snapSwitches());
  },
  panel(el) {
    const has = gen.maskHasContent(E.doc.mask);
    // a linked copy of the sidebar's inpaint card (strength, colour correct, generation area, keep mask)
    el.append(E.canvasCardCopy());
    if (ts.mode === 'area' || areaOf(E.doc).mode !== 'whole') {
      const box = h('div.col');
      areaTool.panel(box);
      if (ts.mode !== 'area' && areaOf(E.doc).mode !== 'whole') box.prepend(h('button.btn.small', { title: 'Move / resize the area box on the canvas (A)', on: { click: () => setMode('area') } }, '✎ Edit area box'));
      el.append(box);
    }
    el.append(
      h('div.row', h('span.chip' + (has ? '.on' : ''), has ? '● Mask set — Generate inpaints' : '○ No mask — Generate does Img2Img')),
      h('div.btn-grid',
        h('button.btn.small', { on: { click: () => maskOp('grow') } }, '⊕ Grow 8px'),
        h('button.btn.small', { on: { click: () => maskOp('shrink') } }, '⊖ Shrink 8px'),
        h('button.btn.small', { disabled: !hasSelection(), title: 'Add the current selection to the mask', on: { click: () => maskOp('fromSelection') } }, '⬚ + Selection'),
        h('button.btn.small', { disabled: !hasSelection(), title: 'Remove the current selection from the mask', on: { click: () => maskOp('subtractSelection') } }, '⬚ − Selection'),
        h('button.btn.small', { title: 'Mask everything that is painted on the active layer', on: { click: () => maskOp('fromLayer') } }, '🗂 From layer')),
      h('p.small.muted', '8 px blocks: the pen fills whole 8×8 blocks, exactly what NovelAI receives (as on its website). Switch it off for a smooth pen; the mask is snapped to the grid when it is sent anyway. H shows the mask while other tools are active.'));
  },
};

/** "8 px blocks" and "Square" switches for the pen. */
function snapSwitches() {
  const set = (p) => { Object.assign(ts, p); saveTs(); E.refreshOptions(); E.refreshNode?.(); E.syncCursor?.(); E.requestDraw(); };
  return h('span.row.mask-snap',
    h('button.btn.small.toggle' + (ts.snap ? '.on' : ''), { title: 'Paint whole 8×8 blocks, the grid NovelAI reads the mask in (like its website)', 'aria-pressed': String(ts.snap), on: { click: () => set({ snap: !ts.snap }) } }, '▦ 8 px blocks'),
    ts.snap ? h('button.btn.small.toggle' + (ts.square ? '.on' : ''), { title: 'Square brush (round when off)', 'aria-pressed': String(ts.square), on: { click: () => set({ square: !ts.square }) } }, '■ Square') : null);
}

// ------------------------------------------------------------------ hotkeys (Settings → Hotkeys)
const onMask = (fn) => () => { if (E?.tool?.id !== 'mask') return false; fn(); };
hotkeys.on('mask.toggle', onMask(() => setMode(ts.mode === 'pen' ? 'eraser' : 'pen')));
hotkeys.on('mask.pen', onMask(() => setMode('pen')));
MASK_SIZES.forEach((v, i) => hotkeys.on(`mask.size${i + 1}`, onMask(() => setSize(v))));
hotkeys.on('mask.invert', onMask(() => maskOp('invert')));
hotkeys.on('mask.clear', onMask(() => maskOp('clear')));
export const maskKeys = { sizeDown: () => stepSize(-1), sizeUp: () => stepSize(1), eraser: () => setMode(ts.mode === 'eraser' ? 'pen' : 'eraser'), areaToggle: () => setMode(ts.mode === 'area' ? 'pen' : 'area'), mode: () => ts.mode };
