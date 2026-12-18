// Generation area for the canvas: Whole image, or a 🎯 Focus area (the Re-Stitcher): only a box is sent —
// at NovelAI's free resolution by default, ≤ 3 MP or 1:1 — and the result is stitched back into the rest.
// "NovelAI shapes" keeps the box at 1:1, 832:1216 or 1216:832 so it goes out at exactly those sizes.
// The area shows on the canvas with every tool; the mask tool's 🎯 Area mode moves and resizes it.

import { h, toast } from '../util.js';
import { state, setGen } from '../state.js';
import { seg, switchEl, slider } from '../ui/widgets.js';
import * as gen from '../generate.js';
import { needsStitch, shrunkSize, maskBBox, defaultFocus, planRegion, FREE_PIXELS, SHAPES, nearestShape, capSize, seamSides } from '../regions.js';

let E = null;
let bboxCache = { mask: null, v: -1, box: null };
let maskVersion = 0;

/** doc.area = {mode: 'whole'|'focus', rect} (older projects' 'stitch' areas become focus areas) */
export const areaOf = (doc) => {
  const a = (doc.area ||= { mode: 'whole', rect: null });
  if (a.mode === 'stitch') a.mode = 'focus';
  return a;
};
const fopts = () => gen.focusOpts();
const RES = [['free', '≤ 1 MP · free'], ['max', '≤ 3 MP'], ['native', '1:1 pixels']];
const RES_TIP = 'Size the focus area is sent at. ≤ 1 MP is free with Opus (up to 28 steps): small boxes get scaled up for detail, big ones down. ≤ 3 MP: more detail, costs Anlas. 1:1: the box\'s own pixels (shrunk only past 3 MP).';
function setFocusOpt(patch) { Object.assign(state.gen.i2i, patch); setGen({ i2i: state.gen.i2i }, 'editor'); syncRect(); E.emit('area'); E.refreshPanel(); E.requestDraw(); }
/** Store the box as planned (shape lock applied), so what you see is what is sent. */
function syncRect() { const a = areaOf(E.doc); if (a.mode !== 'focus') return; const p = currentPlan(); if (p) a.rect = { ...p.rect }; }
function bbox() {
  if (bboxCache.mask !== E.doc.mask || bboxCache.v !== maskVersion) bboxCache = { mask: E.doc.mask, v: maskVersion, box: maskBBox(E.doc.mask) };
  return bboxCache.box;
}
/** The plan the next generation will use (null for the whole image). */
export function currentPlan() {
  if (!E?.doc) return null;
  const a = areaOf(E.doc);
  if (a.mode === 'whole') return null;
  return planRegion({ mode: a.mode, rect: a.rect }, E.doc.w, E.doc.h, bbox(), fopts());
}
export function setArea(mode, rect) {
  const a = areaOf(E.doc);
  if (mode && mode !== a.mode) {
    a.mode = mode;
    if (mode === 'focus' && (!a.rect || a.rect.w > E.doc.w || a.rect.h > E.doc.h)) a.rect = defaultFocus(bbox(), E.doc.w, E.doc.h, fopts().lock);
  }
  if (rect !== undefined) a.rect = rect;
  E.emit('area');
  E.requestDraw();
}
export const tooBig = () => E?.doc && needsStitch(E.doc.w, E.doc.h);

/** One-line description of what will be sent, for the panels. */
export function areaSummary(plan) {
  if (!E?.doc) return '';
  if (!plan) {
    if (tooBig()) { const s = shrunkSize(E.doc.w, E.doc.h); return `⚠ ${E.doc.w}×${E.doc.h} is too big for NovelAI: it gets a shrunken ${s.w}×${s.h} copy and the result comes back smaller. Use a 🎯 Focus area to keep the full size.`; }
    return '';
  }
  const r = plan.rect;
  const k = plan.gw / r.w;
  const how = Math.abs(k - 1) < 0.02 ? '1:1' : k > 1 ? '×' + k.toFixed(1) + ' detail' : 'shrunk ×' + k.toFixed(2);
  return `Sends ${r.w}×${r.h} as ${plan.gw}×${plan.gh} (${how})${plan.gw * plan.gh <= FREE_PIXELS ? ' · free size' : ''}; the result is stitched back into the full ${E.doc.w}×${E.doc.h} image. Outside the box nothing changes.`
    + (plan.border ? ` The outer ${plan.border} px (≈ ${Math.round(plan.border / plan.scale)} px of the image) are kept free of mask.` : '')
    + (plan.capOver ? ' ⚠ The mask is bigger than the free size, so the box is bigger than the cap.' : '');
}

/** Mode buttons + summary, shared by the prompt panel and the tool box. */
export function areaControls({ compact = false } = {}) {
  const a = areaOf(E.doc);
  const big = tooBig();
  const plan = currentPlan();
  const modes = [['whole', 'Whole image'], ['focus', '🎯 Focus area']];
  const s = seg(modes, a.mode, (v) => { setArea(v); if (v !== 'whole') E.editArea?.(); else E.refreshPanel(); });
  s.title = 'Generation area';
  const out = [h('div.row.wrap', h('span.small.muted', 'Area'), s)];
  const sum = areaSummary(plan);
  if (sum) out.push(h('p.small' + (sum.startsWith('⚠') ? '.warn-text' : '.muted'), sum));
  if (big && a.mode === 'whole') out.push(h('button.btn.small', { on: { click: () => { setArea('focus'); E.editArea?.(); } } }, '🎯 Use a focus area (keeps the full size)'));
  if (a.mode === 'focus') out.push(...focusSettings());
  return out;
}
/** Resolution + shape lock for the focus area. */
function focusSettings() {
  const fr = seg(RES, fopts().res, (v) => setFocusOpt({ focusRes: v }));
  fr.title = RES_TIP;
  const lock = switchEl('NovelAI shapes', fopts().lock, (v) => setFocusOpt({ focusShape: v }),
    'Keep the box at NovelAI’s shapes — square 1024×1024, portrait 832×1216, landscape 1216×832 (the nearest one) — so it is sent at exactly that size');
  const cap = switchEl('Cap at the free size', fopts().cap, (v) => setFocusOpt({ focusCap: v }),
    'The box can’t be dragged bigger than NovelAI’s free size (1 MP; with NovelAI shapes exactly 1024×1024, 832×1216 or 1216×832), so it is never shrunk on the way');
  const i2i = state.gen.i2i;
  const bord = switchEl('Keep-free border', !!i2i.focusBorderOn, (v) => setFocusOpt({ focusBorderOn: v }),
    'A band just inside the box where the mask is not sent, so nothing changes at the seams and the result stitches in seamlessly (sides on the image edge need none)');
  const out = [h('div.row.wrap', h('span.small.muted', 'Sent at'), fr), lock, cap, bord];
  if (i2i.focusBorderOn) {
    out.push(slider('Border', 8, 128, 8, i2i.focusBorder || 32, (v) => { i2i.focusBorder = Math.max(8, Math.round(v / 8) * 8); setGen({ i2i }, 'editor'); E.emit('area'); E.requestDraw(); },
      { title: 'Width of the keep-free band in pixels of what NovelAI gets (8 = one latent block)', numStep: 8 }));
  }
  return out;
}

// ------------------------------------------------------------------ overlay

function drawArea(ctx, plan, strong) {
  const z = E.view.zoom, r = plan.rect, W = E.doc.w, H = E.doc.h;
  ctx.save();
  ctx.fillStyle = strong ? 'rgba(0,0,0,.45)' : 'rgba(0,0,0,.22)';
  ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.rect(r.x, r.y, r.w, r.h); ctx.fill('evenodd');
  const col = '#ffd479';
  if (plan.border) {
    // keep-free band: hatched, on the sides that meet the rest of the image
    const b = plan.border / plan.scale, sd = seamSides(r, W, H);
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.rect(r.x + (sd.l ? b : 0), r.y + (sd.t ? b : 0), r.w - (sd.l ? b : 0) - (sd.r ? b : 0), r.h - (sd.t ? b : 0) - (sd.b ? b : 0));
    ctx.clip('evenodd');
    ctx.fillStyle = 'rgba(255,212,121,.14)'; ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = 'rgba(255,212,121,.35)'; ctx.lineWidth = 1.2 / z;
    const step = 10 / z;
    ctx.beginPath();
    for (let t = -r.h; t < r.w; t += step) { ctx.moveTo(r.x + t, r.y + r.h); ctx.lineTo(r.x + t + r.h, r.y); }
    ctx.stroke();
    ctx.restore();
  }
  ctx.lineWidth = 3 / z; ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.strokeRect(r.x, r.y, r.w, r.h);
  ctx.lineWidth = 1.6 / z; ctx.strokeStyle = col; ctx.setLineDash([8 / z, 5 / z]); ctx.strokeRect(r.x, r.y, r.w, r.h);
  ctx.setLineDash([]);
  const label = `🎯 Focus ${r.w}×${r.h} → ${plan.gw}×${plan.gh}${plan.shape ? ' · ' + plan.shape : ''}`;
  ctx.font = `600 ${12 / z}px system-ui`;
  const tw = ctx.measureText(label).width + 12 / z;
  const ly = r.y > 22 / z ? r.y - 20 / z : r.y + 2 / z;
  ctx.fillStyle = 'rgba(0,0,0,.78)'; ctx.fillRect(r.x, ly, tw, 18 / z);
  ctx.fillStyle = col; ctx.textBaseline = 'middle'; ctx.fillText(label, r.x + 6 / z, ly + 9 / z);
  if (strong) {
    for (const p of handlePts(r)) { ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1 / z; const s = 5 / z; ctx.fillRect(p.x - s, p.y - s, s * 2, s * 2); ctx.strokeRect(p.x - s, p.y - s, s * 2, s * 2); }
  }
  ctx.restore();
}
const handlePts = (r) => [
  { id: 'nw', x: r.x, y: r.y }, { id: 'n', x: r.x + r.w / 2, y: r.y }, { id: 'ne', x: r.x + r.w, y: r.y }, { id: 'e', x: r.x + r.w, y: r.y + r.h / 2 },
  { id: 'se', x: r.x + r.w, y: r.y + r.h }, { id: 's', x: r.x + r.w / 2, y: r.y + r.h }, { id: 'sw', x: r.x, y: r.y + r.h }, { id: 'w', x: r.x, y: r.y + r.h / 2 },
];
/** Drawn by the editor under every tool's overlay. */
export function drawAreaOverlay(ctx) {
  const plan = currentPlan();
  if (plan) drawArea(ctx, plan, !!E.areaEditing?.());
}

// ------------------------------------------------------------------ tool

let drag = null;
export const areaTool = {
  // no longer on the ribbon: the mask tool's 🎯 Area mode uses these handlers
  id: 'area', icon: '🎯', label: 'Generation area', short: 'Area', cursor: 'crosshair', allowMouse: true, hidden: true,
  help: 'Choose what NovelAI gets. 🎯 Focus area: drag a box around the part to change (the mask must be inside); only that box is sent — at the free size by default — and the result is stitched back, so any image keeps its full size. NovelAI shapes keeps the box square, portrait or landscape like NovelAI’s sizes.',
  init(e) {
    E = e;
    E.on('mask', () => { maskVersion++; });
    E.on('doc', () => { maskVersion++; });
  },
  onDown(p) {
    const a = areaOf(E.doc);
    if (a.mode === 'whole') { toast('Choose 🎯 Focus area first.'); return; }
    const plan = currentPlan();
    const r = plan.rect, tol = 9 / E.view.zoom;
    const hd = handlePts(r).find((q) => Math.abs(q.x - p.x) <= tol && Math.abs(q.y - p.y) <= tol);
    if (hd) { drag = { kind: 'resize', id: hd.id, r0: { ...r }, start: p }; return; }
    if (p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h) { drag = { kind: 'move', r0: { ...r }, start: p }; return; }
    drag = { kind: 'new', start: p, r0: { ...r } };
  },
  onMove(p) {
    if (!drag) return;
    const a = areaOf(E.doc), W = E.doc.w, H = E.doc.h, dx = p.x - drag.start.x, dy = p.y - drag.start.y, r0 = drag.r0;
    let r;
    if (drag.kind === 'move') r = { x: Math.round(Math.min(Math.max(0, r0.x + dx), W - r0.w)), y: Math.round(Math.min(Math.max(0, r0.y + dy), H - r0.h)), w: r0.w, h: r0.h };
    else if (drag.kind === 'new') {
      let x0 = drag.start.x, y0 = drag.start.y, x1 = p.x, y1 = p.y;
      if (E.keys.shift) { const s = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)); x1 = x0 + Math.sign(x1 - x0 || 1) * s; y1 = y0 + Math.sign(y1 - y0 || 1) * s; }
      r = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
      if (r.w < 8 || r.h < 8) return;
    } else {
      let { x, y, w, h: hh } = r0;
      const id = drag.id;
      if (id.includes('w')) { x = r0.x + dx; w = r0.w - dx; }
      if (id.includes('e')) w = r0.w + dx;
      if (id.includes('n')) { y = r0.y + dy; hh = r0.h - dy; }
      if (id.includes('s')) hh = r0.h + dy;
      if (w < 0) { x += w; w = -w; }
      if (hh < 0) { y += hh; hh = -hh; }
      r = { x, y, w, h: hh };
    }
    if (drag.kind !== 'move' && fopts().lock) r = shapeDrag(r, drag, W, H);
    if (drag.kind !== 'move' && fopts().cap) r = capDrag(r, drag, W, H);
    r.x = Math.max(0, Math.round(r.x)); r.y = Math.max(0, Math.round(r.y));
    r.w = Math.max(64, Math.min(Math.round(r.w), W - r.x)); r.h = Math.max(64, Math.min(Math.round(r.h), H - r.y));
    a.rect = r;
    E.requestDraw();
  },
  onUp() { if (drag) { drag = null; syncRect(); E.emit('area'); E.refreshPanel(); } },
  onHover(p) {
    const plan = currentPlan();
    if (!plan) return;
    const r = plan.rect, tol = 9 / E.view.zoom;
    const inside = p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h;
    const hd = handlePts(r).find((q) => Math.abs(q.x - p.x) <= tol && Math.abs(q.y - p.y) <= tol);
    E.viewEl().style.cursor = hd ? (['n', 's'].includes(hd.id) ? 'ns-resize' : ['e', 'w'].includes(hd.id) ? 'ew-resize' : ['nw', 'se'].includes(hd.id) ? 'nwse-resize' : 'nesw-resize') : inside ? 'move' : 'crosshair';
  },
  onKey(e) {
    if (e.key.toLowerCase() === 'f' && !e.shiftKey) { fitToMask(); return true; }
    return false;
  },
  options(el) { el.append(...areaControls({ compact: true })); },
  panel(el) {
    const a = areaOf(E.doc);
    if (a.mode === 'focus') {
      el.append(h('div.row.wrap', h('button.btn.small', { title: 'Box around the mask with some context (F)', on: { click: fitToMask } }, '⤢ Fit to mask'),
          h('button.btn.small', { on: { click: () => { setArea(null, { x: 0, y: 0, w: E.doc.w, h: E.doc.h }); syncRect(); E.refreshPanel(); } } }, '⛶ As big as possible')),
        h('p.small.muted', 'Drag a new box, or drag inside / on the handles to move and resize. The mask must be inside the box. Smaller boxes get more detail; more context around the mask helps the result fit in.'));
    } else el.append(h('p.small.muted', 'The whole image is sent. Pick 🎯 Focus area to send just a part — at NovelAI’s free size, stitched back into the full image.'));
  },
};

/** With the cap on, a resized box stops at NovelAI's free size (the dragged corner / edge stops). */
function capDrag(r, d, W, H) {
  const shape = fopts().lock ? nearestShape(Math.max(1, r.w), Math.max(1, r.h)).id : null;
  const c = capSize(r.w, r.h, shape);
  if (c.w >= r.w && c.h >= r.h) return r;
  const id = d.kind === 'new' ? 'new' : d.id;
  let x = r.x, y = r.y;
  if (id === 'new') { if (d.start.x > r.x) x = d.start.x - c.w; if (d.start.y > r.y) y = d.start.y - c.h; }
  else {
    if (id.includes('w')) x = r.x + r.w - c.w; else if (!id.includes('e')) x = r.x + (r.w - c.w) / 2;
    if (id.includes('n')) y = r.y + r.h - c.h; else if (!id.includes('s')) y = r.y + (r.h - c.h) / 2;
  }
  return { x: Math.max(0, Math.min(x, W - c.w)), y: Math.max(0, Math.min(y, H - c.h)), w: c.w, h: c.h };
}

/** Resize with the shape lock: the box keeps the proportions of the nearest NovelAI shape. */
function shapeDrag(r, d, W, H) {
  const sh = nearestShape(Math.max(1, r.w), Math.max(1, r.h)), ar = sh.w / sh.h;
  const id = d.kind === 'new' ? 'new' : d.id;
  let w = r.w, hh = r.h;
  if (id === 'e' || id === 'w') hh = w / ar;
  else if (id === 'n' || id === 's') w = hh * ar;
  else if (w / hh > ar) hh = w / ar; else w = hh * ar;
  const k = Math.min(1, W / w, H / hh); w *= k; hh *= k;
  let x = r.x, y = r.y;
  if (id === 'e' || id === 'w') y = d.r0.y + d.r0.h / 2 - hh / 2;
  else if (id === 'n' || id === 's') x = d.r0.x + d.r0.w / 2 - w / 2;
  if (id === 'new') { if (d.start.x > r.x) x = d.start.x - w; if (d.start.y > r.y) y = d.start.y - hh; }
  else { if (id.includes('w')) x = r.x + r.w - w; if (id.includes('n')) y = r.y + r.h - hh; }
  return { x: Math.max(0, Math.min(x, W - w)), y: Math.max(0, Math.min(y, H - hh)), w, h: hh };
}

function fitToMask() {
  const a = areaOf(E.doc);
  if (a.mode === 'focus') { setArea(null, defaultFocus(bbox(), E.doc.w, E.doc.h, fopts().lock)); syncRect(); }
  E.refreshPanel();
}
