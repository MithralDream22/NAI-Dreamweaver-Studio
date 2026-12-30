// Canvas editor v2: a layered workspace for painting, editing and inpainting.
//  * Layers: raster layers (paint, fill, smudge, selections) and object layers (pasted images, stamps,
//    text, shapes) that stay transformable, including true perspective.
//  * The inpaint mask is its own tool with a NovelAI-style display (colour, opacity, border, pattern).
//  * Tools sit in a ribbon at the top; a compact prompt panel on the left generates img2img / inpaint.
// Tools ported from the NovelAI Creative Studio userscripts (Core, Brushworks, Layers, Text & Shapes,
// Motion & Impact FX).

import { h, clear, toast, popupMenu, pickFiles, makeCanvas, cloneCanvas, clamp, isTyping, confirmDialog, downloadBlob, canvasToBlob, blobToCanvas, resizeCanvas, Emitter, uid, lsGet, lsSet } from '../util.js';
import { state, events, setGen, touchGen, setSettings } from '../state.js';
import { modelByKey } from '../api/models.js';
import * as gen from '../generate.js';
import { seg } from '../ui/widgets.js';

import { brushTool, brushKeys } from './brush.js';
import { buildColorBox, autoColorTarget } from './colorBox.js';
import { maskTool, maskDisplay, maskOp, maskKeys } from './mask.js';
import { areaTool, drawAreaOverlay, areaOf, currentPlan } from './area.js';
import { selectTool, pasteFromClipboard } from './select.js';
import { moveTool, buildLayersPanel } from './layers.js';
import { shapesTool } from './textshapes.js';
import { textTool, bubbleTool } from './textTools.js';
import { fxTool } from './fx.js';
import { guides, rulerTool } from './guides.js';
import { stampsTool } from './stamps.js';
import { openExtend } from './extend.js';
import { drawPerspectiveWarp } from './transform.js';
import { buildCanvasCard } from './promptPanel.js';
import { sidebarCanvas } from '../ui/sidebar.js';
import * as hotkeys from '../hotkeys.js';
import { projectBytes, openProjectBytes, openExportDialog } from './project.js';

const MAX_UNDO = 40;

export const E = new Emitter();
let built = false;
let root, viewEl, viewCv, vctx, toolPanel, tbHead, tbQuick, tbDetail, colorBox, layersEl, hudEl, statusEl, titleEl, ribbonEl, posBox, posBtn, promptPanel;
const edUi = Object.assign({ toolOpen: true, colorOpen: innerWidth > 900 }, (() => { try { return JSON.parse(localStorage.getItem('ndws.edui.v1')) || {}; } catch { return {}; } })());
const saveEdUi = () => { try { localStorage.setItem('ndws.edui.v1', JSON.stringify(edUi)); } catch {} };
let drawQueued = false;

Object.assign(E, {
  doc: null,            // { w, h, layers: [], activeId, mask }
  view: { zoom: 1, panX: 0, panY: 0 },
  tool: null, prevTool: null,
  tools: {},
  undoStack: [], redoStack: [],
  sourceId: null, meta: null,
  charPos: false,
  keys: { shift: false, alt: false, ctrl: false },
});

// ------------------------------------------------------------------ layers

let layerSeq = 1;
export function newRasterLayer(w, hh, name) {
  return { id: uid(), kind: 'raster', name: name || `Layer ${layerSeq++}`, canvas: makeCanvas(w, hh), visible: true, opacity: 1, blend: 'source-over', lockAlpha: false };
}
export function makeObj(canvas, cx, cy, extra = {}) {
  return { id: uid(), kind: 'object', sub: 'image', name: 'Object', canvas, cx, cy, sx: 1, sy: 1, rot: 0, corners: null, opacity: 1, blend: 'source-over', visible: true, ...extra };
}

export function newDoc(canvas, mask = null) {
  const w = canvas.width, hh = canvas.height;
  layerSeq = 1;
  const bg = newRasterLayer(w, hh, 'Background');
  bg.canvas.getContext('2d').drawImage(canvas, 0, 0);
  const m = makeCanvas(w, hh);
  const mx = m.getContext('2d', { willReadFrequently: true });
  if (mask) mx.drawImage(mask, 0, 0, w, hh);
  return { w, h: hh, layers: [bg], groups: [], activeId: bg.id, activeGroup: null, mask: m };
}

E.layer = (id) => E.doc.layers.find((l) => l.id === id) || null;

// ------------------------------------------------------------------ layer groups
// The stack stays a flat list (bottom first); a layer's `group` names its group, and the members of a
// group are always next to each other. Groups: { id, name, visible, opacity, blend, collapsed, kind }
// where kind 'inpaint' is the automatic group that collects inpaint results.
E.group = (id) => (id && E.doc.groups?.find((g) => g.id === id)) || null;
E.groupOf = (L) => (L?.group ? E.group(L.group) : null);
E.members = (gid) => E.doc.layers.filter((l) => l.group === gid);
/** Visible on the canvas: the layer and its group are switched on. */
E.isVisible = (L) => !!L && L.visible && E.groupOf(L)?.visible !== false;
/** Keep each group's layers together (at the place of its lowest layer) and drop empty groups. */
export function normalizeGroups(doc = E.doc) {
  doc.groups ||= [];
  for (const L of doc.layers) if (L.group && !doc.groups.some((g) => g.id === L.group)) delete L.group;
  const out = [], done = new Set();
  for (const L of doc.layers) {
    if (!L.group) { out.push(L); continue; }
    if (done.has(L.group)) continue;
    done.add(L.group);
    out.push(...doc.layers.filter((l) => l.group === L.group));
  }
  doc.layers = out;
  doc.groups = doc.groups.filter((g) => done.has(g.id));
  if (doc.activeGroup && !done.has(doc.activeGroup)) doc.activeGroup = null;
}
E.normalizeGroups = () => normalizeGroups(E.doc);
let groupTmp = null;
/** Draw the stack into ctx (any transform), honouring group visibility, opacity and blend mode. */
export function drawStack(x, { exclude = null, only = null, draw = drawObj } = {}) {
  const A = E.doc.layers;
  const use = (L) => L.visible && L.id !== exclude && (!only || only.includes(L.id));
  for (let i = 0; i < A.length;) {
    const g = E.groupOf(A[i]);
    if (!g) { if (use(A[i])) draw(x, A[i]); i++; continue; }
    let j = i;
    while (j < A.length && A[j].group === g.id) j++;
    if (g.visible !== false) {
      const plain = (g.opacity ?? 1) >= 1 && (!g.blend || g.blend === 'source-over');
      if (plain) { for (let k = i; k < j; k++) if (use(A[k])) draw(x, A[k]); }
      else {
        // the group is composited on its own first, then blended as one picture (like GIMP)
        const W = x.canvas.width, H = x.canvas.height;
        if (!groupTmp || groupTmp.width !== W || groupTmp.height !== H) groupTmp = makeCanvas(W, H);
        const t = groupTmp.getContext('2d');
        t.setTransform(1, 0, 0, 1, 0, 0); t.clearRect(0, 0, W, H);
        t.setTransform(x.getTransform()); t.imageSmoothingEnabled = x.imageSmoothingEnabled; t.imageSmoothingQuality = x.imageSmoothingQuality;
        for (let k = i; k < j; k++) if (use(A[k])) draw(t, A[k]);
        x.save(); x.setTransform(1, 0, 0, 1, 0, 0);
        x.globalAlpha = g.opacity ?? 1; x.globalCompositeOperation = g.blend || 'source-over';
        x.drawImage(groupTmp, 0, 0);
        x.restore();
      }
    }
    i = j;
  }
}
E.drawStack = drawStack;
E.active = () => E.layer(E.doc.activeId);
E.activeObject = () => { const l = E.active(); return l && l.kind === 'object' ? l : null; };
E.setActive = (id) => { if (E.doc.activeId === id && !E.doc.activeGroup) return; flushCoalesce(); E.doc.activeId = id; E.doc.activeGroup = null; E.emit('layers'); E.emit('active'); E.refreshPanel(); E.requestDraw(); };

/** Snapshot of the layer stack (canvases are shared; pixel edits have their own undo entries). */
const cloneLayer = (l) => ({ ...l, corners: l.corners?.map((c) => ({ ...c })) || null, params: l.params ? JSON.parse(JSON.stringify(l.params)) : l.params });
const snapshot = () => ({ layers: E.doc.layers.map(cloneLayer), groups: (E.doc.groups || []).map((g) => ({ ...g })), activeId: E.doc.activeId, activeGroup: E.doc.activeGroup || null });
function restoreSnap(s) {
  E.doc.layers = s.layers.map(cloneLayer);
  E.doc.groups = s.groups.map((g) => ({ ...g }));
  E.doc.activeId = s.activeId; E.doc.activeGroup = s.activeGroup;
  E.changed(); E.emit('layers'); E.emit('restored'); E.refreshPanel();
}
/** Run fn as one undoable change of the layer stack / layer properties. */
E.layersChange = (label, fn, { mask = false } = {}) => {
  flushCoalesce();
  const before = snapshot();
  const mBefore = mask ? cloneCanvas(E.doc.mask) : null;
  const r = fn();
  normalizeGroups();
  const after = snapshot();
  const mAfter = mask ? cloneCanvas(E.doc.mask) : null;
  // optionally the inpaint mask changes in the same undo step
  const putMask = (c) => { if (!c) return; putRect(E.doc.mask, c, 0, 0); E.maskChanged(); };
  pushEntry({ kind: 'custom', undo: () => { restoreSnap(before); putMask(mBefore); }, redo: () => { restoreSnap(after); putMask(mAfter); }, label });
  if (mask) E.maskChanged();
  E.changed(); E.emit('layers'); E.refreshPanel();
  return r;
};
/** For continuous edits (sliders, typing, handle drags): one undo step per burst of changes.
 *  Call E.coalesceStart(label) BEFORE mutating, then E.coalesce() after each change. */
let pendingSnap = null, pendingT = 0;
E.coalesceStart = (label) => { if (!pendingSnap) pendingSnap = { before: snapshot(), label }; };
E.coalesce = () => {
  clearTimeout(pendingT);
  pendingT = setTimeout(flushCoalesce, 800);
  E.changed(); E.emit('layersProps');
};
function flushCoalesce() {
  clearTimeout(pendingT);
  if (!pendingSnap) return;
  const { before, label } = pendingSnap;
  pendingSnap = null;
  const after = snapshot();
  E.undoStack.push({ kind: 'custom', undo: () => restoreSnap(before), redo: () => restoreSnap(after), label });
  if (E.undoStack.length > MAX_UNDO) E.undoStack.shift();
  E.redoStack.length = 0;
  updateUndoButtons();
  E.emit('layersProps');
}
E.flushCoalesce = flushCoalesce;

E.addLayer = (layer, { above = E.doc.activeId, select = true, label = 'New layer' } = {}) => E.layersChange(label, () => {
  let i = E.doc.layers.findIndex((l) => l.id === above);
  const ref = E.doc.layers[i], g = E.groupOf(ref);
  // a new layer joins the group of the layer it is put above — except the inpaint results group,
  // which only takes results: other layers go above the whole group
  if (g?.kind === 'inpaint' && layer.group !== g.id) { while (E.doc.layers[i + 1]?.group === g.id) i++; delete layer.group; }
  else if (g && layer.group === undefined) layer.group = g.id;
  E.doc.layers.splice(i < 0 ? E.doc.layers.length : i + 1, 0, layer);
  if (select) E.doc.activeId = layer.id;
  return layer;
});

/** Add an image as a transformable object layer and select it with the Move tool. */
E.addObjectLayer = (canvas, opts = {}) => {
  let c = opts.cx != null ? { x: opts.cx, y: opts.cy } : null;
  if (!c) { const vr = viewEl.getBoundingClientRect(); c = E.toDoc({ clientX: vr.left + vr.width / 2, clientY: vr.top + vr.height / 2 }); }
  const o = makeObj(canvas, clamp(c.x, 0, E.doc.w), clamp(c.y, 0, E.doc.h), { name: opts.name || 'Object', sub: opts.sub || 'image', params: opts.params, rot: opts.rot || 0 });
  if (opts.scale) o.sx = o.sy = opts.scale;
  else if (opts.fit !== false) { const k = Math.min(1, (E.doc.w * 0.9) / canvas.width, (E.doc.h * 0.9) / canvas.height); o.sx = o.sy = k; }
  E.addLayer(o, { label: opts.label || 'Add ' + (opts.name || 'object') });
  if (opts.tool !== false) setTool(opts.tool || 'move');
  return o;
};

/** The raster layer that painting tools draw on (object layers are rasterised first; none -> new layer). */
E.rasterTarget = () => {
  const L = E.active();
  if (L && L.kind === 'raster') return L;
  if (L && L.kind === 'object') { toast(`“${L.name}” was turned into a pixel layer so you can paint on it.`, { ms: 2600 }); return rasterizeLayer(L); }
  return E.addLayer(newRasterLayer(E.doc.w, E.doc.h), { label: 'New layer' });
};
export function rasterizeLayer(L) {
  return E.layersChange('Rasterise layer', () => {
    const r = newRasterLayer(E.doc.w, E.doc.h, L.name);
    Object.assign(r, { id: L.id, visible: L.visible, opacity: L.opacity, blend: L.blend, group: L.group });
    // render the whole object, also the parts past the image edge (kept outside, not cut off)
    const b = objBounds(L);
    const x0 = Math.floor(Math.min(0, b.x)), y0 = Math.floor(Math.min(0, b.y));
    const full = makeCanvas(Math.ceil(Math.max(E.doc.w, b.x + b.w)) - x0, Math.ceil(Math.max(E.doc.h, b.y + b.h)) - y0);
    const fx = full.getContext('2d'); fx.translate(-x0, -y0);
    drawObj(fx, { ...L, opacity: 1, blend: 'source-over', visible: true });
    const sp = splitFull({ canvas: full }, x0, y0);
    r.canvas = sp.canvas; r.outside = sp.outside;
    E.doc.layers[E.doc.layers.indexOf(L)] = r;
    return r;
  });
}
E.rasterize = rasterizeLayer;

function resolve(target) {
  if (target === 'mask') return { id: 'mask', canvas: E.doc.mask };
  if (target === 'image' || target === 'active' || target == null) { const L = E.rasterTarget(); return { id: L.id, canvas: L.canvas }; }
  if (typeof target === 'object' && target.canvas) return { id: target.id, canvas: target.canvas };
  const L = E.layer(target);
  return L ? { id: L.id, canvas: L.canvas } : null;
}
E.ctx = (target = 'active') => resolve(target).canvas.getContext('2d', { willReadFrequently: target === 'mask' });
E.canvasOf = (target) => resolve(target)?.canvas;

// ------------------------------------------------------------------ composite

let compCache = null;
E.changed = () => { compCache = null; E.emit('changed'); E.requestDraw(); };
E.maskChanged = () => { maskDisplay.invalidate(); E.requestDraw(); E.emit('changed'); E.emit('mask'); };

export function drawObj(ctx, o) {
  if (!o.visible) return;
  ctx.save();
  ctx.globalAlpha *= o.opacity ?? 1;
  if (o.blend && o.blend !== 'source-over') ctx.globalCompositeOperation = o.blend;
  if (o.kind === 'raster') {
    const dx = o.dx || 0, dy = o.dy || 0;
    ctx.drawImage(o.canvas, dx, dy);
    // while the layer is being moved, the pixels kept outside the canvas come along
    if ((dx || dy || o.withOutside) && o.outside) ctx.drawImage(o.outside.canvas, o.outside.x + dx, o.outside.y + dy);
    ctx.restore(); return;
  }
  if (o.corners) { drawPerspectiveWarp(ctx, o.canvas, o.corners); if (o.insetBorder) insetBorder(ctx, o, o.corners); ctx.restore(); return; }
  ctx.save();
  ctx.translate(o.cx, o.cy);
  ctx.rotate(o.rot);
  ctx.scale(o.sx, o.sy);
  ctx.drawImage(o.canvas, -o.canvas.width / 2, -o.canvas.height / 2);
  ctx.restore();
  if (o.insetBorder) {
    const w = o.canvas.width / 2, hh = o.canvas.height / 2, c = Math.cos(o.rot), sn = Math.sin(o.rot);
    insetBorder(ctx, o, [[-w, -hh], [w, -hh], [w, hh], [-w, hh]].map(([x, y]) => ({ x: o.cx + x * o.sx * c - y * o.sy * sn, y: o.cy + x * o.sx * sn + y * o.sy * c })));
  }
  ctx.restore();
}
/** Reference Inset: a thin black frame along the inset's edges (drawn inside them, in document pixels). */
function insetBorder(ctx, o, pts) {
  const lw = o.insetBorderWidth || 3;
  const cx = pts.reduce((a, p) => a + p.x, 0) / 4, cy = pts.reduce((a, p) => a + p.y, 0) / 4;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.beginPath();
  pts.forEach((p, i) => {   // pull each corner half a line width towards the centre, so the frame sits inside
    const d = Math.hypot(p.x - cx, p.y - cy) || 1, k = (lw / 2) * Math.SQRT2 / d;
    const x = p.x + (cx - p.x) * k, y = p.y + (cy - p.y) * k;
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  });
  ctx.closePath();
  ctx.lineWidth = lw; ctx.lineJoin = 'miter'; ctx.strokeStyle = '#000';
  ctx.stroke();
  ctx.restore();
}
/** Is a Reference Inset showing (visible, and its group too)? Then "reference inset" joins the prompt. */
E.hasVisibleInset = () => !!E.doc?.layers.some((L) => L.sub === 'inset' && L.visible && (!L.group || E.group(L.group)?.visible !== false));
// ------------------------------------------------------------------ pixels outside the canvas
// A pixel layer's canvas covers the image. Pixels moved past the edge are not thrown away: they are kept
// in L.outside = { canvas, x, y } (the doc area of it stays clear) and come back when moved in again.

/** The whole layer, inside and outside the image: { canvas, x, y } in document coordinates. */
export function layerFull(L) {
  const o = L.outside;
  if (!o) return { canvas: L.canvas, x: 0, y: 0 };
  const x0 = Math.min(0, o.x), y0 = Math.min(0, o.y);
  const x1 = Math.max(E.doc.w, o.x + o.canvas.width), y1 = Math.max(E.doc.h, o.y + o.canvas.height);
  const c = makeCanvas(x1 - x0, y1 - y0), cx = c.getContext('2d');
  cx.drawImage(o.canvas, o.x - x0, o.y - y0);
  cx.drawImage(L.canvas, -x0, -y0);
  return { canvas: c, x: x0, y: y0 };
}
/** Put a whole-layer picture back: new canvas for the image area, the rest (if any) kept outside. */
export function splitFull(full, x, y, size = null) {
  const W = size ? size.w : E.doc.w, H = size ? size.h : E.doc.h;
  const inside = makeCanvas(W, H);
  inside.getContext('2d').drawImage(full.canvas, x, y);
  let outside = null;
  if (x < 0 || y < 0 || x + full.canvas.width > W || y + full.canvas.height > H) {
    const t = makeCanvas(full.canvas.width, full.canvas.height), tx = t.getContext('2d');
    tx.drawImage(full.canvas, 0, 0);
    tx.clearRect(-x, -y, W, H);   // the image area lives in the layer canvas
    const b = alphaBox(t);
    if (b) {
      const c = makeCanvas(b.w, b.h);
      c.getContext('2d').drawImage(t, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
      outside = { canvas: c, x: x + b.x, y: y + b.y };
    }
  }
  return { canvas: inside, outside };
}
/** Bounding box of non-transparent pixels. */
export function alphaBox(canvas) {
  const w = canvas.width, hh = canvas.height;
  if (!w || !hh) return null;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, hh).data;
  let x0 = w, y0 = hh, x1 = -1, y1 = -1;
  for (let y = 0; y < hh; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) if (d[row + x * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Move snapping: edges within a few screen pixels of the image edges stick to them (Alt: no snapping). */
export const snapPrefs = Object.assign({ edges: true }, lsGet('ndws.snap.v1', {}));
export const saveSnap = () => lsSet('ndws.snap.v1', snapPrefs);
E.snapDelta = (b, dx, dy) => {
  if (!snapPrefs.edges || E.keys.alt || !b) return [dx, dy];
  const tol = 8 / E.view.zoom;
  const best = (pos, size, d, max) => {
    let out = d, bd = tol;
    for (const [edge, target] of [[pos, 0], [pos + size, max], [pos, max], [pos + size, 0]]) {
      const diff = target - (edge + d);
      if (Math.abs(diff) < bd) { bd = Math.abs(diff); out = d + diff; }
    }
    return out;
  };
  return [Math.round(best(b.x, b.w, dx, E.doc.w)), Math.round(best(b.y, b.h, dy, E.doc.h))];
};
E.objBounds = (o) => objBounds(o);
export function objBounds(o) {
  if (o.kind === 'raster') return { x: 0, y: 0, w: E.doc.w, h: E.doc.h };
  if (o.corners) {
    const xs = o.corners.map((p) => p.x), ys = o.corners.map((p) => p.y);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }
  const hw = (o.canvas.width * Math.abs(o.sx)) / 2, hh = (o.canvas.height * Math.abs(o.sy)) / 2;
  const c = Math.abs(Math.cos(o.rot)), s = Math.abs(Math.sin(o.rot));
  const ex = hw * c + hh * s, ey = hw * s + hh * c;
  return { x: o.cx - ex, y: o.cy - ey, w: ex * 2, h: ey * 2 };
}

/** Visible layers flattened into one canvas. */
export function flatten({ exclude = null, only = null } = {}) {
  const c = makeCanvas(E.doc.w, E.doc.h);
  const x = c.getContext('2d');
  drawStack(x, { exclude, only });
  return c;
}
E.composite = () => (compCache ||= flatten());
E.drawLayer = (ctx, L) => drawObj(ctx, L);
E.newRasterLayer = newRasterLayer;
E.flatten = flatten;

// ------------------------------------------------------------------ view helpers

E.requestDraw = () => {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
};
E.toDoc = (e) => {
  const r = viewCv.getBoundingClientRect();
  return { x: (e.clientX - r.left - E.view.panX) / E.view.zoom, y: (e.clientY - r.top - E.view.panY) / E.view.zoom };
};
E.toScreen = (x, y) => {
  const r = viewCv.getBoundingClientRect();
  return { x: r.left + E.view.panX + x * E.view.zoom, y: r.top + E.view.panY + y * E.view.zoom };
};
E.viewRect = () => viewCv.getBoundingClientRect();
E.viewEl = () => viewEl;
E.status = (t) => { statusEl.textContent = t || ''; };
E.refreshPanel = () => renderPanel();
E.refreshOptions = () => renderQuick();
E.unfoldTools = () => showSideTab('tool');
let hudAnchor = null;
E.setHud = (content, anchorDoc) => {
  if (!hudEl) return;
  clear(hudEl);
  if (!content) { hudEl.classList.add('hidden'); return; }
  hudEl.append(...[content].flat());
  hudEl.classList.remove('hidden');
  hudAnchor = anchorDoc || null;
  placeHud();
};
function placeHud() {
  if (hudEl.classList.contains('hidden')) return;
  const vr = viewEl.getBoundingClientRect();
  let x = 12, y = 12;
  if (hudAnchor) { const s = E.toScreen(hudAnchor.x, hudAnchor.y); x = s.x - vr.left - hudEl.offsetWidth / 2; y = s.y - vr.top + 14; }
  hudEl.style.left = clamp(x, 6, vr.width - hudEl.offsetWidth - 6) + 'px';
  hudEl.style.top = clamp(y, 6, vr.height - hudEl.offsetHeight - 6) + 'px';
}

export function captureRect(canvas, x, y, w, hh) {
  const c = makeCanvas(w, hh);
  c.getContext('2d').drawImage(canvas, x, y, w, hh, 0, 0, w, hh);
  return c;
}
/** Put a saved region back. ('copy' compositing would clear everything outside the region.) */
/** Round brush outline with a small centre mark, in screen space. */
export function drawOutline(ctx, x, y, docSize, color = '#fff', dashed = false) {
  const s = E.toScreen(x, y), r = E.viewRect();
  const cx = s.x - r.left, cy = s.y - r.top, rad = Math.max(1.5, (docSize * E.view.zoom) / 2);
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(0,0,0,.72)'; ctx.lineWidth = 3; ctx.stroke();
  ctx.strokeStyle = color; ctx.lineWidth = 1.4;
  if (dashed) ctx.setLineDash([4, 3]);
  ctx.stroke();
  ctx.setLineDash([]);
  // centre mark, so the exact spot is visible with big brushes
  ctx.fillStyle = 'rgba(0,0,0,.72)'; ctx.fillRect(cx - 2, cy - 2, 4, 4);
  ctx.fillStyle = color; ctx.fillRect(cx - 1, cy - 1, 2, 2);
  ctx.restore();
}
/** Cursor for outline tools: the outline replaces the arrow once it is big enough to aim with. */
export const outlineCursor = (docSize) => (docSize * E.view.zoom >= 9 ? 'none' : 'crosshair');
export function putRect(cv, img, x, y) {
  const ctx = cv.getContext('2d');
  ctx.save();
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  ctx.clearRect(x, y, img.width, img.height);
  ctx.drawImage(img, x, y);
  ctx.restore();
}
export function clampRect(x, y, w, hh) {
  const x0 = clamp(Math.floor(x), 0, E.doc.w), y0 = clamp(Math.floor(y), 0, E.doc.h);
  const x1 = clamp(Math.ceil(x + w), 0, E.doc.w), y1 = clamp(Math.ceil(y + hh), 0, E.doc.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

// ------------------------------------------------------------------ undo

function pushEntry(entry) {
  flushCoalesce();
  E.undoStack.push(entry);
  if (E.undoStack.length > MAX_UNDO) E.undoStack.shift();
  E.redoStack.length = 0;
  updateUndoButtons();
}
/** Record a pixel edit on a layer (id / layer / 'active') or 'mask'. Call before editing; call commit() after. */
E.beginEdit = (target, rect) => {
  const t = resolve(target);
  if (!t) return () => {};
  const r = rect ? clampRect(rect.x - 1, rect.y - 1, rect.w + 2, rect.h + 2) : { x: 0, y: 0, w: E.doc.w, h: E.doc.h };
  if (!r) return () => {};
  const before = captureRect(t.canvas, r.x, r.y, r.w, r.h);
  return (label = 'edit') => {
    const after = captureRect(t.canvas, r.x, r.y, r.w, r.h);
    pushEntry({ kind: 'rect', target: t.id, ...r, before, after, label });
    if (t.id === 'mask') E.maskChanged(); else { E.changed(); E.emit('pixels', t.id); }
  };
};
E.pushRect = (target, r, before, label = 'edit') => {
  const t = resolve(target);
  const after = captureRect(t.canvas, r.x, r.y, r.w, r.h);
  pushEntry({ kind: 'rect', target: t.id, ...r, before, after, label });
  if (t.id === 'mask') E.maskChanged(); else { E.changed(); E.emit('pixels', t.id); }
};
E.pushCustom = (undo, redo, label = 'edit') => pushEntry({ kind: 'custom', undo, redo, label });

function applyEntry(en, dir) {
  if (en.kind === 'rect') {
    const cv = en.target === 'mask' ? E.doc.mask : E.layer(en.target)?.canvas;
    if (cv) {
      putRect(cv, dir === 'undo' ? en.before : en.after, en.x, en.y);
    }
    if (en.target === 'mask') E.maskChanged(); else { E.changed(); E.emit('pixels', en.target); }
  } else if (en.kind === 'custom') (dir === 'undo' ? en.undo : en.redo)();
  else if (en.kind === 'doc') { E.doc = dir === 'undo' ? en.before : en.after; E.maskChanged(); E.changed(); E.emit('doc'); E.emit('layers'); E.fit(); }
  E.refreshPanel();
  E.requestDraw();
}
E.undo = () => {
  if (E.tool?.onUndo?.()) return;
  flushCoalesce();
  const en = E.undoStack.pop();
  if (!en) return;
  applyEntry(en, 'undo');
  E.redoStack.push(en);
  E.status('Undo: ' + en.label);
  updateUndoButtons();
};
E.redo = () => {
  flushCoalesce();
  const en = E.redoStack.pop();
  if (!en) return;
  applyEntry(en, 'redo');
  E.undoStack.push(en);
  E.status('Redo: ' + en.label);
  updateUndoButtons();
};
let undoBtn, redoBtn;
function updateUndoButtons() { if (undoBtn) { undoBtn.disabled = !E.undoStack.length; redoBtn.disabled = !E.redoStack.length; } }

// ------------------------------------------------------------------ rendering

let checker = null;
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
  if (viewCv.width !== Math.round(cw * dpr) || viewCv.height !== Math.round(ch * dpr)) { viewCv.width = Math.round(cw * dpr); viewCv.height = Math.round(ch * dpr); }
  const x = vctx;
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.clearRect(0, 0, viewCv.width, viewCv.height);
  const { zoom, panX, panY } = E.view;
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.save(); x.fillStyle = checkerPattern(x); x.fillRect(panX, panY, E.doc.w * zoom, E.doc.h * zoom); x.restore();
  x.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * panX, dpr * panY);
  x.imageSmoothingEnabled = zoom < 2;
  x.imageSmoothingQuality = 'high';
  drawStack(x, { draw: (cx, L) => {
    const isActive = L.id === E.doc.activeId;
    const sub = isActive ? E.tool?.previewLayer?.(L) : null;
    if (sub) drawObj(cx, { ...L, canvas: sub });
    else drawObj(cx, L);
    if (isActive) E.tool?.drawAboveLayer?.(cx, L);
  } });
  if (maskDisplay.visible()) maskDisplay.draw(x, E.tool?.previewMask?.());
  if (!E.charPos) drawAreaOverlay(x);
  if (E.charPos) {
    x.fillStyle = 'rgba(0,0,0,.62)';
    x.fillRect(0, 0, E.doc.w, E.doc.h);
    drawCharMarkers(x);
  } else E.tool?.drawOverlay?.(x);
  guides.draw(x);
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!E.charPos) E.tool?.drawScreen?.(x);
  x.strokeStyle = 'rgba(0,0,0,.35)'; x.lineWidth = 1;
  x.strokeRect(panX - 0.5, panY - 0.5, E.doc.w * zoom + 1, E.doc.h * zoom + 1);
  placeHud();
  statusPos();
}
let lastPos = null;
function statusPos() {
  if (!lastPos || !E.doc) return;
  const L = E.active();
  const extra = E.tool?.statusText?.() || '';
  statusEl.textContent = `${Math.round(lastPos.x)}, ${Math.round(lastPos.y)} · ${Math.round(E.view.zoom * 100)}% · ${E.doc.w}×${E.doc.h}${L ? ' · ' + L.name : ''}${extra ? ' · ' + extra : ''}`;
}

E.fit = () => {
  const cw = viewEl.clientWidth, ch = viewEl.clientHeight;
  // keep the image clear of the floating tool and colour boxes when there is room for it
  let left = 0;
  let right = 0;
  if (cw - left - right < cw * 0.55) left = right = 0;
  const aw = cw - left - right;
  const z = Math.min((aw - 40) / E.doc.w, (ch - 40) / E.doc.h, 4);
  E.view.zoom = z; E.view.panX = left + (aw - E.doc.w * z) / 2; E.view.panY = (ch - E.doc.h * z) / 2;
  E.requestDraw();
};
E.zoomAt = (sx, sy, factor) => {
  const v = E.view, nz = clamp(v.zoom * factor, 0.05, 32);
  v.panX = sx - (sx - v.panX) * (nz / v.zoom); v.panY = sy - (sy - v.panY) * (nz / v.zoom); v.zoom = nz;
  E.requestDraw();
};

// ------------------------------------------------------------------ input

const pointers = new Map();
let pan = null, pinch = null, spaceHeld = false, toolPointer = null, toolPointerType = null, markerDrag = null;

// Mouse, stylus and fingers work independently: the mouse and the pen always use the tool (whichever
// moved last simply takes over), a stroke in progress ignores the other devices (palm on the screen,
// mouse bumped while drawing), and fingers pan / pinch-zoom or paint depending on the touch mode.
// Auto: fingers paint until a pen is used, then they pan.
let penSeen = lsGet('ndws.penSeen', false);
export const touchMode = () => state.settings.touchMode || (state.settings.penOnly ? 'pan' : 'auto');
const fingersPan = () => { const m = touchMode(); return m === 'pan' || (m === 'auto' && penSeen); };
function wantsPan(e) {
  if (e.button === 1 || spaceHeld) return true;
  return e.pointerType === 'touch' && fingersPan() && !E.tool?.allowMouse;
}
const pressure = (e) => (e.pointerType === 'pen' ? (e.pressure > 0 ? e.pressure : 0.5) : 1);

const capture = (e) => { try { viewCv.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ } };
let hovering = false;
function leaveCanvas() {
  if (!hovering) return;
  hovering = false;
  E.tool?.onLeave?.();
  E.requestDraw();
}
/** System cursor: hidden only while a brush outline is drawn in its place and big enough to aim with. */
function syncCursor() {
  if (!viewEl || E.charPos) return;
  const t = E.tool;
  const c = pan ? 'grabbing' : spaceHeld ? 'grab' : typeof t?.cursor === 'function' ? t.cursor() : t?.cursor || 'crosshair';
  if (viewEl.style.cursor !== c) viewEl.style.cursor = c;
}
E.syncCursor = syncCursor;
function onPointerDown(e) {
  viewEl.focus({ preventScroll: true });
  if (e.pointerType === 'pen' && !penSeen) { penSeen = true; lsSet('ndws.penSeen', true); syncTouchBtn(); }
  // a stroke is running with another device: leave it alone (palm rejection; also mouse vs pen)
  if (toolPointer != null && toolPointer !== e.pointerId && pointers.has(toolPointer) && !(e.pointerType === 'touch' && toolPointerType === 'touch')) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (e.pointerType === 'touch' && pointers.size >= 2) {
    if (toolPointer != null) { E.tool?.onCancel?.(); toolPointer = null; }
    // a one-finger pan in progress ends here — left running, it would snap the view back to where the
    // pan started (scaled by the new zoom) as soon as the pinch ends
    pan = null;
    pinch = pinchState();
    capture(e);
    return;
  }
  if (wantsPan(e)) { pan = { id: e.pointerId, x: e.clientX, y: e.clientY, px: E.view.panX, py: E.view.panY }; capture(e); e.preventDefault(); return; }
  if (e.button === 2) return;
  if (E.charPos) {
    const hit = markerAt(E.toDoc(e));
    if (hit) { e.preventDefault(); capture(e); markerDrag = { c: hit, id: e.pointerId }; }
    return;
  }
  if (!E.tool) return;
  e.preventDefault();
  capture(e);
  toolPointer = e.pointerId; toolPointerType = e.pointerType;
  E.tool.onDown?.(E.toDoc(e), e, pressure(e));
}
/** Pinch from two touch points (the given pointer ids, or the first two down). */
function pinchState(ids = null) {
  const ent = ids ? ids.map((id) => [id, pointers.get(id)]).filter(([, p]) => p) : [...pointers.entries()].slice(0, 2);
  if (ent.length < 2) return null;
  const [[ia, a], [ib, b]] = ent;
  return { ids: [ia, ib], d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
}
function onPointerMove(e) {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch) {
    if (!pinch.ids.includes(e.pointerId)) return;
    const q = pinchState(pinch.ids);
    if (!q) return;
    const r = viewCv.getBoundingClientRect();
    E.view.panX += q.cx - pinch.cx; E.view.panY += q.cy - pinch.cy;
    if (pinch.d > 4) E.zoomAt(q.cx - r.left, q.cy - r.top, q.d / pinch.d);
    else E.requestDraw();
    pinch = q;
    return;
  }
  if (markerDrag && markerDrag.id === e.pointerId) {
    const p = E.toDoc(e);
    markerDrag.c.x = +clamp(p.x / E.doc.w, 0, 1).toFixed(3);
    markerDrag.c.y = +clamp(p.y / E.doc.h, 0, 1).toFixed(3);
    E.requestDraw();
    return;
  }
  if (pan && e.pointerId === pan.id) {   // only the finger / button that pans moves the view
    E.view.panX = pan.px + e.clientX - pan.x; E.view.panY = pan.py + e.clientY - pan.y; E.requestDraw(); return;
  }
  const p = E.toDoc(e);
  lastPos = p;
  hovering = true;
  syncCursor();
  if (E.charPos) { viewEl.style.cursor = markerAt(p) ? 'grab' : 'default'; E.requestDraw(); return; }
  if (toolPointer === e.pointerId) {
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const ce of (evs.length ? evs : [e])) E.tool?.onMove?.(E.toDoc(ce), ce, pressure(ce));
  } else E.tool?.onHover?.(p, e);
  E.requestDraw();
}
function onPointerUp(e) {
  pointers.delete(e.pointerId);
  if (pinch) {
    if (pointers.size >= 2) { pinch = pinchState(); return; }   // a third finger lifted: go on with the other two
    pinch = null;
    // one finger stays down: it carries on panning from where it is now (no jump), if fingers pan
    const [rest] = [...pointers.entries()];
    if (rest && fingersPan()) pan = { id: rest[0], x: rest[1].x, y: rest[1].y, px: E.view.panX, py: E.view.panY };
    return;
  }
  if (markerDrag && markerDrag.id === e.pointerId) {
    const c = markerDrag.c;
    markerDrag = null;
    if (!modelByKey(state.gen.modelKey).caps.freeformPosition) { c.x = snapCell(c.x); c.y = snapCell(c.y); }
    if (!state.gen.useCoords) setGen({ useCoords: true }, 'editor');   // emits, so every view shows "Manual"
    touchGen('characters');
    events.emit('gen', { characters: 'reload' });
    renderPosBox();
    E.requestDraw();
    return;
  }
  if (pan && e.pointerId === pan.id) { pan = null; return; }
  if (toolPointer === e.pointerId) { toolPointer = null; E.tool?.onUp?.(E.toDoc(e), e); E.requestDraw(); }
}
function onWheel(e) {
  e.preventDefault();
  const r = viewCv.getBoundingClientRect();
  if (state.settings.wheelZoom || e.ctrlKey) E.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.pow(1.0015, -e.deltaY * (e.deltaMode ? 30 : 1)));
  else { E.view.panX -= e.deltaX; E.view.panY -= e.deltaY; E.requestDraw(); }
}

// Keys go through the rebindable hotkeys (Settings → Hotkeys); only a tool's own fixed keys (arrows,
// Enter, Delete in a selection, …) are handled by the tool itself.
/** The tool's current hotkey text (Settings → Hotkeys), or '' */
function toolKeyText(t) { const k = hotkeys.actionById('tool.' + t.id) && hotkeys.keysOf('tool.' + t.id)[0]; return k ? hotkeys.label(k) : ''; }
const keyScopes = () => [`tool:${E.tool?.id}`, 'canvas', 'global'];
function onKey(e) {
  if (!root || root.hidden) return;
  E.keys.shift = e.shiftKey; E.keys.alt = e.altKey; E.keys.ctrl = e.ctrlKey || e.metaKey;
  if (e.type === 'keyup') { hotkeys.keyUp(e); E.tool?.onKeyUp?.(e); return; }
  if (isTyping() || document.querySelector('.modal-wrap, .popup-menu')) return;
  if (hotkeys.dispatch(e, keyScopes(), { early: true })) return;
  if (E.tool?.onKey?.(e)) { e.preventDefault(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') { pasteFromClipboard(); e.preventDefault(); return; }
  if (hotkeys.dispatch(e, keyScopes(), { early: false })) return;
  if (e.key === 'Escape' && !e.ctrlKey) { if (E.charPos) { toggleCharPos(false); return; } if (E.tool?.hidden) { setTool(E.prevTool && !E.tools[E.prevTool]?.hidden ? E.prevTool : 'brush'); } }
}
const toolKey = (id, then) => () => { if (E.tool?.id !== id) setTool(id); then?.(); };
hotkeys.on('undo', () => E.undo());
hotkeys.on('redo', () => E.redo());
// 'generate' is handled in main.js: the sidebar routes it to the canvas while the canvas is open
hotkeys.on('save', () => saveProject(false));
hotkeys.on('saveAs', () => saveProject(true));
hotkeys.on('open', () => openFromDisk());
hotkeys.on('export', () => openExportDialog(E, E.projectName));
hotkeys.on('panHold', () => { spaceHeld = true; syncCursor(); }, () => { spaceHeld = false; syncCursor(); });
hotkeys.on('fit', () => E.fit());
const zoomCenter = (f) => { const r = viewCv.getBoundingClientRect(); E.zoomAt(r.width / 2, r.height / 2, f); };
hotkeys.on('zoomIn', () => zoomCenter(1.25));
hotkeys.on('zoomOut', () => zoomCenter(0.8));
hotkeys.on('sideTab', () => showSideTab(sidebarCanvas.tab === 'tool' ? 'prompt' : 'tool'));
hotkeys.on('maskView', () => { maskDisplay.toggle(); E.refreshPanel(); });
hotkeys.on('tool.brush', () => { if (E.tool?.id === 'brush') brushKeys.preset('last'); else setTool('brush'); });
hotkeys.on('tool.fill', () => { setTool('brush'); brushKeys.preset('fill'); });
// shared by brush and mask
const sizeOrEraser = (b, m, id) => () => { if (E.tool?.id === 'brush') b(); else if (E.tool?.id === 'mask') m(); else if (E.tool?.hotkey) return E.tool.hotkey(id); else return false; };
hotkeys.on('sizeDown', sizeOrEraser(() => brushKeys.sizeDown(), () => maskKeys.sizeDown(), 'sizeDown'));
hotkeys.on('sizeUp', sizeOrEraser(() => brushKeys.sizeUp(), () => maskKeys.sizeUp(), 'sizeUp'));
hotkeys.on('eraser', sizeOrEraser(() => brushKeys.eraser(), () => maskKeys.eraser()));   // a toggle: again → back
hotkeys.on('tool.mask', () => { if (E.tool?.id === 'mask') setTool(E.prevTool && E.prevTool !== 'mask' ? E.prevTool : 'brush'); else setTool('mask'); });
hotkeys.on('tool.area', () => { if (E.tool?.id === 'mask') maskKeys.areaToggle(); else E.editArea?.(); });
hotkeys.on('tool.select', toolKey('select', () => E.emit('selectShape', 'rect')));
hotkeys.on('tool.wand', toolKey('select', () => E.emit('selectShape', 'wand')));
for (const t of ['move', 'text', 'bubble', 'shapes', 'stamps', 'fx']) hotkeys.on('tool.' + t, toolKey(t));
hotkeys.on('layer.new', () => E.emit('layerCmd', 'new'));
hotkeys.on('layer.duplicate', () => E.emit('layerCmd', 'duplicate'));
hotkeys.on('layer.group', () => E.emit('layerCmd', 'groupNew'));
hotkeys.on('layer.mergeDown', () => E.emit('layerCmd', 'mergeDown'));
hotkeys.on('layer.transform', () => { setTool('move'); E.emit('layerCmd', 'transform'); });

// ------------------------------------------------------------------ character positions (dimmed view)

const MARKER_COLORS = ['#ff8fb1', '#66d9e8', '#ffd479', '#8ce99a', '#d0a2ff', '#ff9f80', '#91a7ff', '#ffb0d8'];
const snapCell = (v) => +Math.min(0.9, Math.max(0.1, Math.round((v - 0.1) / 0.2) * 0.2 + 0.1)).toFixed(1);
const posChars = () => state.gen.characters.filter((c) => c.enabled);
function markerAt(p) {
  const r = 18 / E.view.zoom;
  return [...posChars()].reverse().find((c) => Math.hypot(c.x * E.doc.w - p.x, c.y * E.doc.h - p.y) <= r) || null;
}
function drawCharMarkers(x) {
  const z = E.view.zoom, W = E.doc.w, H = E.doc.h;
  const free = modelByKey(state.gen.modelKey).caps.freeformPosition;
  x.save();
  if (!free) {
    x.strokeStyle = 'rgba(255,255,255,.5)'; x.lineWidth = 1 / z; x.setLineDash([4 / z, 4 / z]);
    x.beginPath();
    for (let i = 1; i < 5; i++) { x.moveTo((W * i) / 5, 0); x.lineTo((W * i) / 5, H); x.moveTo(0, (H * i) / 5); x.lineTo(W, (H * i) / 5); }
    x.stroke(); x.setLineDash([]);
  }
  const auto = !state.gen.useCoords;
  state.gen.characters.forEach((c, i) => {
    if (!c.enabled) return;
    const cx = c.x * W, cy = c.y * H, r = 15 / z, col = MARKER_COLORS[i % MARKER_COLORS.length];
    x.globalAlpha = auto ? 0.6 : 1;
    x.shadowColor = col; x.shadowBlur = 16 / z;
    x.fillStyle = col; x.strokeStyle = '#fff'; x.lineWidth = 2.5 / z;
    x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fill(); x.stroke();
    x.shadowBlur = 0;
    x.fillStyle = '#111'; x.font = `800 ${13 / z}px system-ui`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(String(i + 1), cx, cy + 0.5 / z);
    const label = (c.name || `Character ${i + 1}`).slice(0, 24);
    x.font = `600 ${12 / z}px system-ui`;
    const tw = x.measureText(label).width + 12 / z;
    x.fillStyle = 'rgba(0,0,0,.85)';
    x.fillRect(cx - tw / 2, cy + r + 4 / z, tw, 18 / z);
    x.fillStyle = col; x.fillText(label, cx, cy + r + 13 / z);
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
    !posChars().length ? h('div.small.muted', 'No enabled characters. Add them under Characters in the sidebar.') : null,
    seg([['ai', "AI's choice"], ['manual', 'Manual']], state.gen.useCoords ? 'manual' : 'ai', (v) => { setGen({ useCoords: v === 'manual' }); events.emit('gen', { characters: 'reload' }); E.requestDraw(); }),
    h('div.small.muted', free ? 'Drag the pins anywhere (V5 free positioning).' : 'Drag the pins; they snap to the 5×5 grid of V4 / V4.5.'),
    h('button.btn.small', { on: { click: () => toggleCharPos(false) } }, 'Done (Esc)'));
}
export function toggleCharPos(on = !E.charPos) {
  E.charPos = on;
  posBtn?.classList.toggle('on', on);
  viewEl?.classList.toggle('charpos', on);
  if (on) E.setHud(null);
  renderNode();
  renderPosBox();
  E.requestDraw();
}
events.on('gen', (p) => { if (E.charPos && (p.characters || p.modelKey || p.useCoords != null)) { renderPosBox(); E.requestDraw(); } });
events.on('positions', (on) => { if (root && !root.hidden) toggleCharPos(on); });

// ------------------------------------------------------------------ helpers for tools

/** Place a canvas as a new object layer (used by paste, cut/copy, stamps). */
E.startFloating = (obj, opts = {}) => {
  E.addLayer(makeObj(obj.canvas, obj.cx, obj.cy, { ...obj, id: uid(), kind: 'object' }), { label: 'Add ' + (obj.name || 'object') });
  if (opts.tool !== false) setTool('move');
};
/** Bake an object's pixels into the active raster layer. */
export function bakeObj(o, label = 'Stamp copy') {
  const L = E.rasterTarget();
  const commit = E.beginEdit(L.id, objBounds(o));
  drawObj(L.canvas.getContext('2d'), { ...o, visible: true, opacity: o.opacity ?? 1 });
  commit(label);
}

// ------------------------------------------------------------------ tools

let inPanel = false;
const COLOR_TOOLS = new Set(['brush', 'text', 'bubble', 'shapes', 'fx']);
const TOOLS = [brushTool, maskTool, areaTool, selectTool, moveTool, textTool, bubbleTool, shapesTool, stampsTool, fxTool, rulerTool];
/** Pick a tool. Its options open in the sidebar (show: false keeps the sidebar as it is). */
export function setTool(id, { show = true } = {}) {
  const t = E.tools[id];
  if (!t) return;
  if (show && !t.hidden && root && !root.hidden && sidebarCanvas.active) showSideTab('tool');
  if (E.tool === t) return;
  flushCoalesce();
  if (E.tool) E.prevTool = E.tool.id;
  E.tool?.deactivate?.();
  E.tool = t;
  E.setHud(null);
  t.activate?.();
  ribbonEl.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === id));
  syncCursor();
  renderPanel();
  renderNode();
  E.requestDraw();
}
E.setTool = setTool;

/** Small floating settings for the current tool at the top left of the canvas (e.g. mask brush size). */
let nodeEl = null;
function renderNode() {
  if (!nodeEl) return;
  clear(nodeEl);
  if (E.doc && !E.charPos) E.tool?.node?.(nodeEl);
  nodeEl.classList.toggle('hidden', !nodeEl.childElementCount);
}
E.refreshNode = renderNode;

/** Tool options live in a floating box over the canvas that folds open downwards (no inner scrolling
 *  unless it would run past the bottom of the view). Quick settings first, details below. */
function renderPanel() {
  if (!toolPanel || !E.doc) return;
  const t = E.tool;
  if (!t) return;
  clear(tbHead);
  tbHead.append(h('span.tb-ic', t.icon), h('b.tb-title', t.label + ' options'), toolKeyText(t) ? h('kbd', toolKeyText(t)) : null, h('span.grow'),
    t.help ? h('button.icon-btn.sm', { title: 'How it works', on: { click: (e) => { e.stopPropagation(); toast(t.help, { ms: 10000 }); } } }, '?') : null);
  const sc = toolPanel.parentElement, keep = sc?.scrollTop || 0;
  inPanel = true; renderQuick(); inPanel = false;
  // tools that paint with colours get the colour wheel in their options (after the quick settings)
  if (COLOR_TOOLS.has(t.id)) { if (colorBox.el.nextSibling !== tbDetail) toolPanel.insertBefore(colorBox.el, tbDetail); }
  else colorBox.el.remove();
  clear(tbDetail);
  t.panel?.(tbDetail);
  tbDetail.classList.toggle('hidden', !tbDetail.childElementCount);
  autoColorTarget(toolPanel);
  if (sc) sc.scrollTop = keep;
  syncTabLabel();
  renderNode();
  E.emit('panel');
}
function renderQuick() {
  if (!tbQuick || !E.doc) return;
  clear(tbQuick);
  E.tool?.options?.(tbQuick);
  tbQuick.classList.toggle('hidden', !tbQuick.childElementCount);
  if (!inPanel) renderNode();
  if (!inPanel && toolPanel) autoColorTarget(toolPanel);
}

// ------------------------------------------------------------------ build UI

function build() {
  root = document.getElementById('editor');
  clear(root);
  titleEl = h('span.title', 'Canvas');
  undoBtn = h('button.icon-btn', { title: 'Undo (Ctrl+Z)', on: { click: () => E.undo() } }, '↶');
  redoBtn = h('button.icon-btn', { title: 'Redo (Ctrl+Y)', on: { click: () => E.redo() } }, '↷');
  posBtn = h('button.btn.small', { title: 'Show and move the character positions on the image', on: { click: () => toggleCharPos() } }, '📍 Positions');
  touchBtn = h('button.btn.small', { on: { click: cycleTouchMode } });
  syncTouchBtn();
  const top = h('div.ed-top',
    h('button.btn.small', { title: 'Leave the canvas', on: { click: () => closeEditor() } }, '← Back'),
    h('button.icon-btn', { title: 'Show / hide the sidebar', on: { click: () => toggleSidebar() } }, '◧'),
    titleEl, undoBtn, redoBtn,
    h('button.icon-btn', { title: 'Fit to screen (Shift+F)', on: { click: () => E.fit() } }, '⤢'),
    h('button.icon-btn', { title: 'Zoom 100%', on: { click: () => { const r = viewEl.getBoundingClientRect(); E.zoomAt(r.width / 2, r.height / 2, 1 / E.view.zoom); } } }, '1:1'),
    h('span.grow'),
    touchBtn, guides.buttons(), posBtn,
    h('button.btn.small', { title: 'Extend or crop the canvas to a NovelAI size', on: { click: () => extendFromEditor() } }, '⤡ Extend'),
    h('button.btn.small', { title: 'Use as Image2Image base in the sidebar and close', on: { click: () => useAsBase() } }, '🖼️ As base'),
    h('button.btn.small', { title: 'Open a project (.xcf) or an image (Ctrl+O)', on: { click: () => openFromDisk() } }, '📂'),
    h('button.btn.small', { title: 'Save, export, history', on: { click: (e) => popupMenu(e.currentTarget, [
      { label: '💾 Save project (.xcf)   Ctrl+S', fn: () => saveProject(false) },
      { label: '💾 Save project as…   Ctrl+Shift+S', fn: () => saveProject(true) },
      { sep: true },
      { label: '🖼️ Export image…   Ctrl+Shift+E', fn: () => openExportDialog(E, E.projectName) },
      { label: '🕘 Save flattened image to history', fn: () => saveToHistory() },
    ]) } }, '💾 Save ▾'),
    h('button.icon-btn', { title: 'Export image (PNG / JPEG / WebP)', on: { click: () => openExportDialog(E, E.projectName) } }, '⬇️'));

  ribbonEl = h('div.ed-ribbon');
  for (const t of TOOLS) {
    E.tools[t.id] = t;
    t.init?.(E);
    if (t.hidden) continue;
    ribbonEl.append(h('button.rb-tool', { dataset: { tool: t.id }, title: `${t.label}${toolKeyText(t) ? ' (' + toolKeyText(t) + ')' : ''}`, on: { click: () => setTool(t.id) } },
      h('span.rb-ic', t.icon), h('span.rb-lb', t.short || t.label)));
    if (t.sepAfter) ribbonEl.append(h('span.rb-sep'));
  }

  viewCv = h('canvas.view');
  vctx = viewCv.getContext('2d');
  hudEl = h('div.ed-hud.hidden');
  statusEl = h('div.ed-status');
  posBox = h('div.pos-box.hidden');
  tbHead = h('div.tb-head');
  tbQuick = h('div.tb-quick');
  tbDetail = h('div.tb-detail');
  toolPanel = h('div.ed-toolpanel', tbHead, tbQuick, tbDetail);
  colorBox = buildColorBox(E, { open: edUi.colorOpen, onToggle: (v) => { edUi.colorOpen = v; saveEdUi(); } });
  nodeEl = h('div.ed-node.hidden');
  viewEl = h('div.ed-view', { tabindex: 0 }, viewCv, nodeEl, hudEl, statusEl, posBox);
  layersEl = h('div.ed-layers');
  const right = h('div.ed-right', layersEl);
  promptPanel = buildCanvasCard({ getDoc: () => E.doc, getPlan: () => currentPlan(), keep: true });
  /** A linked copy of the inpaint card, for the mask tool's options. */
  E.canvasCardCopy = () => { const c = buildCanvasCard({ getDoc: () => E.doc, getPlan: () => currentPlan() }); c.render(); return c.el; };
  root.append(top, ribbonEl, viewEl, right);
  buildLayersPanel(layersEl);

  viewCv.addEventListener('pointerdown', onPointerDown);
  viewCv.addEventListener('pointermove', onPointerMove);
  viewCv.addEventListener('pointerup', onPointerUp);
  viewCv.addEventListener('pointercancel', onPointerUp);
  // The brush outline belongs to the pointer that is over the canvas right now: it goes away as soon
  // as the pointer is anywhere else (panels, overlays, outside the window, pen out of range).
  viewCv.addEventListener('pointerleave', leaveCanvas);
  document.addEventListener('pointermove', (e) => { if (hovering && e.target !== viewCv) leaveCanvas(); }, true);
  window.addEventListener('blur', leaveCanvas);
  viewCv.addEventListener('wheel', onWheel, { passive: false });
  viewCv.addEventListener('contextmenu', (e) => e.preventDefault());
  viewCv.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('keyup', onKey, true);
  new ResizeObserver(() => E.requestDraw()).observe(viewEl);
  viewEl.addEventListener('dragover', (e) => e.preventDefault());
  viewEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
    if (!f) return;
    const p = E.toDoc(e);
    // dropped images come in at their own size (not scaled to the canvas); Move can scale them afterwards
    E.addObjectLayer(await blobToCanvas(f), { name: f.name.replace(/\.[^.]+$/, '').slice(0, 30) || 'Dropped image', cx: p.x, cy: p.y, fit: false });
  });
  built = true;
}

// ------------------------------------------------------------------ generate / exit

async function runGenerate() {
  if (gen.isRunning()) return;
  flushCoalesce();
  E.tool?.beforeGenerate?.();
  const mask = gen.maskHasContent(E.doc.mask) ? E.doc.mask : null;
  // Inpainting starts from the picture underneath the 🎭 result groups: they are switched off while the
  // image for the job is made, then back on — so a low strength builds on the base image, not on the
  // last attempt. (A result you want to keep: ⤓ Merge puts it into the background first.)
  const source = mask ? withInpaintGroupsOff(() => flatten()) : flatten();
  const area = areaOf(E.doc);
  const region = area.mode !== 'whole' ? { mode: area.mode, rect: area.rect } : null;
  const rec = await gen.generate({ canvas: source, mask, region, action: mask ? 'infill' : 'img2img', kind: mask ? 'infill' : 'img2img' });
  promptPanel.update(); syncSidebar();
  if (!rec) return;
  events.emit('show', rec);
  const res = await blobToCanvas(rec.blob);
  window.desktop?.log?.(`canvas: placing ${res.width}x${res.height} into ${E.doc.w}x${E.doc.h}, ${E.doc.layers.length} layers`);
  if (res.width !== E.doc.w || res.height !== E.doc.h) {
    const prev = E.doc;
    E.doc = newDoc(res, null);
    E.doc.layers[0].name = 'Result';
    pushEntry({ kind: 'doc', before: prev, after: E.doc, label: 'Generation' });
    E.fit();
  } else {
    // the layer only holds what changed: inpaint results are cut to the masked 8×8 blocks NovelAI
    // redrew, focused / re-stitched results to their area; the rest of the layer stays clear
    const L = newRasterLayer(E.doc.w, E.doc.h, 'Result');
    L.canvas.getContext('2d').drawImage(rec.region ? rec.region.patch : res, 0, 0);
    if (rec.region) area.rect = rec.region.plan.rect;
    if (mask) clipToChanged(L.canvas, mask, rec);
    if (mask) addInpaintResult(L, inpaintSignature(area));
    else {
      // Img2Img: a full new picture on top; older layers stay underneath to compare
      L.name = `Img2Img ${E.doc.layers.filter((l) => /^Img2Img/.test(l.name)).length + 1}`;
      E.layersChange('Generation', () => { E.doc.layers.push(L); E.doc.activeId = L.id; E.doc.activeGroup = null; });
    }
    if (mask && !state.settings.keepMaskAfterInpaint) { const c = E.beginEdit('mask'); E.doc.mask.getContext('2d').clearRect(0, 0, E.doc.w, E.doc.h); c('Clear mask'); }
  }
  E.sourceId = rec.id; E.meta = rec.meta;
  E.maskChanged(); E.changed(); E.emit('doc'); E.emit('layers'); E.refreshPanel();
  window.desktop?.log?.('canvas: result placed');
  toast(mask ? 'Result added to the 🎭 Inpaint results group. Show older results to compare; ⤓ Merge puts the visible one into the background.' : 'Result added as a new layer on top. Hide it to compare.', { kind: 'ok', ms: 4500 });
}
E.generate = runGenerate;
gen.setPromptExtras(() => (root && !root.hidden && E.hasVisibleInset() ? ['reference inset'] : []));

/** Runs fn with every inpaint results group switched off, then restores their visibility. */
function withInpaintGroupsOff(fn) {
  const off = (E.doc.groups || []).filter((g) => g.kind === 'inpaint' && g.visible !== false);
  for (const g of off) g.visible = false;
  try { return fn(); } finally { for (const g of off) g.visible = true; }
}
E.withInpaintGroupsOff = withInpaintGroupsOff;

/** Cut an inpaint result to the mask blocks that were sent (8×8 blocks in generation pixels), with the soft edge. */
function clipToChanged(cv, mask, rec) {
  const plan = rec.region?.plan;
  // the soft-edged blend NovelAI's result was put back with: the layer keeps exactly that part
  if (rec.inpaintAlpha && !plan) {
    const x = cv.getContext('2d');
    x.save(); x.globalCompositeOperation = 'destination-in'; x.drawImage(rec.inpaintAlpha, 0, 0, cv.width, cv.height); x.restore();
    return;
  }
  if (plan && rec.region.quant) return;   // the focused patch is already cut out with its soft edge
  const r = plan ? plan.rect : { x: 0, y: 0, w: E.doc.w, h: E.doc.h };
  const gw = plan ? plan.gw : rec.meta?.width || E.doc.w, gh = plan ? plan.gh : rec.meta?.height || E.doc.h;
  // the mask as NovelAI got it: the area scaled to the generation size, quantised to 8×8 blocks
  const m = makeCanvas(gw, gh), mx = m.getContext('2d');
  mx.imageSmoothingQuality = 'high';
  mx.drawImage(mask, r.x, r.y, r.w, r.h, 0, 0, gw, gh);
  const blocks = gen.featherInpaint(gen.encodeMaskAlpha(m, gw, gh));
  const clip = makeCanvas(E.doc.w, E.doc.h), cx = clip.getContext('2d');
  cx.drawImage(blocks, 0, 0, gw, gh, r.x, r.y, r.w, r.h);
  const x = cv.getContext('2d');
  x.save(); x.globalCompositeOperation = 'destination-in'; x.drawImage(clip, 0, 0); x.restore();
}

/** What decides the numbering of inpaint results: the generation area and the prompt. */
function inpaintSignature(area) {
  const g = state.gen;
  return JSON.stringify([area.mode, area.mode === 'whole' ? null : area.rect, g.prompt, g.uc, g.characters.map((c) => [c.enabled, c.prompt, c.uc])]);
}
/**
 * Inpaint results collect in one 🎭 group right above the background layer: only the newest is shown (the others
 * stay to compare), numbered #1, #2… — the count restarts when the area or the prompt changes.
 */
function addInpaintResult(L, sig) {
  E.layersChange('Inpaint result', () => {
    const groups = E.doc.groups ||= [];
    let g = [...groups].reverse().find((x) => x.kind === 'inpaint');
    if (!g) {
      g = { id: 'g' + Math.random().toString(36).slice(2, 9), name: 'Inpaint results', visible: true, opacity: 1, blend: 'source-over', collapsed: false, kind: 'inpaint', count: 0, sig: null };
      groups.push(g);
    }
    if (g.sig !== sig) { g.count = 0; g.sig = sig; }
    g.count = (g.count || 0) + 1;
    g.visible = true;
    L.name = `Inpaint #${g.count}`;
    L.group = g.id;
    for (const m of E.members(g.id)) m.visible = false;   // only the new result is shown
    const mem = E.members(g.id);
    E.doc.layers.splice(mem.length ? E.doc.layers.indexOf(mem[mem.length - 1]) + 1 : aboveBackground(), 0, L);
    E.doc.activeId = L.id; E.doc.activeGroup = null;
  });
}
/** Where a new inpaint results group goes: right above the background (the bottom layer, or the whole
 *  group the bottom layer belongs to), not on top of the stack. */
function aboveBackground() {
  const A = E.doc.layers;
  if (!A.length) return 0;
  const g = E.groupOf(A[0]);
  if (!g) return 1;
  let i = 0;
  while (i < A.length && A[i].group === g.id) i++;
  return i;
}
E.addInpaintResult = addInpaintResult;
E.inpaintSignature = inpaintSignature;

// ------------------------------------------------------------------ projects

const stamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`; };
let savedAt = 0;   // undo depth when last saved, for the "unsaved changes" warning
async function saveProject(ask) {
  flushCoalesce();
  E.tool?.beforeGenerate?.();
  try {
    toast('Saving project…', { ms: 1200 });
    const bytes = await projectBytes(E);
    const r = await downloadBlob(new Blob([bytes], { type: 'image/x-xcf' }), E.projectName + '.xcf', { ask });
    if (r) { savedAt = E.undoStack.length; E.dirty = false; }
  } catch (e) { console.error(e); toast('Could not save the project: ' + e.message, { kind: 'error' }); }
}
/** Open an .xcf project (Dreamweaver or GIMP) or an image into the canvas. */
export async function openProjectFile(file) {
  const name = file.name || 'project.xcf';
  try {
    const bytes = new Uint8Array(await (file.arrayBuffer ? file.arrayBuffer() : file.data));
    if (/\.xcf$/i.test(name)) {
      const pj = await openProjectBytes(bytes, { newRasterLayer, makeObj });
      const flat = makeCanvas(pj.w, pj.h);
      openEditor({ canvas: flat, title: name, project: pj, name: name.replace(/\.xcf$/i, '') });
      if (pj.fromGimp) toast('Opened a GIMP file: its layers come in as pixel layers.', { ms: 4000 });
    } else {
      const c = await blobToCanvas(new Blob([bytes]));
      openEditor({ canvas: c, title: name, name: name.replace(/\.[^.]+$/, '') });
    }
  } catch (e) { console.error(e); toast('Could not open ' + name + ': ' + e.message, { kind: 'error' }); }
}
async function openFromDisk() {
  if (E.undoStack.length !== savedAt && !(await confirmDialog('Open another file? Unsaved changes in this canvas are lost.', 'Open'))) return;
  if (window.desktop?.openFile) {
    const f = await window.desktop.openFile(['xcf', 'png', 'jpg', 'jpeg', 'webp']);
    if (f) openProjectFile({ name: f.name, data: f.data.buffer ? f.data.buffer.slice(f.data.byteOffset, f.data.byteOffset + f.data.byteLength) : f.data });
    return;
  }
  const [f] = await pickFiles('.xcf,image/*');
  if (f) openProjectFile(f);
}

function useAsBase() {
  gen.setBase(flatten(), { mask: gen.maskHasContent(E.doc.mask) ? cloneCanvas(E.doc.mask) : null, sourceId: E.sourceId, meta: E.meta });
  closeEditor(true);
}
async function saveToHistory() {
  const rec = await gen.saveResult(await canvasToBlob(flatten()), { ...(E.meta || {}), kind: 'edit', sourceId: E.sourceId });
  E.sourceId = rec.id;
  toast('Saved to history.', { kind: 'ok' });
}
function extendFromEditor() { openExtend(flatten(), { sourceId: E.sourceId, meta: E.meta, fromEditor: true }); }

export async function closeEditor(force = false) {
  if (!force && E.undoStack.length !== savedAt && !(await confirmDialog('Close the canvas? Unsaved changes are lost (💾 Save keeps the layers as a project, 🖼️ Use as base sends the image to the sidebar).', 'Close'))) return;
  flushCoalesce();
  E.tool?.deactivate?.();
  if (E.charPos) toggleCharPos(false);
  root.hidden = true;
  sidebarCanvas.exit();
  gen.setInpaintContext(null);
  document.body.classList.remove('canvas-sb-hidden');
  events.emit('editor', false);
  events.emit('gen', { reload: true, characters: 'reload' });
}

export function openEditor({ canvas, mask = null, sourceId = null, meta = null, title = 'Canvas', area = null, project = null, name = null } = {}) {
  if (!canvas) return;
  if (!built) build();
  E.doc = newDoc(canvas, mask);
  if (project) {
    // a saved project: its own layers, mask and generation area
    E.doc = { w: project.w, h: project.h, layers: project.layers, groups: project.groups || [], activeId: project.activeId, activeGroup: null, mask: project.mask, area: project.area || undefined };
    normalizeGroups(E.doc);
    sourceId = sourceId || project.sourceId;
  }
  if (area) E.doc.area = { ...area };
  E.undoStack = []; E.redoStack = []; savedAt = 0;
  E.sourceId = sourceId; E.meta = meta;
  E.projectName = name || 'canvas_' + stamp();
  titleEl.textContent = `${title} · ${E.doc.w}×${E.doc.h}`;
  root.hidden = false;
  events.emit('editor', true);
  maskDisplay.invalidate();
  updateUndoButtons();
  E.tool?.deactivate?.();
  E.tool = null;
  setTool('mask', { show: false });   // the canvas opens on the inpaint mask tool
  sidebarCanvas.enter({ card: promptPanel.el, toolPanel, costInfo: () => promptPanel.costInfo(), generate: () => runGenerate() });
  promptPanel.open(); syncSidebar();
  E.refreshPanel();
  E.changed();
  requestAnimationFrame(() => { E.fit(); viewEl.focus(); });
  E.emit('doc'); E.emit('layers');
}
E.on('doc', () => { if (titleEl && E.doc) titleEl.textContent = `Canvas · ${E.doc.w}×${E.doc.h}`; });
/** Mask / area changed: canvas card, inpaint context (V5 references, effort) and the Generate button. */
function syncSidebar() {
  if (!E.doc || root?.hidden) return;
  gen.setInpaintContext(gen.maskHasContent(E.doc.mask));
  sidebarCanvas.refresh();
}
E.on('mask', () => { promptPanel?.update(); syncSidebar(); });
E.on('area', () => { promptPanel?.refreshArea(); syncSidebar(); });

// ------------------------------------------------------------------ sidebar tabs (prompt ⇄ tool options)
function showSideTab(t) {
  if (document.body.classList.contains('canvas-sb-hidden')) document.body.classList.remove('canvas-sb-hidden');
  if (innerWidth <= 900) document.body.classList.add('sb-open');
  sidebarCanvas.setTab(t);
  requestAnimationFrame(() => E.requestDraw());
}
function toggleSidebar() {
  if (innerWidth <= 900) document.body.classList.toggle('sb-open');
  else document.body.classList.toggle('canvas-sb-hidden');
  requestAnimationFrame(() => E.requestDraw());
}
function syncTabLabel() {
  if (E.tool) sidebarCanvas.setToolLabel(`${E.tool.icon} ${E.tool.short || E.tool.label} tool`);
}

// ------------------------------------------------------------------ touch mode (fingers pan or paint)
let touchBtn = null;
const TOUCH = { auto: ['👆 Auto', 'Fingers paint until you use a stylus, then they pan and pinch-zoom. Mouse and stylus always use the tool.'],
  pan: ['✋ Fingers pan', 'Fingers pan and pinch-zoom; only the stylus and the mouse use the tool.'],
  paint: ['☝ Fingers paint', 'Fingers use the tool too (pinch with two fingers to zoom).'] };
function syncTouchBtn() {
  if (!touchBtn) return;
  const [label, tip] = TOUCH[touchMode()];
  touchBtn.textContent = label;
  touchBtn.title = `Touch: ${tip} Click to switch (Auto → Fingers pan → Fingers paint).`;
}
function cycleTouchMode() {
  const order = ['auto', 'pan', 'paint'];
  setSettings({ touchMode: order[(order.indexOf(touchMode()) + 1) % 3] });
  syncTouchBtn();
  toast(`Touch: ${TOUCH[touchMode()][1]}`, { ms: 3500 });
}
events.on('settings', (p) => {
  if ('touchMode' in p) syncTouchBtn();
  if ('hotkeys' in p) {   // keys changed in Settings → Hotkeys: refresh the shown key hints
    ribbonEl?.querySelectorAll('.rb-tool').forEach((b) => { const t = E.tools[b.dataset.tool]; if (t) { const k = toolKeyText(t); b.title = t.label + (k ? ` (${k})` : ''); if (b.dataset.tip != null) b.dataset.tip = b.title; } });
    if (root && !root.hidden) { E.refreshOptions?.(); E.refreshNode?.(); }
  }
});

export { maskOp };
