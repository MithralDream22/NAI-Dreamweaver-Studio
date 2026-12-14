// Text (multi-line, outline) and Shapes (rect, ellipse, line, arrow) as editable layers: click a text or
// shape layer to change its content and style at any time; transform it (incl. perspective) like any object.
// Port of the "Text & Shapes Tools" userscript.

import { h, makeCanvas, lsGet, lsSet, debounce, clamp } from '../util.js';
import { slider, switchEl, seg, select } from '../ui/widgets.js';
import { makeObj, drawObj, objBounds } from './editor.js';
import { createTransformer, transformButtons } from './transform.js';

let E = null;
const FONTS = [['Caveat', 'Caveat (handwriting)'], ['Merriweather', 'Merriweather (serif)'], ['Barlow', 'Barlow (clean sans)'], ['system-ui', 'System sans'], ['Georgia', 'Georgia'], ['Impact', 'Impact'], ['Comic Sans MS', 'Comic Sans']];
let fontsLoaded = false;
function loadFonts() {
  if (fontsLoaded) return;
  fontsLoaded = true;
  document.head.append(h('link', { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Barlow:ital,wght@0,400;0,700;1,400;1,700&family=Caveat:wght@400;700&family=Merriweather:ital,wght@0,400;0,700;1,400;1,700&display=swap' }));
}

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
const colorInput = (value, onInput, title) => h('input.color-in', { type: 'color', value, title, on: { input: (e) => onInput(e.target.value) } });
function setParam(L, key, v, render) {
  E.coalesceStart('Edit ' + (L.sub === 'text' ? 'text' : 'shape'));
  L.params[key] = v;
  L.canvas = render(L.params);
  if (key === 'opacity') L.opacity = v;
  E.coalesce();
}

// ------------------------------------------------------------------ text

const tcfg = Object.assign({ content: 'Text', fontFamily: 'Caveat', fontSize: 48, bold: true, italic: false, align: 'center', fill: '#ffffff', hasStroke: true, stroke: '#000000', strokeWidth: 3, opacity: 1, lineHeight: 1.28, letterSpacing: 0, shadow: false }, lsGet('ndws.text.v1', {}));
const saveT = debounce(() => lsSet('ndws.text.v1', tcfg), 200);
let textTransformer = null;

function renderText(c = tcfg) {
  const cv = makeCanvas(10, 10), x = cv.getContext('2d');
  const font = `${c.italic ? 'italic ' : ''}${c.bold ? 'bold ' : ''}${c.fontSize}px "${c.fontFamily}", sans-serif`;
  x.font = font;
  if ('letterSpacing' in x) x.letterSpacing = (c.letterSpacing || 0) + 'px';
  const lines = String(c.content || ' ').split(/\r?\n/);
  const maxW = Math.max(...lines.map((l) => x.measureText(l || ' ').width));
  const sw = c.hasStroke ? Math.max(0, c.strokeWidth) : 0;
  const sh = c.shadow ? Math.ceil(c.fontSize * 0.12) : 0;
  const pad = Math.max(16, sw * 3 + 12) + sh, lh = Math.ceil(c.fontSize * (c.lineHeight || 1.28));
  cv.width = Math.max(48, Math.ceil(maxW) + pad * 2);
  cv.height = Math.max(44, lines.length * lh + pad * 2);
  x.font = font; x.textBaseline = 'middle'; x.textAlign = c.align;
  if ('letterSpacing' in x) x.letterSpacing = (c.letterSpacing || 0) + 'px';
  const dx = c.align === 'left' ? pad : c.align === 'right' ? cv.width - pad : cv.width / 2;
  lines.forEach((l, i) => {
    const y = pad + (i + 0.5) * lh;
    if (sh) { x.save(); x.shadowColor = 'rgba(0,0,0,.55)'; x.shadowBlur = sh; x.shadowOffsetX = sh / 2; x.shadowOffsetY = sh / 2; x.fillStyle = c.fill; x.fillText(l, dx, y); x.restore(); }
    if (sw > 0) { x.strokeStyle = c.stroke; x.lineWidth = sw; x.lineJoin = 'round'; x.miterLimit = 2; x.strokeText(l, dx, y); }
    x.fillStyle = c.fill; x.fillText(l, dx, y);
  });
  return cv;
}
const curText = () => { const L = E.activeObject(); return L && L.sub === 'text' ? L : null; };

function placeText(p) {
  loadFonts();
  const params = { ...tcfg };
  E.addObjectLayer(renderText(params), { name: 'Text: ' + (params.content.split('\n')[0] || 'Text').slice(0, 20), sub: 'text', params, cx: p.x, cy: p.y, fit: false, scale: 1, tool: false, label: 'Add text' });
  E.refreshPanel();
  focusText(true);
}
function focusText(select) {
  setTimeout(() => { const ta = document.querySelector('.ed-tool-panel textarea.text-content'); if (ta) { ta.focus(); if (select) ta.select(); } }, 40);
  if (document.fonts?.ready) document.fonts.ready.then(() => { const o = curText(); if (o) { o.canvas = renderText(o.params); E.changed(); } });
}
const setText = (k) => (v) => {
  tcfg[k] = v; saveT();
  const o = curText();
  if (!o) return;
  setParam(o, k, v, renderText);
  if (k === 'content') { o.name = 'Text: ' + (v.split('\n')[0] || 'Text').slice(0, 20); E.emit('layersProps'); }
};

export const textTool = {
  id: 'text', icon: '🔤', label: 'Text', short: 'Text', key: 'T', cursor: 'text', allowMouse: true,
  help: 'Click empty canvas to add a text layer; click an existing text layer to edit it. Type in the panel on the right. Handles move, scale and rotate; 📐 Perspective gives corner pins. Text stays editable until you rasterise the layer.',
  init(e) { E = e; textTransformer = createTransformer(E, () => curText(), () => E.coalesce()); },
  activate() { loadFonts(); },
  onDown(p) {
    const o = curText();
    if (o && textTransformer.hit(p)) { E.coalesceStart('Transform text'); textTransformer.down(p); return; }
    const hit = hitSub(p, 'text');
    if (hit) { E.setActive(hit.id); E.coalesceStart('Move text'); textTransformer.down(p); focusText(false); return; }
    placeText(p);
  },
  onMove(p) { textTransformer.move(p, E.keys); },
  onHover(p) { E.viewEl().style.cursor = (curText() && textTransformer.cursorAt(p)) || (hitSub(p, 'text') ? 'pointer' : 'text'); },
  onUp() { if (textTransformer.up()) { E.flushCoalesce(); E.refreshPanel(); } },
  drawOverlay(ctx) { if (curText()) textTransformer.draw(ctx); },
  options(el) {
    loadFonts();
    const c = curText()?.params || tcfg;
    el.append(
      select(FONTS, c.fontFamily, setText('fontFamily'), '.field.font-sel'),
      slider('Size', 8, 300, 1, c.fontSize, setText('fontSize')),
      h('div.opt-group',
        h('button.opt-btn' + (c.bold ? '.on' : ''), { title: 'Bold', on: { click: () => { setText('bold')(!c.bold); E.refreshOptions(); } } }, h('b', 'B')),
        h('button.opt-btn' + (c.italic ? '.on' : ''), { title: 'Italic', on: { click: () => { setText('italic')(!c.italic); E.refreshOptions(); } } }, h('i', 'I'))),
      h('div.opt-group', [['left', '⯇', 'Align left'], ['center', '≡', 'Centre'], ['right', '⯈', 'Align right']].map(([id, ic, t]) => h('button.opt-btn' + (c.align === id ? '.on' : ''), { title: t, on: { click: () => { setText('align')(id); E.refreshOptions(); } } }, ic))),
      h('span.opt-sep'),
      h('label.opt-color', 'Fill', colorInput(c.fill, setText('fill'))),
      switchEl('Outline', c.hasStroke, (v) => { setText('hasStroke')(v); }),
      h('label.opt-color', colorInput(c.stroke, setText('stroke'), 'Outline colour')));
  },
  panel(el) {
    loadFonts();
    const o = curText();
    const c = o?.params || tcfg;
    const ta = h('textarea.field.text-content', { rows: 3, value: c.content, placeholder: 'Type your text…' });
    ta.addEventListener('input', () => setText('content')(ta.value));
    ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') ta.blur(); });
    el.append(
      h('p.small.muted', o ? 'Editing the selected text layer.' : 'Click the canvas to add text. These settings are used for new text.'),
      ta,
      slider('Outline width', 0, 30, 1, c.strokeWidth, setText('strokeWidth')),
      slider('Line height', 0.8, 2.5, 0.02, c.lineHeight || 1.28, setText('lineHeight')),
      slider('Letter spacing', -10, 40, 1, c.letterSpacing || 0, setText('letterSpacing')),
      switchEl('Drop shadow', !!c.shadow, setText('shadow')),
      slider('Opacity', 0.05, 1, 0.01, c.opacity, setText('opacity')));
    if (o) {
      el.append(h('div.label', 'Transform'), h('div.row.wrap', ...transformButtons(E, o, () => { E.coalesce(); E.flushCoalesce(); E.refreshPanel(); }, () => E.coalesceStart('Transform text'))));
      el.append(h('div.row.wrap',
        h('button.btn.small', { on: { click: () => placeText(centerPt()) } }, '＋ New text'),
        h('button.btn.small', { title: 'Turn into pixels (no longer editable as text)', on: { click: () => E.rasterize(o) } }, '▦ Rasterise')));
    } else el.append(h('button.btn.small', { on: { click: () => placeText(centerPt()) } }, '＋ Add text in the view centre'));
  },
};
function centerPt() { const vr = E.viewRect(); return E.toDoc({ clientX: vr.left + vr.width / 2, clientY: vr.top + vr.height / 2 }); }

// ------------------------------------------------------------------ shapes

const scfg = Object.assign({ type: 'rect', hasFill: false, fill: '#ffffff', hasStroke: true, stroke: '#00e5ff', strokeWidth: 4, cornerRadius: 0, opacity: 1, dash: false }, lsGet('ndws.shape.v1', {}));
const saveS = debounce(() => lsSet('ndws.shape.v1', scfg), 200);
let shapeTransformer = null, drag = null;
const curShape = () => { const L = E.activeObject(); return L && L.sub === 'shape' ? L : null; };

function renderShape(c) {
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
