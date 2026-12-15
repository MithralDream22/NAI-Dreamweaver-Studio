// Shapes (rect, ellipse, line, arrow) as editable layers: click a shape layer to change its style at any
// time; transform it (incl. perspective) like any object. Port of the "Text & Shapes Tools" userscript.
// (Text and speech bubbles live in textTools.js.)

import { colorSlot } from './colorBox.js';
import { h, makeCanvas, lsGet, lsSet, debounce, clamp } from '../util.js';
import { slider, switchEl, seg, select } from '../ui/widgets.js';
import { makeObj, drawObj, objBounds } from './editor.js';
import { createTransformer, transformButtons } from './transform.js';

let E = null;

// ------------------------------------------------------------------ shared

/** Topmost visible layer of a sub-type under p (by bounding quad / box). */
function hitSub(p, sub) {
  for (let i = E.doc.layers.length - 1; i >= 0; i--) {
    const L = E.doc.layers[i];
    if (!L.visible || L.kind !== 'object' || L.sub !== sub) continue;
    const b = objBounds(L);
    if (p.x >= b.x && p.y >= b.y && p.x <= b.x + b.w && p.y <= b.y + b.h) return L;
  }
  return null;
}
// colour swatches edited with the colour wheel above the tool options
const colorInput = (value, onInput, title) => colorSlot('shape:' + title, value, onInput, title);
function setParam(L, key, v, render) {
  E.coalesceStart('Edit ' + (L.sub === 'text' ? 'text' : 'shape'));
  L.params[key] = v;
  L.canvas = render(L.params);
  if (key === 'opacity') L.opacity = v;
  E.coalesce();
}

// ------------------------------------------------------------------ shapes

const scfg = Object.assign({ type: 'rect', hasFill: false, fill: '#ffffff', hasStroke: true, stroke: '#00e5ff', strokeWidth: 4, cornerRadius: 0, opacity: 1, dash: false }, lsGet('ndws.shape.v1', {}));
const saveS = debounce(() => lsSet('ndws.shape.v1', scfg), 200);
let shapeTransformer = null, drag = null;
const curShape = () => { const L = E.activeObject(); return L && L.sub === 'shape' ? L : null; };

export function renderShape(c) {
  const w = c.w, hh = c.h;
  const sw = c.hasStroke || c.type === 'line' || c.type === 'arrow' ? Math.max(1, c.strokeWidth) : 0;
  const pad = Math.ceil(sw + 2) + (c.type === 'arrow' ? Math.max(14, sw * 3.5) : 0);
  const cv = makeCanvas(Math.max(2, Math.ceil(w + pad * 2)), Math.max(2, Math.ceil(hh + pad * 2))), x = cv.getContext('2d');
  x.translate(pad, pad);
  if (c.dash) x.setLineDash([sw * 3, sw * 2]);
  if (c.type === 'rect') {
    const r = clamp(c.cornerRadius || 0, 0, Math.min(w, hh) / 2);
    x.beginPath(); if (r > 0 && x.roundRect) x.roundRect(0, 0, w, hh, r); else x.rect(0, 0, w, hh);
    if (c.hasFill) { x.fillStyle = c.fill; x.fill(); }
    if (c.hasStroke) { x.strokeStyle = c.stroke; x.lineWidth = sw; x.lineJoin = 'round'; x.stroke(); }
  } else if (c.type === 'circle') {
    x.beginPath(); x.ellipse(w / 2, hh / 2, Math.max(0.5, w / 2), Math.max(0.5, hh / 2), 0, 0, Math.PI * 2);
    if (c.hasFill) { x.fillStyle = c.fill; x.fill(); }
    if (c.hasStroke) { x.strokeStyle = c.stroke; x.lineWidth = sw; x.stroke(); }
  } else {
    const head = c.type === 'arrow' ? Math.min(w * 0.45, Math.max(14, sw * 3.5)) : 0;
    x.strokeStyle = c.stroke; x.lineWidth = sw; x.lineCap = 'round';
    x.beginPath(); x.moveTo(0, hh / 2); x.lineTo(Math.max(0, w - head * 0.7), hh / 2); x.stroke();
    x.setLineDash([]);
    if (head) { x.fillStyle = c.stroke; x.beginPath(); x.moveTo(w, hh / 2); x.lineTo(w - head, hh / 2 - head * 0.55); x.lineTo(w - head, hh / 2 + head * 0.55); x.closePath(); x.fill(); }
  }
  return cv;
}
function shapeFromDrag(a, b, shift) {
  let dx = b.x - a.x, dy = b.y - a.y;
  const params = { ...scfg };
  if (scfg.type === 'line' || scfg.type === 'arrow') {
    let ang = Math.atan2(dy, dx); const len = Math.hypot(dx, dy);
    if (shift) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
    Object.assign(params, { w: len, h: 0 });
    return { params, cx: a.x + (Math.cos(ang) * len) / 2, cy: a.y + (Math.sin(ang) * len) / 2, rot: ang };
  }
  if (shift) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m; }
  Object.assign(params, { w: Math.abs(dx), h: Math.abs(dy) });
  return { params, cx: a.x + dx / 2, cy: a.y + dy / 2, rot: 0 };
}
const setShape = (k) => (v) => { scfg[k] = v; saveS(); const o = curShape(); if (o) setParam(o, k, v, renderShape); };

export const shapesTool = {
  id: 'shapes', icon: '◆', label: 'Shapes', short: 'Shapes', key: 'U', cursor: 'crosshair', allowMouse: true, sepAfter: true,
  help: 'Drag to draw a shape layer. Shift makes squares / circles / 15° lines. Click a shape layer to restyle it any time; handles transform it (📐 for perspective).',
  init(e) { E = e; shapeTransformer = createTransformer(E, () => curShape(), () => E.coalesce()); },
  onDown(p) {
    const o = curShape();
    if (o && shapeTransformer.hit(p)) { E.coalesceStart('Transform shape'); shapeTransformer.down(p); return; }
    drag = { a: p, b: p };
  },
  onMove(p) {
    if (shapeTransformer.move(p, E.keys)) return;
    if (drag) drag.b = p;
  },
  onHover(p) { E.viewEl().style.cursor = (curShape() && shapeTransformer.cursorAt(p)) || 'crosshair'; },
  onUp() {
    if (shapeTransformer.up()) { E.flushCoalesce(); E.refreshPanel(); return; }
    const d = drag; drag = null;
    if (!d) return;
    if (Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y) < 4) {
      const hit = hitSub(d.a, 'shape');
      if (hit) E.setActive(hit.id);
      return;
    }
    const s = shapeFromDrag(d.a, d.b, E.keys.shift);
    const names = { rect: 'Rectangle', circle: 'Ellipse', line: 'Line', arrow: 'Arrow' };
    E.addObjectLayer(renderShape(s.params), { name: names[s.params.type], sub: 'shape', params: s.params, cx: s.cx, cy: s.cy, rot: s.rot, fit: false, scale: 1, tool: false, label: 'Draw shape' });
    E.layer(E.doc.activeId).opacity = s.params.opacity;
    E.refreshPanel();
  },
  drawOverlay(ctx) {
    if (drag && Math.hypot(drag.b.x - drag.a.x, drag.b.y - drag.a.y) >= 4) {
      const s = shapeFromDrag(drag.a, drag.b, E.keys.shift);
      drawObj(ctx, makeObj(renderShape(s.params), s.cx, s.cy, { rot: s.rot, opacity: s.params.opacity }));
    } else if (curShape()) shapeTransformer.draw(ctx);
  },
  options(el) {
    const c = curShape()?.params || scfg;
    el.append(
      h('div.opt-group', [['rect', '▭', 'Rectangle'], ['circle', '◯', 'Ellipse'], ['line', '╱', 'Line'], ['arrow', '➔', 'Arrow']].map(([id, ic, t]) => h('button.opt-btn' + (scfg.type === id ? '.on' : ''), { title: t + ' (for the next shape)', on: { click: () => { scfg.type = id; saveS(); E.refreshOptions(); } } }, ic))),
      h('span.opt-sep'),
      switchEl('Fill', c.hasFill, setShape('hasFill')), colorInput(c.fill, setShape('fill'), 'Fill colour'),
      switchEl('Outline', c.hasStroke, setShape('hasStroke')), colorInput(c.stroke, setShape('stroke'), 'Outline / line colour'),
      slider('Width', 1, 60, 1, c.strokeWidth, setShape('strokeWidth')));
  },
  panel(el) {
    const o = curShape();
    const c = o?.params || scfg;
    el.append(h('p.small.muted', o ? 'Editing the selected shape layer.' : 'Drag on the canvas to draw. These settings are used for new shapes.'),
      switchEl('Dashed', !!c.dash, setShape('dash')),
      (o ? o.params.type : scfg.type) === 'rect' ? slider('Corner radius', 0, 200, 1, c.cornerRadius, setShape('cornerRadius')) : null,
      slider('Opacity', 0.05, 1, 0.01, c.opacity, setShape('opacity')));
    if (o) {
      el.append(h('div.label', 'Transform'), h('div.row.wrap', ...transformButtons(E, o, () => { E.coalesce(); E.flushCoalesce(); E.refreshPanel(); }, () => E.coalesceStart('Transform shape'))),
        h('button.btn.small', { title: 'Turn into pixels', on: { click: () => E.rasterize(o) } }, '▦ Rasterise'));
    }
  },
};
