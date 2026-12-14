// Canvas editor: one workspace where you paint, select, add objects, draw the inpaint mask and
// generate (img2img / inpaint) without switching modes. Ports the NovelAI Creative Studio userscripts
// (Core, Brushworks, Layers, Text & Shapes, Recomposite, Motion & Impact FX) to a native canvas.

import { h, clear, toast, makeCanvas, cloneCanvas, clamp, isTyping, confirmDialog, downloadBlob, canvasToBlob, blobToCanvas, resizeCanvas, Emitter } from '../util.js';
import { state, events, setSettings, setGen, touchGen } from '../state.js';
import { modelByKey } from '../api/models.js';
import * as gen from '../generate.js';
import { slider, switchEl, seg } from '../ui/widgets.js';

import { brushTool, colorSection, brushState } from './brush.js';
import { selectTool, pasteFromClipboard } from './select.js';
import { layersTool } from './layers.js';
import { textTool, shapesTool } from './textshapes.js';
import { fxTool } from './fx.js';
import { recompTool, setSnapshot } from './recomposite.js';
import { guides, rulerTool } from './guides.js';
import { stampsTool } from './stamps.js';
import { openExtend } from './extend.js';

const MAX_UNDO = 40;

// ------------------------------------------------------------------ editor singleton

export const E = new Emitter();
let built = false;
let root, viewEl, viewCv, vctx, panelEl, hudEl, railEl, statusEl, bottomEl, titleEl;
let drawQueued = false;

Object.assign(E, {
  doc: null,                 // { w, h, image, mask, objects: [] }
  view: { zoom: 1, panX: 0, panY: 0 },
  tool: null,
  tools: {},
  undoStack: [], redoStack: [],
  maskView: { show: true, color: '#ff3d7f', opacity: 0.45 },
  floating: null,            // { obj, kind, onCommit, onDiscard, hud?: fn }
  sourceId: null, meta: null,
  overlays: [],              // functions(ctx) drawing in doc coords on top
});

// ------------------------------------------------------------------ document helpers

export function newDoc(canvas, mask = null) {
  const w = canvas.width, hh = canvas.height;
  const image = makeCanvas(w, hh);
  image.getContext('2d').drawImage(canvas, 0, 0);
  const m = makeCanvas(w, hh);
  if (mask) m.getContext('2d').drawImage(mask, 0, 0, w, hh);
  return { w, h: hh, image, mask: m, objects: [] };
}

E.ctx = (target = 'image') => E.doc[target].getContext('2d', { willReadFrequently: target === 'mask' });
E.requestDraw = () => {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
};
E.maskChanged = () => { maskTint = null; E.requestDraw(); E.emit('changed'); };
E.toDoc = (e) => {
  const r = viewCv.getBoundingClientRect();
  return { x: (e.clientX - r.left - E.view.panX) / E.view.zoom, y: (e.clientY - r.top - E.view.panY) / E.view.zoom };
};
E.toScreen = (x, y) => {
  const r = viewCv.getBoundingClientRect();
  return { x: r.left + E.view.panX + x * E.view.zoom, y: r.top + E.view.panY + y * E.view.zoom };
};
E.status = (t) => { statusEl.textContent = t || ''; };
E.refreshPanel = () => renderPanel();
E.setHud = (content, anchorDoc) => {
  clear(hudEl);
  if (!content) { hudEl.classList.add('hidden'); return; }
  hudEl.append(...[content].flat());
  hudEl.classList.remove('hidden');
  hudAnchor = anchorDoc || null;
  placeHud();
};
let hudAnchor = null;
function placeHud() {
  if (hudEl.classList.contains('hidden')) return;
  const vr = viewEl.getBoundingClientRect();
  let x = 12, y = 12;
  if (hudAnchor) {
    const s = E.toScreen(hudAnchor.x, hudAnchor.y);
    x = s.x - vr.left - hudEl.offsetWidth / 2; y = s.y - vr.top + 14;
  }
  hudEl.style.left = clamp(x, 6, vr.width - hudEl.offsetWidth - 6) + 'px';
  hudEl.style.top = clamp(y, 6, vr.height - hudEl.offsetHeight - 6) + 'px';
}

export function captureRect(canvas, x, y, w, hh) {
  const c = makeCanvas(w, hh);
  c.getContext('2d').drawImage(canvas, x, y, w, hh, 0, 0, w, hh);
  return c;
}
export function clampRect(x, y, w, hh) {
  const x0 = clamp(Math.floor(x), 0, E.doc.w), y0 = clamp(Math.floor(y), 0, E.doc.h);
  const x1 = clamp(Math.ceil(x + w), 0, E.doc.w), y1 = clamp(Math.ceil(y + hh), 0, E.doc.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

// ------------------------------------------------------------------ undo

function pushEntry(entry) {
  E.undoStack.push(entry);
  if (E.undoStack.length > MAX_UNDO) E.undoStack.shift();
  E.redoStack.length = 0;
  updateUndoButtons();
}
/** Record a pixel edit. Call BEFORE editing: returns commit() to call after editing. */
E.beginEdit = (target, rect) => {
  const r = rect ? clampRect(rect.x, rect.y, rect.w, rect.h) : { x: 0, y: 0, w: E.doc.w, h: E.doc.h };
  if (!r) return () => {};
  const before = captureRect(E.doc[target], r.x, r.y, r.w, r.h);
  return (label = 'edit') => {
    const after = captureRect(E.doc[target], r.x, r.y, r.w, r.h);
    pushEntry({ kind: 'rect', target, ...r, before, after, label });
    if (target === 'mask') E.maskChanged(); else { E.requestDraw(); E.emit('changed'); }
  };
};
/** Record an edit whose "before" was captured elsewhere. */
E.pushRect = (target, r, before, label = 'edit') => {
  const after = captureRect(E.doc[target], r.x, r.y, r.w, r.h);
  pushEntry({ kind: 'rect', target, ...r, before, after, label });
  E.emit('changed');
};
E.pushCustom = (undo, redo, label = 'edit') => pushEntry({ kind: 'custom', undo, redo, label });
/** Whole-document change (resize, new image from generation). */
E.pushDoc = (label, prevDoc) => pushEntry({ kind: 'doc', before: prevDoc, after: E.doc, label });

function applyEntry(en, dir) {
  if (en.kind === 'rect') {
    const ctx = E.ctx(en.target);
    ctx.save(); ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(dir === 'undo' ? en.before : en.after, en.x, en.y);
    ctx.restore();
    if (en.target === 'mask') E.maskChanged();
  } else if (en.kind === 'custom') (dir === 'undo' ? en.undo : en.redo)();
  else if (en.kind === 'doc') { E.doc = dir === 'undo' ? en.before : en.after; E.maskChanged(); E.emit('doc'); }
  E.requestDraw();
  E.emit('changed');
}
E.undo = () => {
  if (E.tool?.onUndo?.()) return;
  const en = E.undoStack.pop();
  if (!en) return;
  applyEntry(en, 'undo');
  E.redoStack.push(en);
  E.status('Undo: ' + en.label);
  updateUndoButtons();
};
E.redo = () => {
  const en = E.redoStack.pop();
  if (!en) return;
  applyEntry(en, 'redo');
  E.undoStack.push(en);
  E.status('Redo: ' + en.label);
  updateUndoButtons();
};
let undoBtn, redoBtn;
function updateUndoButtons() { if (undoBtn) { undoBtn.disabled = !E.undoStack.length; redoBtn.disabled = !E.redoStack.length; } }

// ------------------------------------------------------------------ objects (shared by floating items & layers)

/** obj: {canvas, cx, cy, sx, sy, rot, opacity, name, visible} */
export function makeObj(canvas, cx, cy, extra = {}) {
  return { id: Math.random().toString(36).slice(2), canvas, cx, cy, sx: 1, sy: 1, rot: 0, opacity: 1, visible: true, name: extra.name || 'Object', ...extra };
}
export function drawObj(ctx, o) {
  if (!o.visible) return;
  ctx.save();
  ctx.globalAlpha *= o.opacity;
  if (o.blend) ctx.globalCompositeOperation = o.blend;
  if (o.corners && o.warp) { o.warp(ctx, o); ctx.restore(); return; }
  ctx.translate(o.cx, o.cy);
  ctx.rotate(o.rot);
  ctx.scale(o.sx, o.sy);
  ctx.drawImage(o.canvas, -o.canvas.width / 2, -o.canvas.height / 2);
  ctx.restore();
}
export function objBounds(o) {
  if (o.corners) {
    const xs = o.corners.map((p) => p.x), ys = o.corners.map((p) => p.y);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }
  const hw = (o.canvas.width * Math.abs(o.sx)) / 2, hh = (o.canvas.height * Math.abs(o.sy)) / 2;
  const c = Math.abs(Math.cos(o.rot)), s = Math.abs(Math.sin(o.rot));
  const ex = hw * c + hh * s, ey = hw * s + hh * c;
  return { x: o.cx - ex, y: o.cy - ey, w: ex * 2, h: ey * 2 };
}
/** Bake an object into the image (undoable). */
export function bakeObj(o, label = 'Commit object') {
  const b = objBounds(o);
  const commit = E.beginEdit('image', { x: b.x - 2, y: b.y - 2, w: b.w + 4, h: b.h + 4 });
  const ctx = E.ctx('image');
  drawObj(ctx, { ...o, visible: true });
  commit(label);
}

// ------------------------------------------------------------------ rendering

let maskTint = null, checker = null;
function getMaskTint() {
  if (maskTint) return maskTint;
  const d = E.doc;
  maskTint = makeCanvas(d.w, d.h);
  const x = maskTint.getContext('2d');
  x.drawImage(d.mask, 0, 0);
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = E.maskView.color;
  x.fillRect(0, 0, d.w, d.h);
  return maskTint;
}
function checkerPattern(ctx) {
  if (!checker) {
    checker = makeCanvas(16, 16);
    const c = checker.getContext('2d');
    c.fillStyle = '#c8c8c8'; c.fillRect(0, 0, 16, 16);
    c.fillStyle = '#f0f0f0'; c.fillRect(0, 0, 8, 8); c.fillRect(8, 8, 8, 8);
  }
  return ctx.createPattern(checker, 'repeat');
}

function draw() {
  if (!E.doc || root.hidden) return;
  const dpr = devicePixelRatio || 1;
  const cw = viewEl.clientWidth, ch = viewEl.clientHeight;
  if (viewCv.width !== Math.round(cw * dpr) || viewCv.height !== Math.round(ch * dpr)) {
    viewCv.width = Math.round(cw * dpr); viewCv.height = Math.round(ch * dpr);
  }
  const x = vctx;
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.clearRect(0, 0, viewCv.width, viewCv.height);
  const { zoom, panX, panY } = E.view;
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  // checkerboard behind the document
  x.save();
  x.fillStyle = checkerPattern(x);
  x.fillRect(panX, panY, E.doc.w * zoom, E.doc.h * zoom);
  x.restore();
  x.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * panX, dpr * panY);
  x.imageSmoothingEnabled = zoom < 2;
  x.imageSmoothingQuality = 'high';
  // artwork (a tool may substitute a live preview of the image, e.g. alpha eraser)
  x.drawImage(E.tool?.previewImage?.() || E.doc.image, 0, 0);
  E.tool?.drawAboveImage?.(x);
  // object layer
  if (E.layersVisible !== false) for (const o of E.doc.objects) drawObj(x, o);
  // floating object
  if (E.floating) drawObj(x, E.floating.obj);
  // inpaint mask
  if (E.maskView.show) {
    x.globalAlpha = E.maskView.opacity;
    x.drawImage(E.tool?.previewMask?.() || getMaskTint(), 0, 0);
    x.globalAlpha = 1;
  }
  // tool overlays and guides (doc coords)
  E.tool?.drawOverlay?.(x);
  guides.draw(x);
  if (E.charPos) drawCharMarkers(x);
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  E.tool?.drawScreen?.(x);
  // document border
  x.strokeStyle = 'rgba(0,0,0,.35)'; x.lineWidth = 1;
  x.strokeRect(panX - 0.5, panY - 0.5, E.doc.w * zoom + 1, E.doc.h * zoom + 1);
  placeHud();
  statusPos();
}
let lastPos = null;
function statusPos() {
  if (!lastPos || !E.doc) return;
  const extra = E.tool?.statusText?.() || '';
  statusEl.textContent = `${Math.round(lastPos.x)}, ${Math.round(lastPos.y)} · ${Math.round(E.view.zoom * 100)}% · ${E.doc.w}×${E.doc.h}${extra ? ' · ' + extra : ''}`;
}

// ------------------------------------------------------------------ view (pan / zoom)

E.fit = () => {
  const cw = viewEl.clientWidth, ch = viewEl.clientHeight;
  const z = Math.min((cw - 40) / E.doc.w, (ch - 40) / E.doc.h, 4);
  E.view.zoom = z;
  E.view.panX = (cw - E.doc.w * z) / 2;
  E.view.panY = (ch - E.doc.h * z) / 2;
  E.requestDraw();
};
E.zoomAt = (sx, sy, factor) => {
  const v = E.view;
  const nz = clamp(v.zoom * factor, 0.05, 32);
  v.panX = sx - (sx - v.panX) * (nz / v.zoom);
  v.panY = sy - (sy - v.panY) * (nz / v.zoom);
  v.zoom = nz;
  E.requestDraw();
};

// ------------------------------------------------------------------ input

const pointers = new Map();
let pan = null, pinch = null, spaceHeld = false, toolPointer = null;
E.keys = { shift: false, alt: false, ctrl: false };

function wantsPan(e) {
  if (e.button === 1 || spaceHeld) return true;
  if (state.settings.penOnly && e.pointerType !== 'pen' && !E.tool?.allowMouse) return true;
  return false;
}

function onPointerDown(e) {
  viewEl.focus({ preventScroll: true });
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
  if (e.pointerType === 'touch' && pointers.size === 2) {
    // second finger: cancel the stroke and start pinch
    if (toolPointer != null) { E.tool?.onCancel?.(); toolPointer = null; }
    const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    return;
  }
  if (wantsPan(e)) {
    pan = { x: e.clientX, y: e.clientY, px: E.view.panX, py: E.view.panY };
    viewCv.setPointerCapture(e.pointerId);
    e.preventDefault();
    return;
  }
  if (e.button === 2) return;
  if (E.charPos) {
    const hit = markerAt(E.toDoc(e));
    if (hit) { e.preventDefault(); viewCv.setPointerCapture(e.pointerId); markerDrag = { c: hit, id: e.pointerId }; return; }
  }
  if (!E.tool) return;
  e.preventDefault();
  viewCv.setPointerCapture(e.pointerId);
  toolPointer = e.pointerId;
  const p = E.toDoc(e);
  E.tool.onDown?.(p, e, pressure(e));
}
function pressure(e) {
  if (e.pointerType === 'pen') return e.pressure > 0 ? e.pressure : 0.5;
  return 1;
}
function onPointerMove(e) {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    const r = viewCv.getBoundingClientRect();
    E.view.panX += cx - pinch.cx; E.view.panY += cy - pinch.cy;
    E.zoomAt(cx - r.left, cy - r.top, d / pinch.d);
    pinch = { d, cx, cy };
    return;
  }
  if (markerDrag && markerDrag.id === e.pointerId) {
    const p = E.toDoc(e);
    markerDrag.c.x = +clamp(p.x / E.doc.w, 0, 1).toFixed(3);
    markerDrag.c.y = +clamp(p.y / E.doc.h, 0, 1).toFixed(3);
    E.requestDraw();
    return;
  }
  if (E.charPos && !toolPointer && markerAt(E.toDoc(e))) viewEl.style.cursor = 'grab';
  if (pan) {
    E.view.panX = pan.px + e.clientX - pan.x;
    E.view.panY = pan.py + e.clientY - pan.y;
    E.requestDraw();
    return;
  }
  const p = E.toDoc(e);
  lastPos = p;
  if (toolPointer === e.pointerId) {
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ce of (evs.length ? evs : [e])) E.tool?.onMove?.(E.toDoc(ce), ce, pressure(ce));
  } else {
    E.tool?.onHover?.(p, e);
  }
  E.requestDraw();
}
function onPointerUp(e) {
  pointers.delete(e.pointerId);
  if (markerDrag && markerDrag.id === e.pointerId) {
    const c = markerDrag.c;
    markerDrag = null;
    if (!modelByKey(state.gen.modelKey).caps.freeformPosition) { c.x = snapCell(c.x); c.y = snapCell(c.y); }
    if (!state.gen.useCoords) { state.gen.useCoords = true; renderPosBox(); }
    touchGen('characters');
    events.emit('gen', { characters: 'reload' });
    E.requestDraw();
    return;
  }
  if (pinch && pointers.size < 2) { pinch = null; return; }
  if (pan) { pan = null; return; }
  if (toolPointer === e.pointerId) {
    toolPointer = null;
    E.tool?.onUp?.(E.toDoc(e), e);
    E.requestDraw();
  }
}
function onWheel(e) {
  e.preventDefault();
  const r = viewCv.getBoundingClientRect();
  if (state.settings.wheelZoom || e.ctrlKey) E.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.pow(1.0015, -e.deltaY * (e.deltaMode ? 30 : 1)));
  else { E.view.panX -= e.deltaX; E.view.panY -= e.deltaY; E.requestDraw(); }
}

function onKey(e) {
  if (root.hidden) return;
  E.keys.shift = e.shiftKey; E.keys.alt = e.altKey; E.keys.ctrl = e.ctrlKey || e.metaKey;
  if (e.type === 'keyup') { if (e.code === 'Space') { spaceHeld = false; viewEl.style.cursor = ''; } E.tool?.onKeyUp?.(e); return; }
  if (isTyping() || document.querySelector('.modal-wrap')) return;
  if (e.code === 'Space') { spaceHeld = true; viewEl.style.cursor = 'grab'; e.preventDefault(); return; }
  if (E.tool?.onKey?.(e)) { e.preventDefault(); return; }
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? E.redo() : E.undo(); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); E.redo(); return; }
  if (mod && e.key === 'Enter') { e.preventDefault(); runGenerate(); return; }
  if (mod && e.key.toLowerCase() === 'v') { pasteFromClipboard(); e.preventDefault(); return; }
  if (mod) return;
  if (e.key === 'Enter' && E.floating) { e.preventDefault(); E.commitFloating(); return; }
  if (e.key === 'Escape') {
    if (E.floating) { E.discardFloating(); return; }
    if (E.tool?.id !== 'brush') { setTool('brush'); return; }
  }
  const k = e.key.toLowerCase();
  if (k === 'q') { brushState.target = brushState.target === 'mask' ? 'image' : 'mask'; E.emit('target'); renderPanel(); E.status(brushState.target === 'mask' ? 'Painting the inpaint mask' : 'Painting the image'); return; }
  if (k === 'h') { E.maskView.show = !E.maskView.show; E.requestDraw(); renderBottom(); return; }
  if (k === '0' && e.shiftKey === false && E.tool?.id !== 'brush') { E.fit(); return; }
  if (k === 'f' && e.shiftKey) { E.fit(); return; }
  const map = { v: 'select', m: 'select', w: 'select', l: 'layers', t: 'text', u: 'shapes', k: 'fx', r: 'recomp', s: 'stamps' };
  if (map[k] && E.tool?.id !== map[k]) { setTool(map[k]); if (k === 'w') E.emit('selectShape', 'wand'); if (k === 'm') E.emit('selectShape', 'rect'); return; }
  if (k === 'b' && E.tool?.id !== 'brush') { setTool('brush'); return; }
}

// ------------------------------------------------------------------ character positions on the canvas

let markerDrag = null, posBox = null;
const MARKER_COLORS = ['#ff8fb1', '#66d9e8', '#ffd479', '#8ce99a', '#d0a2ff', '#ff9f80', '#91a7ff', '#ffb0d8'];
const snapCell = (v) => +Math.min(0.9, Math.max(0.1, Math.round((v - 0.1) / 0.2) * 0.2 + 0.1)).toFixed(1);
const posChars = () => state.gen.characters.filter((c) => c.enabled);
function markerAt(p) {
  const r = 16 / E.view.zoom;
  return [...posChars()].reverse().find((c) => Math.hypot(c.x * E.doc.w - p.x, c.y * E.doc.h - p.y) <= r) || null;
}
function drawCharMarkers(x) {
  const z = E.view.zoom, W = E.doc.w, H = E.doc.h;
  const free = modelByKey(state.gen.modelKey).caps.freeformPosition;
  x.save();
  if (!free) {
    x.strokeStyle = 'rgba(255,255,255,.35)'; x.lineWidth = 1 / z; x.setLineDash([4 / z, 4 / z]);
    x.beginPath();
    for (let i = 1; i < 5; i++) { x.moveTo((W * i) / 5, 0); x.lineTo((W * i) / 5, H); x.moveTo(0, (H * i) / 5); x.lineTo(W, (H * i) / 5); }
    x.stroke(); x.setLineDash([]);
  }
  const auto = !state.gen.useCoords;
  state.gen.characters.forEach((c, i) => {
    if (!c.enabled) return;
    const cx = c.x * W, cy = c.y * H, r = 14 / z;
    x.globalAlpha = auto ? 0.55 : 1;
    x.fillStyle = MARKER_COLORS[i % MARKER_COLORS.length];
    x.strokeStyle = '#000'; x.lineWidth = 2 / z;
    x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fill(); x.stroke();
    x.fillStyle = '#111'; x.font = `700 ${12 / z}px system-ui`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(String(i + 1), cx, cy);
    const label = (c.name || `Character ${i + 1}`).slice(0, 24);
    x.font = `600 ${12 / z}px system-ui`;
    const tw = x.measureText(label).width + 10 / z;
    x.fillStyle = 'rgba(0,0,0,.65)';
    x.fillRect(cx - tw / 2, cy + r + 3 / z, tw, 17 / z);
    x.fillStyle = '#fff'; x.fillText(label, cx, cy + r + 11.5 / z);
  });
  x.restore();
}
function renderPosBox() {
  if (!posBox) return;
  clear(posBox);
  posBox.classList.toggle('hidden', !E.charPos);
  if (!E.charPos) return;
  const free = modelByKey(state.gen.modelKey).caps.freeformPosition;
  posBox.append(
    h('b', '👥 Character positions'),
    !posChars().length ? h('div.small.muted', 'No enabled characters. Add them in the sidebar.') : null,
    seg([['ai', "AI's choice"], ['manual', 'Manual']], state.gen.useCoords ? 'manual' : 'ai', (v) => { setGen({ useCoords: v === 'manual' }); events.emit('gen', { characters: 'reload' }); E.requestDraw(); }),
    h('div.small.muted', free ? 'Drag the markers anywhere (V5 free positioning).' : 'Drag the markers; they snap to the 5×5 grid of V4 / V4.5.'),
    h('button.btn.small', { on: { click: () => toggleCharPos(false) } }, 'Done'));
}
export function toggleCharPos(on = !E.charPos) {
  E.charPos = on;
  posBtn?.classList.toggle('on', on);
  renderPosBox();
  E.requestDraw();
}
let posBtn = null;
events.on('gen', (p) => { if (E.charPos && (p.characters || p.modelKey || p.useCoords != null)) { renderPosBox(); E.requestDraw(); } });

// ------------------------------------------------------------------ floating object session

/**
 * Start transforming a floating object. opts: {kind, onCommit(obj), onDiscard(obj), hudExtra:[buttons], keepRatio}
 */
E.startFloating = (obj, opts = {}) => {
  if (E.floating) E.commitFloating();
  E.floating = { obj, ...opts };
  if (E.tool?.id !== opts.tool && opts.tool) setTool(opts.tool, true);
  E.emit('floating');
  E.requestDraw();
};
E.commitFloating = () => {
  const f = E.floating;
  if (!f) return;
  E.floating = null;
  if (f.onCommit) f.onCommit(f.obj); else bakeObj(f.obj, 'Commit ' + (f.kind || 'object'));
  E.emit('floating'); E.requestDraw();
};
E.discardFloating = () => {
  const f = E.floating;
  if (!f) return;
  E.floating = null;
  f.onDiscard?.(f.obj);
  E.emit('floating'); E.requestDraw();
};

// ------------------------------------------------------------------ tools

const TOOL_DEFS = [brushTool, selectTool, layersTool, textTool, shapesTool, fxTool, recompTool, stampsTool, rulerTool];
export function setTool(id, keepFloating = false) {
  const t = E.tools[id];
  if (!t) return;
  if (E.tool === t) return;
  if (E.floating && !keepFloating && !t.keepsFloating) E.commitFloating();
  E.tool?.deactivate?.();
  E.tool = t;
  E.setHud(null);
  t.activate?.();
  railEl.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === id));
  viewEl.style.cursor = t.cursor || 'crosshair';
  renderPanel();
  E.requestDraw();
}
E.setTool = setTool;

function renderPanel() {
  if (!panelEl) return;
  clear(panelEl);
  const t = E.tool;
  if (!t) return;
  panelEl.append(h('div.row', h('b.grow', t.label), t.help ? h('button.icon-btn.sm', { title: 'Help', on: { click: () => toast(t.help, { ms: 9000 }) } }, '?') : null));
  t.panel?.(panelEl);
  // mask section is always available: paint mask while any tool is active
  panelEl.append(maskSection());
}

function maskSection() {
  const has = gen.maskHasContent(E.doc.mask);
  return h('div.card.col',
    h('div.row', h('span.label.grow', 'Inpaint mask'), h('span.small.muted', has ? 'has mask' : 'empty')),
    h('div.row.wrap',
      h('button.btn.small' + (E.maskView.show ? '.on' : ''), { title: 'Show / hide mask (H)', on: { click: () => { E.maskView.show = !E.maskView.show; E.requestDraw(); renderPanel(); renderBottom(); } } }, E.maskView.show ? '👁 Shown' : '👁 Hidden'),
      h('button.btn.small', { title: 'Invert mask', on: { click: () => maskOp('invert') } }, '⇆ Invert'),
      h('button.btn.small', { title: 'Mask everything', on: { click: () => maskOp('all') } }, '■ All'),
      h('button.btn.small.danger', { title: 'Clear mask', on: { click: () => maskOp('clear') } }, '✕ Clear')),
    slider('Overlay', 0.1, 0.9, 0.05, E.maskView.opacity, (v) => { E.maskView.opacity = v; E.requestDraw(); }),
    h('div.row', h('span.small.muted.grow', 'Overlay colour'), h('input', { type: 'color', value: E.maskView.color, on: { input: (e) => { E.maskView.color = e.target.value; E.maskChanged(); } } })),
    h('p.small.muted', 'Press ', h('kbd', 'Q'), ' with the brush to switch between painting the image and painting the mask. Selections can be sent to the mask too.'));
}
export function maskOp(op) {
  const commit = E.beginEdit('mask');
  const ctx = E.ctx('mask');
  ctx.save();
  if (op === 'clear') ctx.clearRect(0, 0, E.doc.w, E.doc.h);
  else if (op === 'all') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, E.doc.w, E.doc.h); }
  else if (op === 'invert') {
    const inv = makeCanvas(E.doc.w, E.doc.h);
    const ix = inv.getContext('2d');
    ix.fillStyle = '#fff'; ix.fillRect(0, 0, E.doc.w, E.doc.h);
    ix.globalCompositeOperation = 'destination-out'; ix.drawImage(E.doc.mask, 0, 0);
    ctx.globalCompositeOperation = 'copy'; ctx.drawImage(inv, 0, 0);
  }
  ctx.restore();
  commit('Mask: ' + op);
  renderPanel(); renderBottom();
}

// ------------------------------------------------------------------ build UI

function build() {
  root = document.getElementById('editor');
  titleEl = h('span.title', 'Canvas');
  undoBtn = h('button.icon-btn', { title: 'Undo (Ctrl+Z)', on: { click: () => E.undo() } }, '↶');
  redoBtn = h('button.icon-btn', { title: 'Redo (Ctrl+Y)', on: { click: () => E.redo() } }, '↷');
  const top = h('div.ed-top',
    h('button.btn.small', { title: 'Close the canvas (keeps nothing unless you used it)', on: { click: () => closeEditor() } }, '← Back'),
    titleEl, undoBtn, redoBtn,
    h('button.icon-btn', { title: 'Fit to screen (Shift+F)', on: { click: () => E.fit() } }, '⤢'),
    h('button.icon-btn', { title: '100%', on: { click: () => { const r = viewEl.getBoundingClientRect(); E.zoomAt(r.width / 2, r.height / 2, 1 / E.view.zoom); } } }, '1:1'),
    h('span.grow'),
    guides.buttons(),
    posBtn = h('button.btn.small', { title: 'Show and move the character positions on the image', on: { click: () => toggleCharPos() } }, '👥 Positions'),
    h('button.btn.small', { title: 'Extend the canvas to a NovelAI aspect ratio', on: { click: () => extendFromEditor() } }, '⤢ Extend'),
    h('button.btn.small', { title: 'Use as Image2Image base in the sidebar and close', on: { click: () => useAsBase() } }, '🖼️ Use as base'),
    h('button.btn.small', { title: 'Save the current canvas to history', on: { click: () => saveToHistory() } }, '💾 Save'),
    h('button.btn.small', { title: 'Download PNG', on: { click: async () => downloadBlob(await canvasToBlob(flatten()), 'canvas.png') } }, '⬇️'));

  railEl = h('div.ed-rail');
  for (const t of TOOL_DEFS) {
    E.tools[t.id] = t;
    t.init?.(E);
    if (t.hidden) continue;
    railEl.append(h('button.icon-btn', { dataset: { tool: t.id }, title: `${t.label}${t.key ? ' (' + t.key + ')' : ''}`, on: { click: () => setTool(t.id) } }, t.icon));
    if (t.sepAfter) railEl.append(h('hr'));
  }

  viewCv = h('canvas.view');
  vctx = viewCv.getContext('2d');
  hudEl = h('div.ed-hud.hidden');
  statusEl = h('div.ed-status');
  posBox = h('div.pos-box.hidden');
  viewEl = h('div.ed-view', { tabindex: 0 }, viewCv, hudEl, statusEl, posBox);
  panelEl = h('div.ed-panel');
  bottomEl = h('div.ed-bottom');
  root.append(top, railEl, viewEl, panelEl, bottomEl);

  viewCv.addEventListener('pointerdown', onPointerDown);
  viewCv.addEventListener('pointermove', onPointerMove);
  viewCv.addEventListener('pointerup', onPointerUp);
  viewCv.addEventListener('pointercancel', onPointerUp);
  viewCv.addEventListener('pointerleave', () => { E.tool?.onLeave?.(); E.requestDraw(); });
  viewCv.addEventListener('wheel', onWheel, { passive: false });
  viewCv.addEventListener('contextmenu', (e) => e.preventDefault());
  viewCv.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); }); // middle-click paste blocker
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('keyup', onKey, true);
  new ResizeObserver(() => E.requestDraw()).observe(viewEl);
  // drop images into the canvas as floating objects
  viewEl.addEventListener('dragover', (e) => e.preventDefault());
  viewEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
    if (f) E.emit('placeCanvas', await blobToCanvas(f), 'Dropped image');
  });
  built = true;
}

function renderBottom() {
  clear(bottomEl);
  const has = gen.maskHasContent(E.doc.mask);
  const g = state.gen;
  const genBtn = h('button.btn.primary', { title: 'Generate with the sidebar prompt (Ctrl+Enter)', on: { click: runGenerate } }, has ? '✨ Inpaint' : '✨ Img2Img');
  bottomEl.append(
    h('span.label', has ? 'Inpaint' : 'Img2Img'),
    slider('Strength', 0.01, 0.99, 0.01, g.i2i.strength, (v) => { g.i2i.strength = v; setGen({ i2i: g.i2i }, 'self'); }),
    has ? switchEl('Color correct', g.i2i.colorCorrect, (v) => { g.i2i.colorCorrect = v; setGen({ i2i: g.i2i }, 'self'); })
      : slider('Noise', 0, 0.99, 0.01, g.i2i.noise, (v) => { g.i2i.noise = v; setGen({ i2i: g.i2i }, 'self'); }),
    switchEl('Keep mask after inpaint', state.settings.keepMaskAfterInpaint, (v) => setSettings({ keepMaskAfterInpaint: v })),
    h('span.grow'),
    h('span.small.muted', 'Prompt, characters and model come from the sidebar.'),
    genBtn,
    gen.isRunning() ? h('button.btn', { on: { click: () => gen.cancel() } }, 'Cancel') : null);
  genBtn.disabled = gen.isRunning();
}
E.renderBottom = renderBottom;

// ------------------------------------------------------------------ flatten / generate / exit

/** Image + visible objects (+ floating) as one canvas. */
export function flatten({ withFloating = true } = {}) {
  const c = cloneCanvas(E.doc.image);
  const x = c.getContext('2d');
  for (const o of E.doc.objects) drawObj(x, o);
  if (withFloating && E.floating) drawObj(x, E.floating.obj);
  return c;
}

async function runGenerate() {
  if (gen.isRunning()) return;
  if (E.floating) E.commitFloating();
  if (E.doc.objects.some((o) => o.visible)) toast('Visible layer objects are included in the image sent to NovelAI.');
  const source = flatten();
  const mask = gen.maskHasContent(E.doc.mask) ? E.doc.mask : null;
  renderBottom();
  const rec = await gen.generate({ canvas: source, mask, action: mask ? 'infill' : 'img2img', kind: mask ? 'infill' : 'img2img' });
  renderBottom();
  if (!rec) return;
  events.emit('show', rec);
  // load the result as the new canvas; keep the previous version as the Recomposite snapshot
  const prev = E.doc;
  const res = await blobToCanvas(rec.blob);
  setSnapshot(resizeCanvas(source, res.width, res.height), 'Before last generation');
  const keepMask = state.settings.keepMaskAfterInpaint && mask;
  E.doc = newDoc(res, keepMask ? resizeCanvas(prev.mask, res.width, res.height) : null);
  E.doc.objects = prev.objects.filter(() => false); // objects were flattened into the request
  E.pushDoc('Generation', prev);
  E.sourceId = rec.id; E.meta = rec.meta;
  E.maskChanged();
  if (prev.w !== res.width || prev.h !== res.height) E.fit();
  E.emit('doc');
  renderPanel(); renderBottom();
  toast('Result loaded. Recomposite can bring back parts of the previous version.', { kind: 'ok' });
}

function useAsBase() {
  if (E.floating) E.commitFloating();
  gen.setBase(flatten(), { mask: gen.maskHasContent(E.doc.mask) ? cloneCanvas(E.doc.mask) : null, sourceId: E.sourceId, meta: E.meta });
  closeEditor(true);
}
async function saveToHistory() {
  if (E.floating) E.commitFloating();
  const rec = await gen.saveResult(await canvasToBlob(flatten()), { ...(E.meta || {}), kind: 'edit', sourceId: E.sourceId });
  E.sourceId = rec.id;
  toast('Saved to history.', { kind: 'ok' });
}
async function extendFromEditor() {
  if (E.floating) E.commitFloating();
  openExtend(flatten(), { sourceId: E.sourceId, meta: E.meta, fromEditor: true });
}

export async function closeEditor(force = false) {
  if (!force && E.undoStack.length && !(await confirmDialog('Close the canvas? Unsaved changes are lost (use 💾 Save or 🖼️ Use as base to keep them).', 'Close'))) return;
  if (E.floating) E.discardFloating();
  E.tool?.deactivate?.();
  root.hidden = true;
  events.emit('editor', false);
}

/** Open the editor with an image (canvas) and optional mask. */
export function openEditor({ canvas, mask = null, sourceId = null, meta = null, title = 'Canvas' } = {}) {
  if (!canvas) return;
  if (!built) build();
  E.doc = newDoc(canvas, mask);
  E.undoStack = []; E.redoStack = [];
  E.sourceId = sourceId; E.meta = meta;
  E.floating = null;
  titleEl.textContent = title + ` · ${canvas.width}×${canvas.height}`;
  root.hidden = false;
  events.emit('editor', true);
  maskTint = null;
  updateUndoButtons();
  E.tool = null;
  setTool(state.ui.editorTool && E.tools[state.ui.editorTool] ? 'brush' : 'brush');
  renderBottom();
  requestAnimationFrame(() => { E.fit(); viewEl.focus(); });
  E.emit('doc');
}
E.on('doc', () => { if (titleEl && E.doc) titleEl.textContent = `Canvas · ${E.doc.w}×${E.doc.h}`; });
E.on('changed', () => { renderBottomSoon(); });
let rbT = 0;
function renderBottomSoon() { clearTimeout(rbT); rbT = setTimeout(() => { if (!root.hidden) renderBottom(); }, 200); }
events.on('running', () => { if (built && !root.hidden) renderBottom(); });

export { colorSection };
