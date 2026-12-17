// Generation area for the canvas: Whole image, 🎯 Focused Inpaint (send only a chosen area, scaled to
// ≤ 1 MP so it stays free) or 🧵 Re-Stitcher (full-resolution window of an image that is too big for
// NovelAI, stitched back into the rest). The area shows on the canvas with every tool; the 🎯 Area tool
// draws, moves and resizes it.

import { h, toast } from '../util.js';
import { state, setGen } from '../state.js';
import { seg } from '../ui/widgets.js';
import * as gen from '../generate.js';
import { needsStitch, shrunkSize, maskBBox, defaultFocus, planRegion, FREE_PIXELS } from '../regions.js';

let E = null;
let bboxCache = { mask: null, v: -1, box: null };
let maskVersion = 0;

/** doc.area = {mode: 'whole'|'focus'|'stitch', rect} */
export const areaOf = (doc) => (doc.area ||= { mode: 'whole', rect: null });
function bbox() {
  if (bboxCache.mask !== E.doc.mask || bboxCache.v !== maskVersion) bboxCache = { mask: E.doc.mask, v: maskVersion, box: maskBBox(E.doc.mask) };
  return bboxCache.box;
}
/** The plan the next generation will use (null for the whole image). */
export function currentPlan() {
  if (!E?.doc) return null;
  const a = areaOf(E.doc);
  if (a.mode === 'whole') return null;
  return planRegion({ mode: a.mode, rect: a.rect }, E.doc.w, E.doc.h, bbox(), { focusMax: gen.focusMaxPixels() });
}
export function setArea(mode, rect) {
  const a = areaOf(E.doc);
  if (mode && mode !== a.mode) {
    a.mode = mode;
    if (mode === 'focus' && !a.rect) a.rect = defaultFocus(bbox(), E.doc.w, E.doc.h);
    if (mode === 'stitch') a.rect = null;
    if (mode === 'focus' && a.rect && (a.rect.w > E.doc.w || a.rect.h > E.doc.h)) a.rect = defaultFocus(bbox(), E.doc.w, E.doc.h);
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
    if (tooBig()) { const s = shrunkSize(E.doc.w, E.doc.h); return `⚠ ${E.doc.w}×${E.doc.h} is too big for NovelAI: it gets a shrunken ${s.w}×${s.h} copy and the result comes back smaller. Use 🧵 Re-Stitcher to keep full size.`; }
    return '';
  }
  const r = plan.rect;
  if (plan.mode === 'focus') {
    const k = plan.gw / r.w;
    return `Sends ${r.w}×${r.h} as ${plan.gw}×${plan.gh} (${k >= 1 ? '×' + k.toFixed(1) + ' detail' : 'shrunk ×' + k.toFixed(2)})${plan.gw * plan.gh <= FREE_PIXELS ? ' · ≤ 1 MP' : ''}. Outside the box is not seen or changed.`;
  }
  if (plan.fallback) return `Mask too big for one full-size window: the area around it (${r.w}×${r.h}) goes as ${plan.gw}×${plan.gh}; everything else stays full resolution.`;
  return `Sends a ${plan.gw}×${plan.gh} window at full resolution; the rest of the ${E.doc.w}×${E.doc.h} image is kept and stitched back.`;
}

/** Mode buttons + summary, shared by the prompt panel and the tool box. */
export function areaControls({ compact = false } = {}) {
  const a = areaOf(E.doc);
  const big = tooBig();
  const plan = currentPlan();
  const modes = [['whole', 'Whole'], ['focus', '🎯 Focus'], ['stitch', '🧵 Re-Stitch']];
  const s = seg(modes, a.mode, (v) => { setArea(v); if (v !== 'whole') E.editArea?.(); else E.refreshPanel(); });
  s.title = 'Generation area';
  const out = [h('div.row.wrap', h('span.small.muted', 'Area'), s)];
  const sum = areaSummary(plan);
  if (sum) out.push(h('p.small' + (sum.startsWith('⚠') ? '.warn-text' : '.muted'), sum));
  if (big && a.mode === 'whole') out.push(h('button.btn.small', { on: { click: () => { setArea('stitch'); E.editArea?.(); } } }, '🧵 Use Re-Stitcher'));
  if (a.mode === 'focus' && !compact) {
    const fr = seg([['free', '≤ 1 MP (free)'], ['max', '≤ 3 MP (detail)']], state.gen.i2i.focusRes || 'free', (v) => { state.gen.i2i.focusRes = v; setGen({ i2i: state.gen.i2i }, 'editor'); E.emit('area'); E.requestDraw(); });
    fr.title = 'Resolution the focus area is sent at. ≤ 1 MP is free with Opus (up to 28 steps).';
    out.push(fr);
  }
  return out;
}

// ------------------------------------------------------------------ overlay

function drawArea(ctx, plan, strong) {
  const z = E.view.zoom, r = plan.rect, W = E.doc.w, H = E.doc.h;
  ctx.save();
  ctx.fillStyle = strong ? 'rgba(0,0,0,.45)' : 'rgba(0,0,0,.22)';
  ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.rect(r.x, r.y, r.w, r.h); ctx.fill('evenodd');
  const col = plan.mode === 'focus' ? '#ffd479' : '#7ee0ff';
  ctx.lineWidth = 3 / z; ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.strokeRect(r.x, r.y, r.w, r.h);
  ctx.lineWidth = 1.6 / z; ctx.strokeStyle = col; ctx.setLineDash([8 / z, 5 / z]); ctx.strokeRect(r.x, r.y, r.w, r.h);
  ctx.setLineDash([]);
  const label = plan.mode === 'focus' ? `🎯 Focus ${r.w}×${r.h} → ${plan.gw}×${plan.gh}` : `🧵 Re-Stitch ${plan.gw}×${plan.gh}${plan.fallback ? ' (shrunk)' : ' · 1:1'}`;
  ctx.font = `600 ${12 / z}px system-ui`;
  const tw = ctx.measureText(label).width + 12 / z;
  const ly = r.y > 22 / z ? r.y - 20 / z : r.y + 2 / z;
  ctx.fillStyle = 'rgba(0,0,0,.78)'; ctx.fillRect(r.x, ly, tw, 18 / z);
  ctx.fillStyle = col; ctx.textBaseline = 'middle'; ctx.fillText(label, r.x + 6 / z, ly + 9 / z);
  if (strong && plan.mode === 'focus') {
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
  help: 'Choose what NovelAI gets. 🎯 Focus: drag a box around the part to inpaint (the mask must be inside); only that box is sent, at up to 1 MP, so it stays free and gets more detail. 🧵 Re-Stitch: for images too big for NovelAI — drag the full-resolution window where it should work; the rest of the image is kept and stitched back.',
  init(e) {
    E = e;
    E.on('mask', () => { maskVersion++; });
    E.on('doc', () => { maskVersion++; });
  },
  onDown(p) {
    const a = areaOf(E.doc);
    if (a.mode === 'whole') { toast('Choose 🎯 Focus or 🧵 Re-Stitch first.'); return; }
    const plan = currentPlan();
    const r = plan.rect, tol = 9 / E.view.zoom;
    if (a.mode === 'focus') {
      const hd = handlePts(r).find((q) => Math.abs(q.x - p.x) <= tol && Math.abs(q.y - p.y) <= tol);
      if (hd) { drag = { kind: 'resize', id: hd.id, r0: { ...r }, start: p }; return; }
      if (p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h) { drag = { kind: 'move', r0: { ...r }, start: p }; return; }
      drag = { kind: 'new', start: p, r0: { ...r } };
      return;
    }
    drag = { kind: 'move', r0: { ...r }, start: p };    // stitch: the window has a fixed size, just move it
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
    r.x = Math.max(0, Math.round(r.x)); r.y = Math.max(0, Math.round(r.y));
    r.w = Math.max(64, Math.min(Math.round(r.w), W - r.x)); r.h = Math.max(64, Math.min(Math.round(r.h), H - r.y));
    a.rect = r;
    E.requestDraw();
  },
  onUp() { if (drag) { drag = null; E.emit('area'); E.refreshPanel(); } },
  onHover(p) {
    const plan = currentPlan();
    if (!plan) return;
    const r = plan.rect, tol = 9 / E.view.zoom;
    const inside = p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h;
    if (plan.mode === 'focus') {
      const hd = handlePts(r).find((q) => Math.abs(q.x - p.x) <= tol && Math.abs(q.y - p.y) <= tol);
      E.viewEl().style.cursor = hd ? (['n', 's'].includes(hd.id) ? 'ns-resize' : ['e', 'w'].includes(hd.id) ? 'ew-resize' : ['nw', 'se'].includes(hd.id) ? 'nwse-resize' : 'nesw-resize') : inside ? 'move' : 'crosshair';
    } else E.viewEl().style.cursor = 'move';
  },
  onKey(e) {
    if (e.key.toLowerCase() === 'f' && !e.shiftKey) { fitToMask(); return true; }
    return false;
  },
  options(el) { el.append(...areaControls({ compact: true })); },
  panel(el) {
    const a = areaOf(E.doc);
    if (a.mode === 'focus') {
      el.append(seg([['free', '≤ 1 MP (free)'], ['max', '≤ 3 MP (detail)']], state.gen.i2i.focusRes || 'free', (v) => { state.gen.i2i.focusRes = v; setGen({ i2i: state.gen.i2i }, 'editor'); E.emit('area'); E.refreshPanel(); }),
        h('div.row.wrap', h('button.btn.small', { title: 'Box around the mask with some context (F)', on: { click: fitToMask } }, '⤢ Fit to mask'),
          h('button.btn.small', { on: { click: () => setArea(null, { x: 0, y: 0, w: E.doc.w, h: E.doc.h }) } }, '⛶ Whole image')),
        h('p.small.muted', 'Drag a new box, or drag inside / on the handles to move and resize. The mask must be inside the box. Smaller boxes get more detail; more context around the mask helps the result fit in.'));
    } else if (a.mode === 'stitch') {
      el.append(h('div.row.wrap', h('button.btn.small', { title: 'Put the window over the mask (F)', on: { click: fitToMask } }, '⤢ Center on mask')),
        h('p.small.muted', tooBig() ? 'Drag the window to the part that should change. Everything outside it stays exactly as it is, at full resolution.' : 'This image already fits NovelAI, so the window covers all of it.'));
    } else el.append(h('p.small.muted', 'The whole image is sent. Pick 🎯 Focus to inpaint just a part (free up to 1 MP), or 🧵 Re-Stitch for images that are too big for NovelAI.'));
  },
};

function fitToMask() {
  const a = areaOf(E.doc);
  if (a.mode === 'focus') setArea(null, defaultFocus(bbox(), E.doc.w, E.doc.h));
  else if (a.mode === 'stitch') setArea(null, null);
  E.refreshPanel();
}
