// Layers: the layer stack panel (thumbnails, visibility, alpha lock, opacity, blend, reorder, merge…)
// and the Move & Transform tool. Pixel layers move by dragging; object layers (pasted images, stamps,
// text, shapes) keep their own transform with box and true-perspective modes until rasterised.
// Extends the object layer of the Layers userscript into a full layer system.

import { h, clear, clamp, makeCanvas, cloneCanvas, promptDialog, popupMenu, toast } from '../util.js';
import { slider, switchEl, select } from '../ui/widgets.js';
import { drawObj, objBounds, makeObj, newRasterLayer, drawStack, layerFull, splitFull, alphaBox as aBox, snapPrefs, saveSnap } from './editor.js';
import { createTransformer, transformButtons, resetPerspective, objCorners, transformPrefs } from './transform.js';
import { saveStampFromCanvas } from './stamps.js';
import { maskOp } from './mask.js';

let E = null, transformer = null;

export const BLENDS = [
  ['source-over', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'],
  ['darken', 'Darken'], ['lighten', 'Lighten'], ['color-dodge', 'Color dodge'], ['color-burn', 'Color burn'],
  ['hard-light', 'Hard light'], ['soft-light', 'Soft light'], ['difference', 'Difference'],
  ['hue', 'Hue'], ['saturation', 'Saturation'], ['color', 'Color'], ['luminosity', 'Luminosity'],
];
const SUB_ICON = { image: '🖼', text: 'T', shape: '◆', stamp: '⭐', bubble: '💬', inset: '🔲' };
const subOf = (L) => (L.sub === 'text' && L.params?.bubble ? 'bubble' : L.sub);
const SUB_NAME = { text: 'Text', bubble: 'Speech bubble', shape: 'Shape', stamp: 'Stamp', image: 'Object', inset: 'Reference Inset' };

// ------------------------------------------------------------------ layer commands

/** Render one layer on its own (full document size, its opacity ignored). */
function renderLayer(L) {
  if (L.kind === 'raster' && !L.dx && !L.dy) return L.canvas;
  const c = makeCanvas(E.doc.w, E.doc.h);
  drawObj(c.getContext('2d'), { ...L, visible: true, opacity: 1, blend: 'source-over' });
  return c;
}

export const layerCmd = {
  new() { E.addLayer(newRasterLayer(E.doc.w, E.doc.h), { label: 'New layer' }); },
  duplicate() {
    const L = E.active();
    if (!L) return;
    const d = { ...L, id: Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4), name: L.name + ' copy', corners: L.corners?.map((c) => ({ ...c })) || null, params: L.params ? JSON.parse(JSON.stringify(L.params)) : L.params };
    if (L.kind === 'raster') d.canvas = cloneCanvas(L.canvas);
    E.addLayer(d, { label: 'Duplicate layer' });
  },
  delete() {
    const L = E.active();
    if (!L) return;
    if (E.doc.layers.length === 1) { toast('The last layer can’t be deleted. Clear it instead.'); return; }
    E.layersChange('Delete layer', () => {
      const i = E.doc.layers.indexOf(L);
      E.doc.layers.splice(i, 1);
      E.doc.activeId = (E.doc.layers[i - 1] || E.doc.layers[0]).id;
    });
  },
  mergeDown() {
    const L = E.active();
    const i = E.doc.layers.indexOf(L);
    const below = E.doc.layers[i - 1];
    if (!L || !below || below.group !== L.group) { toast(L?.group ? 'Nothing below in this group to merge into.' : 'Nothing below to merge into.'); return; }
    E.layersChange('Merge down', () => {
      const m = newRasterLayer(E.doc.w, E.doc.h, below.name);
      Object.assign(m, { visible: below.visible, opacity: below.opacity, blend: below.blend, lockAlpha: below.lockAlpha, group: below.group });
      const x = m.canvas.getContext('2d');
      x.drawImage(renderLayer(below), 0, 0);
      if (L.visible) drawObj(x, L);
      E.doc.layers.splice(i - 1, 2, m);
      E.doc.activeId = m.id;
    });
  },
  mergeVisible() {
    const vis = E.doc.layers.filter((l) => E.isVisible(l));
    if (vis.length < 2) return;
    E.layersChange('Merge visible', () => {
      const m = newRasterLayer(E.doc.w, E.doc.h, 'Merged');
      const x = m.canvas.getContext('2d');
      drawStack(x, { only: vis.map((l) => l.id) });
      const first = E.doc.layers.indexOf(vis[0]);
      E.doc.layers = E.doc.layers.filter((l) => !vis.includes(l));
      E.doc.layers.splice(Math.min(first, E.doc.layers.length), 0, m);
      E.doc.activeId = m.id;
    });
  },
  flatten() {
    E.layersChange('Flatten image', () => {
      const m = newRasterLayer(E.doc.w, E.doc.h, 'Background');
      const x = m.canvas.getContext('2d');
      drawStack(x);
      E.doc.layers = [m]; E.doc.groups = [];
      E.doc.activeId = m.id;
    });
  },
  rasterize() { const L = E.active(); if (L?.kind === 'object') E.rasterize(L); },
  /** Pixel layer → transformable object (cropped to its content). */
  transform(L = E.active(), label = 'Free transform') {
    if (!L || L.kind !== 'raster') return;
    const full = layerFull(L);   // includes the pixels kept outside the image
    const b0 = alphaBounds(full.canvas);
    if (!b0) { toast('This layer is empty.'); return; }
    const b = { x: b0.x + full.x, y: b0.y + full.y, w: b0.w, h: b0.h };
    E.layersChange(label, () => {
      const c = makeCanvas(b.w, b.h);
      c.getContext('2d').drawImage(full.canvas, b0.x, b0.y, b.w, b.h, 0, 0, b.w, b.h);
      const o = makeObj(c, b.x + b.w / 2, b.y + b.h / 2, { id: L.id, name: L.name, opacity: L.opacity, blend: L.blend, visible: L.visible, sub: 'image', group: L.group });
      E.doc.layers[E.doc.layers.indexOf(L)] = o;
    });
  },
  clear() {
    const L = E.active();
    if (!L) return;
    if (L.kind === 'object') { layerCmd.delete(); return; }
    const commit = E.beginEdit(L.id);
    L.canvas.getContext('2d').clearRect(0, 0, E.doc.w, E.doc.h);
    commit('Clear layer');
  },
  move(dir) {
    if (E.doc.activeGroup) { layerCmd.groupMove(E.doc.activeGroup, dir); return; }
    const L = E.active();
    const a = E.doc.layers, i = a.indexOf(L), j = i + dir;
    if (!L) return;
    const nb = a[j];
    // at a group's edge a layer steps out of (or into) the group before it changes places
    // at a group's edge the layer steps out of the group first (above it going up, below it going down)
    if (L.group && nb?.group !== L.group) { E.layersChange('Move layer out of group', () => { delete L.group; }); return; }
    if (!nb) return;
    if (!L.group && nb.group) {
      const g = E.group(nb.group);
      if (g.kind === 'inpaint' || g.collapsed) {   // jump over the whole group
        E.layersChange(dir > 0 ? 'Move layer up' : 'Move layer down', () => {
          const mem = E.members(g.id); a.splice(i, 1);
          const k = dir > 0 ? a.indexOf(mem[mem.length - 1]) + 1 : a.indexOf(mem[0]);
          a.splice(k, 0, L);
        });
      } else E.layersChange('Move layer into group', () => { L.group = g.id; });
      return;
    }
    E.layersChange(dir > 0 ? 'Move layer up' : 'Move layer down', () => { [a[i], a[j]] = [a[j], a[i]]; });
  },
  // ---------------------------------------------------------------- groups
  groupNew() {
    const L = E.active();
    if (!L) return;
    const id = 'g' + Math.random().toString(36).slice(2, 9);
    const n = (E.doc.groups || []).filter((g) => g.kind !== 'inpaint').length + 1;
    E.layersChange('New group', () => {
      E.doc.groups.push({ id, name: `Group ${n}`, visible: true, opacity: 1, blend: 'source-over', collapsed: false, kind: 'group' });
      L.group = id;
      E.doc.activeGroup = null;
    });
  },
  ungroup(gid) {
    const g = E.group(gid); if (!g) return;
    E.layersChange('Ungroup', () => { for (const l of E.members(gid)) delete l.group; E.doc.groups = E.doc.groups.filter((x) => x !== g); E.doc.activeGroup = null; });
  },
  groupDelete(gid) {
    const g = E.group(gid); if (!g) return;
    if (E.members(gid).length === E.doc.layers.length) { toast('The last layers can’t all be deleted.'); return; }
    E.layersChange('Delete group', () => {
      const first = E.doc.layers.indexOf(E.members(gid)[0]);
      E.doc.layers = E.doc.layers.filter((l) => l.group !== gid);
      E.doc.groups = E.doc.groups.filter((x) => x !== g);
      E.doc.activeGroup = null;
      E.doc.activeId = (E.doc.layers[Math.max(0, first - 1)] || E.doc.layers[0]).id;
    });
  },
  /** The whole group → one pixel layer (as it looks, with the group's opacity and mode). */
  groupMerge(gid) {
    const g = E.group(gid); if (!g) return;
    const mem = E.members(gid);
    E.layersChange('Merge group', () => {
      const m = newRasterLayer(E.doc.w, E.doc.h, g.name);
      drawStack(m.canvas.getContext('2d'), { only: mem.map((l) => l.id) });
      m.visible = g.visible !== false;
      const i = E.doc.layers.indexOf(mem[0]);
      E.doc.layers = E.doc.layers.filter((l) => l.group !== gid);
      E.doc.layers.splice(i, 0, m);
      E.doc.groups = E.doc.groups.filter((x) => x !== g);
      E.doc.activeGroup = null; E.doc.activeId = m.id;
    });
  },
  /** Inpaint results: the visible result is merged into the background (the bottom layer), wherever the
   *  group sits; then the group goes and the mask is cleared. Layers in between stay as they are. */
  inpaintMerge(gid) {
    const g = E.group(gid); if (!g) return;
    const mem = E.members(gid);
    const vis = g.visible !== false ? mem.filter((l) => l.visible) : [];
    const bg = E.doc.layers.find((l) => l.group !== gid);   // the bottom layer that isn't a result
    E.layersChange('Merge inpaint results', () => {
      const m = newRasterLayer(E.doc.w, E.doc.h, bg?.name || 'Background');
      const x = m.canvas.getContext('2d');
      if (bg) { x.drawImage(renderLayer(bg), 0, 0); Object.assign(m, { visible: bg.visible, opacity: bg.opacity, blend: bg.blend, lockAlpha: bg.lockAlpha, group: bg.group }); }
      if (vis.length) {
        // the results as the group shows them (its opacity and mode), on top of the background's pixels
        const t = makeCanvas(E.doc.w, E.doc.h), tx = t.getContext('2d');
        for (const l of vis) drawObj(tx, l);
        x.save(); x.globalAlpha = g.opacity ?? 1; x.globalCompositeOperation = g.blend || 'source-over'; x.drawImage(t, 0, 0); x.restore();
      }
      const at = bg ? E.doc.layers.indexOf(bg) : 0;
      E.doc.layers = E.doc.layers.filter((l) => l.group !== gid && l !== bg);
      E.doc.layers.splice(Math.min(at, E.doc.layers.length), 0, m);
      E.doc.groups = E.doc.groups.filter((x2) => x2 !== g);
      E.doc.activeGroup = null; E.doc.activeId = m.id;
      E.doc.mask.getContext('2d').clearRect(0, 0, E.doc.w, E.doc.h);   // the inpainting is done: clear the mask
    }, { mask: true });
    toast(vis.length ? `Merged ${vis.length === 1 ? vis[0].name : vis.length + ' results'} into “${bg?.name || 'Background'}”.` : 'No result was visible: the group was removed without changes.', { kind: 'ok' });
  },
  groupMove(gid, dir) {
    const a = E.doc.layers, mem = E.members(gid);
    if (!mem.length) return;
    const lo = a.indexOf(mem[0]), hi = a.indexOf(mem[mem.length - 1]);
    const nb = a[dir > 0 ? hi + 1 : lo - 1];
    if (!nb) return;
    // jump over the neighbouring layer, or the whole neighbouring group
    const block = nb.group ? E.members(nb.group) : [nb];
    E.layersChange(dir > 0 ? 'Move group up' : 'Move group down', () => {
      const rest = a.filter((l) => !mem.includes(l));
      const k = dir > 0 ? rest.indexOf(block[block.length - 1]) + 1 : rest.indexOf(block[0]);
      rest.splice(k, 0, ...mem);
      E.doc.layers = rest;
    });
  },
  toStamp() {
    const L = E.active();
    if (!L) return;
    const c = renderLayer(L), b = alphaBounds(c);
    if (!b) return;
    const crop = makeCanvas(b.w, b.h);
    crop.getContext('2d').drawImage(c, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
    saveStampFromCanvas(crop, L.name);
  },
};

/** Move a pixel layer; pixels that end up past the image edge are kept (layer.outside), not lost. */
function shiftRaster(L, dx, dy, label) {
  const full = layerFull(L);
  const sp = splitFull(full, full.x + dx, full.y + dy);
  E.layersChange(label, () => { L.canvas = sp.canvas; L.outside = sp.outside; });
  E.emit('pixels', L.id);
}

function alphaBounds(canvas) {
  const W = canvas.width, H = canvas.height;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    const row = y * W * 4;
    for (let x = 0; x < W; x++) if (d[row + x * 4 + 3] > 2) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Topmost visible layer with a non-transparent pixel at p. */
const hitCv = makeCanvas(1, 1), hitCtx = hitCv.getContext('2d', { willReadFrequently: true });
function hitLayer(p) {
  for (let i = E.doc.layers.length - 1; i >= 0; i--) {
    const L = E.doc.layers[i];
    if (!E.isVisible(L)) continue;
    if (L.kind === 'object') { const b = objBounds(L); if (p.x < b.x || p.y < b.y || p.x > b.x + b.w || p.y > b.y + b.h) continue; }
    hitCtx.setTransform(1, 0, 0, 1, 0, 0);
    hitCtx.clearRect(0, 0, 1, 1);
    hitCtx.translate(-Math.floor(p.x), -Math.floor(p.y));
    drawObj(hitCtx, { ...L, opacity: 1, blend: 'source-over', withOutside: true });   // pixels past the edge can be picked too
    if (hitCtx.getImageData(0, 0, 1, 1).data[3] > 12) return L;
  }
  return null;
}

// ------------------------------------------------------------------ Move & Transform tool

const mv = { autoSelect: true };
let drag = null;   // { kind: 'raster', start, L } while moving pixels

export const moveTool = {
  id: 'move', icon: '✥', label: 'Move & Transform', short: 'Move', key: 'V', cursor: 'default', allowMouse: true,
  help: 'Click a layer’s pixels to pick it (auto-select), drag to move. Object layers show handles: corners scale (Shift = free ratio), the pink dot rotates (Shift snaps 15°). 📐 Perspective (P) gives four corner pins and edge handles. Ctrl+T turns a pixel layer into a transformable object. Arrows nudge (Shift ×10).',
  init(e) {
    E = e;
    transformer = createTransformer(E, () => E.activeObject(), () => { E.coalesce(); });
    E.on('layerCmd', (c) => layerCmd[c]?.());
  },
  onDown(p, ev) {
    const o = E.activeObject();
    if (o && transformer.hit(p)) { E.coalesceStart('Transform'); transformer.down(p); return; }
    let L = E.active();
    if (mv.autoSelect !== ev.ctrlKey) {
      const hit = hitLayer(p);
      if (hit && hit !== L) { E.setActive(hit.id); L = hit; }
    }
    if (!L || !L.visible) return;
    if (L.kind === 'object') { E.coalesceStart('Move'); transformer.down(p); return; }
    // bounds of everything on the layer (also kept outside the image), for edge snapping
    const full = layerFull(L), b = aBox(full.canvas);
    drag = { kind: 'raster', start: p, L, b: b && { x: b.x + full.x, y: b.y + full.y, w: b.w, h: b.h } };
  },
  onMove(p) {
    if (drag) {
      const [dx, dy] = E.snapDelta(drag.b, Math.round(p.x - drag.start.x), Math.round(p.y - drag.start.y));
      drag.L.dx = dx; drag.L.dy = dy; E.changed(); return;
    }
    transformer.move(p, E.keys);
  },
  onHover(p) {
    const c = E.activeObject() ? transformer.cursorAt(p) : null;
    E.viewEl().style.cursor = c || 'move';
  },
  onUp() {
    if (drag) {
      const { L } = drag;
      drag = null;
      const dx = L.dx || 0, dy = L.dy || 0;
      L.dx = L.dy = 0;
      if (!dx && !dy) return;
      shiftRaster(L, dx, dy, 'Move layer');
      return;
    }
    if (transformer.up()) { E.flushCoalesce(); E.refreshPanel(); }
  },
  onCancel() { if (drag) { drag.L.dx = drag.L.dy = 0; drag = null; E.changed(); } },
  onKey(e) {
    const L = E.active();
    if (!L) return false;
    const k = e.key.toLowerCase();
    if (k === 'p' && L.kind === 'object') { togglePersp(L); return true; }
    if (e.key === 'Enter' && L.kind === 'object') { layerCmd.rasterize(); return true; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey) { layerCmd.delete(); return true; }
    if (e.key.startsWith('Arrow')) {
      const s = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -s : e.key === 'ArrowRight' ? s : 0, dy = e.key === 'ArrowUp' ? -s : e.key === 'ArrowDown' ? s : 0;
      if (L.kind === 'object') {
        E.coalesceStart('Nudge');
        L.cx += dx; L.cy += dy;
        if (L.corners) L.corners = L.corners.map((c) => ({ x: c.x + dx, y: c.y + dy }));
        E.coalesce();
      } else shiftRaster(L, dx, dy, 'Nudge layer');
      return true;
    }
    return false;
  },
  drawOverlay(ctx) {
    const o = E.activeObject();
    if (o && o.visible) transformer.draw(ctx);
    else if (E.active()?.kind === 'raster' && drag) {
      ctx.save(); ctx.strokeStyle = '#00e5ff'; ctx.lineWidth = 1 / E.view.zoom; ctx.setLineDash([5 / E.view.zoom, 4 / E.view.zoom]);
      const b = drag.b || { x: 0, y: 0, w: E.doc.w, h: E.doc.h };
      ctx.strokeRect(b.x + drag.L.dx, b.y + drag.L.dy, b.w, b.h); ctx.restore();
    }
  },
  statusText() { const o = E.activeObject(); return o ? (o.corners ? 'perspective' : `${Math.round(Math.abs(o.sx) * 100)}% · ${Math.round((o.rot * 180) / Math.PI)}°`) : ''; },
  options(el) {
    const L = E.active();
    el.append(switchEl('Auto-select', mv.autoSelect, (v) => { mv.autoSelect = v; }, 'Clicking picks the layer under the cursor (hold Ctrl for the opposite)'),
      switchEl('Snap to edges', snapPrefs.edges, (v) => { snapPrefs.edges = v; saveSnap(); }, 'Layer edges stick lightly to the image edges while moving (hold Alt to move freely)'),
      h('span.opt-sep'));
    if (!L) return;
    if (L.kind === 'object') {
      el.append(...transformButtons(E, L, () => { E.coalesce(); E.flushCoalesce(); E.refreshPanel(); }, () => E.coalesceStart('Transform')),
        h('span.opt-sep'),
        h('button.btn.small', { title: 'Center on the canvas', on: { click: () => center(L) } }, '⊕ Center'),
        h('button.btn.small', { title: 'Make it cover the whole canvas', on: { click: () => fitTo(L, 'cover') } }, '⛶ Fill'),
        h('button.btn.small', { title: 'Turn into pixels (Enter) so you can paint on it', on: { click: () => layerCmd.rasterize() } }, '▦ Rasterise'));
    } else {
      el.append(h('button.btn.small', { title: 'Scale, rotate or warp the pixels of this layer (Ctrl+T)', on: { click: () => layerCmd.transform() } }, '⤧ Free transform'),
        h('span.small.muted', 'Drag to move the layer · arrows nudge'));
    }
  },
  panel(el) { layerProps(el, true); },
};

function togglePersp(o) {
  E.coalesceStart('Perspective');
  if (o.corners) resetPerspective(o); else o.corners = objCorners(o);
  E.coalesce(); E.flushCoalesce(); E.refreshPanel();
}
function center(o) {
  E.coalesceStart('Center');
  const dx = E.doc.w / 2 - o.cx, dy = E.doc.h / 2 - o.cy;
  o.cx += dx; o.cy += dy;
  if (o.corners) o.corners = o.corners.map((c) => ({ x: c.x + dx, y: c.y + dy }));
  E.coalesce(); E.flushCoalesce();
}
function fitTo(o, how) {
  E.coalesceStart('Fill canvas');
  o.corners = null; o.rot = 0;
  const k = (how === 'cover' ? Math.max : Math.min)(E.doc.w / o.canvas.width, E.doc.h / o.canvas.height);
  o.sx = o.sy = k; o.cx = E.doc.w / 2; o.cy = E.doc.h / 2;
  E.coalesce(); E.flushCoalesce(); E.refreshPanel();
}

/** Properties of the active layer: name, opacity, blend, lock, and transform numbers for objects. */
function layerProps(el, full) {
  const L = E.active();
  if (!L) { el.append(h('p.small.muted', 'No layer selected.')); return; }
  const set = (label, fn) => { E.coalesceStart(label); fn(); E.coalesce(); };
  el.append(h('div.row', h('span.chip', L.kind === 'object' ? `${SUB_ICON[subOf(L)] || '🖼'} ${SUB_NAME[subOf(L)] || 'Object'} layer` : '▦ Pixel layer'), h('b.grow.ellipsis', L.name)));
  if (full && L.kind === 'object') {
    const num = (label, get, setv, step = 1, unit = '') => {
      const inp = h('input.field.num', { type: 'number', step, value: +get().toFixed(step < 1 ? 2 : 0) });
      inp.addEventListener('change', () => { set('Transform', () => setv(+inp.value || 0)); E.refreshPanel(); });
      return h('label.num-field', h('span.small.muted', label), inp, unit ? h('span.small.muted', unit) : null);
    };
    if (!L.corners) {
      el.append(h('div.num-grid',
        num('X', () => L.cx, (v) => { L.cx = v; }),
        num('Y', () => L.cy, (v) => { L.cy = v; }),
        num('W', () => Math.abs(L.sx) * 100, (v) => { const k = Math.max(1, v) / 100 / Math.abs(L.sx || 1); L.sx *= k; if (transformPrefs.keepRatio) L.sy *= k; }, 1, '%'),
        num('H', () => Math.abs(L.sy) * 100, (v) => { L.sy = Math.sign(L.sy || 1) * Math.max(1, v) / 100; }, 1, '%'),
        num('∠', () => (L.rot * 180) / Math.PI, (v) => { L.rot = (v * Math.PI) / 180; }, 1, '°')));
    } else el.append(h('p.small.muted', 'Perspective: drag the pink corner pins or the square edge handles. Shift keeps a corner on its diagonal. ⟲ Reset returns to a flat box.'));
    if (L.sub === 'text' || L.sub === 'shape') el.append(h('button.btn.small', { on: { click: () => E.setTool(subOf(L) === 'bubble' ? 'bubble' : L.sub === 'text' ? 'text' : 'shapes') } }, L.sub === 'text' ? '✎ Edit text & style' : '✎ Edit shape & style'));
  }
  if (L.kind === 'object' && L.sub === 'inset') el.append(insetControls(L));
}

// ------------------------------------------------------------------ layers panel

let listEl, propsEl, panelRoot, thumbT = 0;
const thumbs = new Map();   // layer id -> {canvas, stamp}

function thumbFor(L, size = 40) {
  const k = Math.min(size / E.doc.w, size / E.doc.h);
  const w = Math.max(1, Math.round(E.doc.w * k)), hh = Math.max(1, Math.round(E.doc.h * k));
  const c = makeCanvas(w, hh), x = c.getContext('2d');
  x.scale(k, k);
  drawObj(x, { ...L, visible: true, opacity: 1, blend: 'source-over' });
  return c;
}

const LY_KEY = 'ndws.layersPanel.v1';
export const lyUi = Object.assign({ collapsed: false }, (() => { try { return JSON.parse(localStorage.getItem(LY_KEY) || '{}'); } catch { return {}; } })());
const saveLy = () => { try { localStorage.setItem(LY_KEY, JSON.stringify(lyUi)); } catch { /* private mode */ } };
/** Fold the layers column away to the right (a slim strip stays to bring it back). */
export function setLayersCollapsed(v) {
  lyUi.collapsed = v; saveLy();
  document.getElementById('editor')?.classList.toggle('ly-collapsed', v);
  E?.requestDraw();
}

export function buildLayersPanel(el) {
  panelRoot = el;
  const head = h('div.ly-head',
    h('button.icon-btn.sm.ly-fold', { title: 'Fold the layers away to the right', on: { click: () => setLayersCollapsed(true) } }, '⇥'),
    h('b.grow', 'Layers'),
    h('button.icon-btn.sm', { title: 'New layer (Ctrl+Shift+N)', on: { click: () => layerCmd.new() } }, '＋'),
    h('button.icon-btn.sm', { title: 'New group from the selected layer (Ctrl+G)', on: { click: () => layerCmd.groupNew() } }, '📁'),
    h('button.icon-btn.sm', { title: 'Duplicate (Ctrl+J)', on: { click: () => layerCmd.duplicate() } }, '⧉'),
    h('button.icon-btn.sm', { title: 'Move up', on: { click: () => layerCmd.move(1) } }, '▲'),
    h('button.icon-btn.sm', { title: 'Move down', on: { click: () => layerCmd.move(-1) } }, '▼'),
    h('button.icon-btn.sm', { title: 'Merge down (Ctrl+E)', on: { click: () => layerCmd.mergeDown() } }, '⤓'),
    h('button.icon-btn.sm', { title: 'Delete layer', on: { click: () => layerCmd.delete() } }, '🗑'),
    h('button.icon-btn.sm', { title: 'More', on: { click: (e) => popupMenu(e.currentTarget, [
      { label: '⤧ Convert to object layer / free transform (Ctrl+T)', fn: () => { E.setTool('move'); layerCmd.transform(); }, disabled: E.active()?.kind !== 'raster' },
      { label: '▦ Rasterise layer', fn: () => layerCmd.rasterize(), disabled: E.active()?.kind !== 'object' },
      { label: '🧹 Clear layer', fn: () => layerCmd.clear() },
      { sep: true },
      { label: '🎭 Layer → inpaint mask', fn: () => maskOp('fromLayer') },
      { label: '💾 Save layer as stamp', fn: () => layerCmd.toStamp() },
      { sep: true },
      { label: '📤 Take layer out of its group', fn: () => { const L = E.active(); if (L?.group) E.layersChange('Remove from group', () => { delete L.group; }); }, disabled: !E.active()?.group },
      { sep: true },
      { label: '⤓ Merge visible', fn: () => layerCmd.mergeVisible() },
      { label: '▭ Flatten image', fn: () => layerCmd.flatten() },
    ]) } }, '⋯'));
  propsEl = h('div.ly-props');
  listEl = h('div.ly-list');
  const strip = h('button.ly-strip', { title: 'Show the layers', on: { click: () => setLayersCollapsed(false) } }, h('span', '⇤'), h('span.ly-strip-t', 'Layers'));
  el.append(strip, head, propsEl, listEl);
  setLayersCollapsed(lyUi.collapsed);
  E.on('layers', renderLayers);
  E.on('active', renderLayers);
  E.on('layersProps', () => renderList());
  E.on('changed', () => { clearTimeout(thumbT); thumbT = setTimeout(refreshThumbs, 250); });
  E.on('doc', renderLayers);
}

function renderProps() {
  if (!propsEl || !E.doc) return;
  const L = E.active();
  clear(propsEl);
  const g = E.group(E.doc.activeGroup);
  if (g) {
    // a group is selected: its own opacity / mode, applied to the group as one picture
    propsEl.append(
      slider('Opacity', 0, 1, 0.01, g.opacity ?? 1, (v) => { E.coalesceStart('Group opacity'); g.opacity = v; E.coalesce(); }),
      h('div.row', select(BLENDS, g.blend || 'source-over', (v) => E.layersChange('Group mode', () => { g.blend = v; }), '.field.grow'),
        h('span.chip', g.kind === 'inpaint' ? '🎭 Inpaint results' : '📁 Group')));
    return;
  }
  if (!L) return;
  const op = slider('Opacity', 0, 1, 0.01, L.opacity, (v) => { E.coalesceStart('Layer opacity'); L.opacity = v; E.coalesce(); });
  propsEl.append(op,
    h('div.row',
      select(BLENDS, L.blend || 'source-over', (v) => E.layersChange('Blend mode', () => { L.blend = v; }), '.field.grow'),
      L.kind === 'raster' ? h('button.icon-btn' + (L.lockAlpha ? '.on' : ''), { title: 'Lock transparency: painting only changes existing pixels', on: { click: () => E.layersChange(L.lockAlpha ? 'Unlock alpha' : 'Lock alpha', () => { L.lockAlpha = !L.lockAlpha; }) } }, L.lockAlpha ? '🔒' : '🔓') : null));
}

function renderLayers() { renderProps(); renderList(); }
function renderList() {
  if (!listEl || !E.doc) return;
  clear(listEl);
  const layers = [...E.doc.layers].reverse();
  const shown = new Set();
  for (const L of layers) {
    const g = E.groupOf(L);
    if (g && !shown.has(g.id)) { shown.add(g.id); listEl.append(groupRow(g)); }
    if (g?.collapsed) continue;
    listEl.append(layerRow(L, g));
  }
  for (const id of thumbs.keys()) if (!E.doc.layers.some((l) => l.id === id)) thumbs.delete(id);
}

/** Drop a dragged layer (or group) above / below a row; it joins that row's group. */
function dropOn(row, e, target) {
  e.preventDefault();
  const above = row.classList.contains('drop-above');
  row.classList.remove('drop-above', 'drop-below', 'drop-in');
  const id = e.dataTransfer.getData('text/x-layer'), gid = e.dataTransfer.getData('text/x-group');
  if (gid) {   // a whole group: placed next to the target (never inside another group)
    if (target.group === gid || target.id === gid) return;
    E.layersChange('Move group', () => {
      const mem = E.members(gid), a = E.doc.layers.filter((l) => !mem.includes(l));
      const ref = target.kind === 'groupHead' ? E.members(target.id) : target.group ? E.members(target.group) : [target];
      const k = above ? a.indexOf(ref[ref.length - 1]) + 1 : a.indexOf(ref[0]);
      a.splice(k, 0, ...mem);
      E.doc.layers = a;
    });
    return;
  }
  if (!id || id === target.id) return;
  E.layersChange('Reorder layers', () => {
    const a = E.doc.layers, from = a.findIndex((x) => x.id === id);
    const [m] = a.splice(from, 1);
    if (target.kind === 'groupHead') {   // onto a group header: into the group, on top
      const mem = E.members(target.id);
      if (E.group(target.id).kind === 'inpaint') { a.splice(a.indexOf(mem[mem.length - 1]) + 1, 0, m); delete m.group; return; }
      m.group = target.id;
      a.splice(a.indexOf(mem[mem.length - 1]) + 1, 0, m);
      return;
    }
    const to = a.findIndex((x) => x.id === target.id);
    // list is top-first, the stack is bottom-first: "above" in the list = after in the stack
    a.splice(above ? to + 1 : to, 0, m);
    if (target.group && E.group(target.group)?.kind !== 'inpaint') m.group = target.group;
    else delete m.group;
  });
}
function dragTarget(row) {
  row.addEventListener('dragover', (e) => {
    const t = e.dataTransfer.types;
    if (!t.includes('text/x-layer') && !t.includes('text/x-group')) return;
    e.preventDefault();
    const r = row.getBoundingClientRect();
    row.classList.toggle('drop-above', e.clientY < r.top + r.height / 2);
    row.classList.toggle('drop-below', e.clientY >= r.top + r.height / 2);
  });
  row.addEventListener('dragleave', () => row.classList.remove('drop-above', 'drop-below'));
}

function groupRow(g) {
  const mem = E.members(g.id);
  const inp = g.kind === 'inpaint';
  const name = h('span.ly-name', g.name);
  const row = h('div.ly-group' + (inp ? '.inpaint' : '') + (E.doc.activeGroup === g.id ? '.on' : '') + (g.visible === false ? '.off' : ''), { draggable: true, dataset: { gid: g.id } },
    h('button.ly-chev', { title: g.collapsed ? 'Unfold' : 'Fold', on: { click: (e) => { e.stopPropagation(); g.collapsed = !g.collapsed; renderList(); } } }, g.collapsed ? '▸' : '▾'),
    h('button.ly-eye', { title: g.visible === false ? 'Show group' : 'Hide group', on: { click: (e) => { e.stopPropagation(); E.layersChange(g.visible === false ? 'Show group' : 'Hide group', () => { g.visible = g.visible === false; }); } } }, g.visible === false ? '◌' : '👁'),
    h('span.ly-gicon', inp ? '🎭' : '📁'),
    h('div.ly-meta', name, h('span.ly-sub', inp ? `${mem.length} result${mem.length === 1 ? '' : 's'} · ${mem.filter((l) => l.visible).length} shown` : `${mem.length} layer${mem.length === 1 ? '' : 's'}${(g.opacity ?? 1) < 1 ? ` · ${Math.round(g.opacity * 100)}%` : ''}`)),
    inp ? h('button.btn.small.ly-merge', { title: 'Merge the visible result into the background layer, then remove the group', on: { click: (e) => { e.stopPropagation(); layerCmd.inpaintMerge(g.id); } } }, '⤓ Merge') : null,
    h('button.icon-btn.sm', { title: 'Group menu', on: { click: (e) => { e.stopPropagation(); popupMenu(e.currentTarget, [
      { label: '✎ Rename', fn: async () => { const n = await promptDialog('Rename group', g.name); if (n) E.layersChange('Rename group', () => { g.name = n.slice(0, 40); }); } },
      { label: '▲ Move group up', fn: () => layerCmd.groupMove(g.id, 1) },
      { label: '▼ Move group down', fn: () => layerCmd.groupMove(g.id, -1) },
      { sep: true },
      inp ? { label: '⤓ Merge visible result into background', fn: () => layerCmd.inpaintMerge(g.id) } : { label: '⤓ Merge group into one layer', fn: () => layerCmd.groupMerge(g.id) },
      { label: '📂 Ungroup (keep the layers)', fn: () => layerCmd.ungroup(g.id) },
      { label: '🗑 Delete group and its layers', fn: () => layerCmd.groupDelete(g.id) },
    ]); } } }, '⋯'));
  row.addEventListener('click', () => { flushPanel(); E.doc.activeGroup = g.id; renderLayers(); E.refreshPanel(); });
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); row.querySelector('.icon-btn.sm')?.click(); });
  name.addEventListener('dblclick', async (e) => { e.stopPropagation(); const n = await promptDialog('Rename group', g.name); if (n) E.layersChange('Rename group', () => { g.name = n.slice(0, 40); }); });
  row.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-group', g.id); row.classList.add('dragging'); });
  row.addEventListener('dragend', () => row.classList.remove('dragging'));
  dragTarget(row);
  row.addEventListener('drop', (e) => dropOn(row, e, { kind: 'groupHead', id: g.id }));
  return row;
}
const flushPanel = () => E.flushCoalesce?.();

/** Show / hide a layer. In the inpaint results group only one result is shown at a time. */
function setVisible(L, v) {
  E.layersChange(v ? 'Show layer' : 'Hide layer', () => {
    L.visible = v;
    if (v && E.groupOf(L)?.kind === 'inpaint') for (const o of E.members(L.group)) if (o !== L) o.visible = false;
  });
}
layerCmd.setVisible = setVisible;

/** Right-click menu of a layer row. */
/** Reference Inset: border switch and width; a note on the prompt tag. */
function insetControls(L) {
  const toggle = () => { E.layersChange(L.insetBorder ? 'Inset border off' : 'Inset border on', () => { L.insetBorder = !L.insetBorder; }); E.refreshPanel(); };
  return h('div.col',
    switchEl('Thin black border', !!L.insetBorder, toggle, 'A thin black frame around the inset'),
    L.insetBorder ? slider('Border', 1, 12, 1, L.insetBorderWidth || 3, (v) => { E.coalesceStart('Inset border width'); L.insetBorderWidth = v; E.coalesce(); E.emit('pixels', L.id); E.changed(); E.requestDraw(); }, { unit: 'px' }) : null,
    h('p.small.muted', 'While a Reference Inset is visible, “reference inset” is added to the prompt (unless it’s already there).'));
}

function layerMenu(L) {
  const obj = L.kind === 'object';
  const i = E.doc.layers.indexOf(L), below = E.doc.layers[i - 1];
  return [
    obj ? { label: '▦ Convert to pixel layer (rasterise)', fn: () => layerCmd.rasterize() }
      : { label: '⤧ Convert to object layer (move, scale, rotate…)', fn: () => { layerCmd.transform(L, 'Convert to object layer'); E.setTool('move'); } },
    { label: '✎ Rename', fn: async () => { const n = await promptDialog('Rename layer', L.name); if (n) E.layersChange('Rename layer', () => { L.name = n.slice(0, 40); }); } },
    { label: '⧉ Duplicate', fn: () => layerCmd.duplicate() },
    { label: L.visible ? '◌ Hide' : '👁 Show', fn: () => setVisible(L, !L.visible) },
    !obj ? { label: L.lockAlpha ? '🔓 Unlock transparency' : '🔒 Lock transparency', fn: () => E.layersChange('Alpha lock', () => { L.lockAlpha = !L.lockAlpha; }) } : null,
    L.sub === 'inset' ? { label: L.insetBorder ? '▢ Remove the inset border' : '🔲 Thin black border', fn: () => E.layersChange('Inset border', () => { L.insetBorder = !L.insetBorder; }) } : null,
    { sep: true },
    { label: '⤓ Merge down', fn: () => layerCmd.mergeDown(), disabled: !below || below.group !== L.group },
    { label: '📁 New group from this layer', fn: () => layerCmd.groupNew() },
    { label: '📤 Take out of its group', fn: () => E.layersChange('Remove from group', () => { delete L.group; }), disabled: !L.group },
    { sep: true },
    { label: '🎭 Layer → inpaint mask', fn: () => maskOp('fromLayer') },
    { label: '💾 Save layer as stamp', fn: () => layerCmd.toStamp() },
    !obj ? { label: '🧹 Clear layer', fn: () => layerCmd.clear() } : null,
    { label: '🗑 Delete layer', fn: () => layerCmd.delete(), danger: true },
  ].filter(Boolean);
}

function layerRow(L, g) {
  const mini = g?.kind === 'inpaint';   // inpaint results are temporary: half-height rows
  let th = thumbs.get(L.id);
  if (!th || th.mini !== mini || th.canvasRef !== L.canvas || th.corners !== JSON.stringify(L.corners) || th.tf !== `${L.cx},${L.cy},${L.sx},${L.sy},${L.rot}`) {
    th = { c: thumbFor(L, mini ? 26 : 40), mini, canvasRef: L.canvas, corners: JSON.stringify(L.corners), tf: `${L.cx},${L.cy},${L.sx},${L.sy},${L.rot}` };
    thumbs.set(L.id, th);
  }
  const name = h('span.ly-name', L.name);
  const row = h('div.ly-row' + (g ? '.in-group' : '') + (mini ? '.mini' : '') + (L.id === E.doc.activeId && !E.doc.activeGroup ? '.on' : '') + (L.visible ? '' : '.off'), { draggable: true, dataset: { id: L.id } },
    h('button.ly-eye', { title: mini ? (L.visible ? 'Hide' : 'Show this result (hides the others)') : L.visible ? 'Hide' : 'Show', on: { click: (e) => { e.stopPropagation(); setVisible(L, !L.visible); } } }, L.visible ? '👁' : '◌'),
    h('span.ly-thumb', th.c),
    h('div.ly-meta', name, mini ? null : h('span.ly-sub',
      L.kind === 'object' ? (SUB_NAME[subOf(L)] || 'Object') + (L.corners ? ' · perspective' : '') : 'Pixels',
      L.opacity < 1 ? ` · ${Math.round(L.opacity * 100)}%` : '',
      L.blend && L.blend !== 'source-over' ? ` · ${BLENDS.find((b) => b[0] === L.blend)?.[1] || L.blend}` : '')),
    L.lockAlpha ? h('span.ly-badge', { title: 'Alpha locked' }, '🔒') : null,
    L.kind === 'object' ? h('span.ly-badge', { title: 'Transformable object' }, SUB_ICON[subOf(L)] || '🖼') : null);
  row.addEventListener('click', () => E.setActive(L.id));
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); E.setActive(L.id); popupMenu({ x: e.clientX, y: e.clientY }, layerMenu(L)); });
  name.addEventListener('dblclick', async (e) => { e.stopPropagation(); const n = await promptDialog('Rename layer', L.name); if (n) E.layersChange('Rename layer', () => { L.name = n.slice(0, 40); }); });
  row.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-layer', L.id); row.classList.add('dragging'); });
  row.addEventListener('dragend', () => row.classList.remove('dragging'));
  dragTarget(row);
  row.addEventListener('drop', (e) => dropOn(row, e, L));
  return row;
}
function refreshThumbs() {
  if (!listEl || !E.doc) return;
  for (const row of listEl.querySelectorAll('.ly-row')) {
    const L = E.layer(row.dataset.id);
    if (!L) continue;
    const mini = row.classList.contains('mini');
    const c = thumbFor(L, mini ? 26 : 40);
    const slot = row.querySelector('.ly-thumb');
    slot.replaceChildren(c);
    thumbs.set(L.id, { c, mini, canvasRef: L.canvas, corners: JSON.stringify(L.corners), tf: `${L.cx},${L.cy},${L.sx},${L.sy},${L.rot}` });
  }
}
