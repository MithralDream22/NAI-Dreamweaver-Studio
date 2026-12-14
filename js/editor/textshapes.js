// Text (multi-line, outline, perspective warp) and Shapes (rect, ellipse, line, arrow).
// Port of the "Text & Shapes Tools" userscript.

import { h, makeCanvas, lsGet, lsSet, debounce, clamp } from '../util.js';
import { slider, switchEl, seg, select } from '../ui/widgets.js';
import { makeObj, objBounds, bakeObj } from './editor.js';
import { createTransformer, transformButtons, drawPerspectiveWarp, objCorners } from './transform.js';

let E = null;
const FONTS = [['Caveat', 'Caveat (handwriting)'], ['Merriweather', 'Merriweather (serif)'], ['Barlow', 'Barlow (clean sans)'], ['system-ui', 'System sans'], ['Georgia', 'Georgia'], ['Impact', 'Impact'], ['Comic Sans MS', 'Comic Sans']];
let fontsLoaded = false;
function loadFonts() {
  if (fontsLoaded) return;
  fontsLoaded = true;
  document.head.append(h('link', { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Barlow:ital,wght@0,400;0,700;1,400;1,700&family=Caveat:wght@400;700&family=Merriweather:ital,wght@0,400;0,700;1,400;1,700&display=swap' }));
}

// ------------------------------------------------------------------ text

const tcfg = Object.assign({ content: 'Text', fontFamily: 'Caveat', fontSize: 48, bold: true, italic: false, align: 'center', fill: '#ffffff', hasStroke: true, stroke: '#000000', strokeWidth: 3, opacity: 1 }, lsGet('ndws.text.v1', {}));
const saveT = debounce(() => lsSet('ndws.text.v1', tcfg), 200);
let textTransformer = null;

function renderText(c = tcfg) {
  const cv = makeCanvas(10, 10), x = cv.getContext('2d');
  const font = `${c.italic ? 'italic ' : ''}${c.bold ? 'bold ' : ''}${c.fontSize}px "${c.fontFamily}", sans-serif`;
  x.font = font;
  const lines = String(c.content || ' ').split(/\r?\n/);
  const maxW = Math.max(...lines.map((l) => x.measureText(l || ' ').width));
  const sw = c.hasStroke ? Math.max(0, c.strokeWidth) : 0;
  const pad = Math.max(16, sw * 3 + 12), lh = Math.ceil(c.fontSize * 1.28);
  cv.width = Math.max(48, Math.ceil(maxW) + pad * 2);
  cv.height = Math.max(44, lines.length * lh + pad * 2);
  x.font = font; x.textBaseline = 'middle'; x.textAlign = c.align;
  const dx = c.align === 'left' ? pad : c.align === 'right' ? cv.width - pad : cv.width / 2;
  lines.forEach((l, i) => {
    const y = pad + (i + 0.5) * lh;
    if (sw > 0) { x.strokeStyle = c.stroke; x.lineWidth = sw; x.lineJoin = 'round'; x.miterLimit = 2; x.strokeText(l, dx, y); }
    x.fillStyle = c.fill; x.fillText(l, dx, y);
  });
  return cv;
}
const warp = (ctx, o) => drawPerspectiveWarp(ctx, o.canvas, o.corners);
const curText = () => (E.floating?.kind === 'text' ? E.floating.obj : null);

function placeText(p) {
  loadFonts();
  const obj = makeObj(renderText(), p.x, p.y, { name: 'Text', opacity: tcfg.opacity });
  E.startFloating(obj, { kind: 'text', tool: 'text' });
  E.refreshPanel();
  setTimeout(() => { const ta = document.querySelector('.ed-panel textarea.text-content'); ta?.focus(); ta?.select(); }, 30);
  textHud();
}
function rerenderText() {
  const o = curText();
  if (!o) return;
  const old = o.canvas;
  o.canvas = renderText();
  o.opacity = tcfg.opacity;
  if (o.corners) { /* keep pins */ } else if (old.width && old.height) { /* keep scale */ }
  E.requestDraw();
}
function textHud() {
  const o = curText();
  if (!o || E.tool?.id !== 'text') { if (E.tool?.id === 'text') E.setHud(null); return; }
  const b = objBounds(o);
  E.setHud([
    ...(o.corners ? [] : transformButtons(E, o)),
    h('button.btn' + (o.corners ? '.on' : ''), { title: 'Perspective: drag the 4 corner pins', on: { click: () => { if (o.corners) { o.corners = null; o.warp = null; } else { o.corners = objCorners(o); o.warp = warp; } E.requestDraw(); textHud(); } } }, '📐 Perspective'),
    h('button.btn', { title: 'Bake a copy and keep editing', on: { click: () => bakeObj(o, 'Stamp text') } }, '📌 Stamp copy'),
    h('button.btn.primary', { title: 'Commit (Enter / Ctrl+Enter in the text box)', on: { click: () => E.commitFloating() } }, '✓'),
    h('button.btn', { title: 'Discard (Esc)', on: { click: () => E.discardFloating() } }, '✕'),
  ], { x: b.x + b.w / 2, y: b.y + b.h });
}

export const textTool = {
  id: 'text', icon: '🔤', label: 'Text', key: 'T', cursor: 'text', keepsFloating: true, allowMouse: true,
  help: 'Click the canvas to place text, type in the panel. Drag to move, handles to scale/rotate, 📐 for perspective. Ctrl+Enter in the text box commits.',
  init(e) { E = e; textTransformer = createTransformer(E, curText, () => textHud()); E.on('floating', () => { if (E.tool?.id === 'text') { textHud(); } }); },
  activate() { loadFonts(); textHud(); },
  deactivate() { E.setHud(null); },
  onDown(p) {
    if (curText() && textTransformer.down(p)) return;
    if (E.floating) { E.commitFloating(); return; }
    placeText(p);
  },
  onMove(p) { textTransformer.move(p, E.keys); },
  onHover(p) { document.querySelector('.ed-view').style.cursor = textTransformer.cursorAt(p) || 'text'; },
  onUp() { if (textTransformer.up()) textHud(); },
  drawOverlay(ctx) { if (curText()) textTransformer.draw(ctx); },
  panel(el) {
    loadFonts();
    const ta = h('textarea.field.text-content', { rows: 3, value: tcfg.content });
    ta.addEventListener('input', () => { tcfg.content = ta.value; saveT(); rerenderText(); });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); E.commitFloating(); } if (e.key === 'Escape') { ta.blur(); } });
    const upd = (k) => (v) => { tcfg[k] = v; saveT(); rerenderText(); };
    el.append(ta,
      h('div.row', select(FONTS, tcfg.fontFamily, upd('fontFamily'))),
      slider('Size', 8, 300, 1, tcfg.fontSize, upd('fontSize')),
      h('div.row.wrap',
        h('button.btn.small' + (tcfg.bold ? '.on' : ''), { on: { click: () => { tcfg.bold = !tcfg.bold; saveT(); rerenderText(); E.refreshPanel(); } } }, h('b', 'B')),
        h('button.btn.small' + (tcfg.italic ? '.on' : ''), { on: { click: () => { tcfg.italic = !tcfg.italic; saveT(); rerenderText(); E.refreshPanel(); } } }, h('i', 'I')),
        seg([['left', '⯇'], ['center', '≡'], ['right', '⯈']], tcfg.align, upd('align'))),
      h('div.row', h('span.small.muted.grow', 'Fill'), h('input', { type: 'color', value: tcfg.fill, on: { input: (e) => upd('fill')(e.target.value) } })),
      switchEl('Outline', tcfg.hasStroke, upd('hasStroke')),
      h('div.row', h('span.small.muted.grow', 'Outline colour'), h('input', { type: 'color', value: tcfg.stroke, on: { input: (e) => upd('stroke')(e.target.value) } })),
      slider('Outline', 0, 30, 1, tcfg.strokeWidth, upd('strokeWidth')),
      slider('Opacity', 0.05, 1, 0.01, tcfg.opacity, upd('opacity')),
      h('button.btn.small', { on: { click: () => { const vr = document.querySelector('.ed-view').getBoundingClientRect(); placeText(E.toDoc({ clientX: vr.left + vr.width / 2, clientY: vr.top + vr.height / 2 })); } } }, 'Place text in view centre'));
    if (curText()) el.append(h('div.row.wrap', ...transformButtons(E, curText())));
  },
};

// ------------------------------------------------------------------ shapes

const scfg = Object.assign({ type: 'rect', hasFill: false, fill: '#ffffff', hasStroke: true, stroke: '#00e5ff', strokeWidth: 4, cornerRadius: 0, opacity: 1 }, lsGet('ndws.shape.v1', {}));
const saveS = debounce(() => lsSet('ndws.shape.v1', scfg), 200);
let shapeTransformer = null, drag = null;
const curShape = () => (E.floating?.kind === 'shape' ? E.floating.obj : null);

function renderShape(w, hh, c = scfg) {
  const sw = c.hasStroke || c.type === 'line' || c.type === 'arrow' ? Math.max(1, c.strokeWidth) : 0;
  const pad = Math.ceil(sw + 2) + (c.type === 'arrow' ? Math.max(14, sw * 3.5) : 0);
  const cv = makeCanvas(Math.max(2, w + pad * 2), Math.max(2, hh + pad * 2)), x = cv.getContext('2d');
  x.translate(pad, pad);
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
    if (head) { x.fillStyle = c.stroke; x.beginPath(); x.moveTo(w, hh / 2); x.lineTo(w - head, hh / 2 - head * 0.55); x.lineTo(w - head, hh / 2 + head * 0.55); x.closePath(); x.fill(); }
  }
  return cv;
}
function shapeFromDrag(a, b, shift) {
  let dx = b.x - a.x, dy = b.y - a.y;
  if (scfg.type === 'line' || scfg.type === 'arrow') {
    let ang = Math.atan2(dy, dx), len = Math.hypot(dx, dy);
    if (shift) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
    const cv = renderShape(len, 0);
    return { canvas: cv, cx: a.x + (Math.cos(ang) * len) / 2, cy: a.y + (Math.sin(ang) * len) / 2, rot: ang, geom: { w: len, h: 0 } };
  }
  if (shift) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m; }
  const w = Math.abs(dx), hh = Math.abs(dy);
  return { canvas: renderShape(w, hh), cx: a.x + dx / 2, cy: a.y + dy / 2, rot: 0, geom: { w, h: hh } };
}
function rerenderShape() {
  const o = curShape();
  if (!o) return;
  o.canvas = renderShape(o.geom.w, o.geom.h);
  o.opacity = scfg.opacity;
  E.requestDraw();
}
function shapeHud() {
  const o = curShape();
  if (!o || E.tool?.id !== 'shapes') { if (E.tool?.id === 'shapes') E.setHud(null); return; }
  const b = objBounds(o);
  E.setHud([...transformButtons(E, o),
    h('button.btn', { on: { click: () => bakeObj(o, 'Stamp shape') } }, '📌 Stamp copy'),
    h('button.btn.primary', { on: { click: () => E.commitFloating() } }, '✓'),
    h('button.btn', { on: { click: () => E.discardFloating() } }, '✕')], { x: b.x + b.w / 2, y: b.y + b.h });
}

export const shapesTool = {
  id: 'shapes', icon: '⬛', label: 'Shapes', key: 'U', cursor: 'crosshair', keepsFloating: true, allowMouse: true, sepAfter: false,
  help: 'Drag to draw. Shift makes squares / circles / 15° lines. Settings apply live to the shape you just drew. Enter commits, Esc discards.',
  init(e) { E = e; shapeTransformer = createTransformer(E, curShape, () => shapeHud()); E.on('floating', () => { if (E.tool?.id === 'shapes') shapeHud(); }); },
  activate() { shapeHud(); },
  deactivate() { E.setHud(null); },
  onDown(p) {
    if (curShape() && shapeTransformer.down(p)) return;
    if (E.floating) E.commitFloating();
    drag = { a: p };
  },
  onMove(p) {
    if (shapeTransformer.move(p, E.keys)) return;
    if (!drag) return;
    const s = shapeFromDrag(drag.a, p, E.keys.shift);
    if (!curShape()) E.startFloating(makeObj(s.canvas, s.cx, s.cy, { name: 'Shape', rot: s.rot, geom: s.geom, opacity: scfg.opacity }), { kind: 'shape', tool: 'shapes' });
    else Object.assign(curShape(), s);
  },
  onHover(p) { document.querySelector('.ed-view').style.cursor = shapeTransformer.cursorAt(p) || 'crosshair'; },
  onUp() { shapeTransformer.up(); drag = null; shapeHud(); },
  drawOverlay(ctx) { if (curShape()) shapeTransformer.draw(ctx); },
  panel(el) {
    const upd = (k) => (v) => { scfg[k] = v; saveS(); rerenderShape(); };
    el.append(
      seg([['rect', '▭'], ['circle', '◯'], ['line', '╱'], ['arrow', '➔']], scfg.type, (v) => { scfg.type = v; saveS(); E.refreshPanel(); }, '.block'),
      switchEl('Fill', scfg.hasFill, upd('hasFill')),
      h('div.row', h('span.small.muted.grow', 'Fill colour'), h('input', { type: 'color', value: scfg.fill, on: { input: (e) => upd('fill')(e.target.value) } })),
      switchEl('Outline', scfg.hasStroke, upd('hasStroke')),
      h('div.row', h('span.small.muted.grow', 'Outline / line colour'), h('input', { type: 'color', value: scfg.stroke, on: { input: (e) => upd('stroke')(e.target.value) } })),
      slider('Width', 1, 60, 1, scfg.strokeWidth, upd('strokeWidth')),
      scfg.type === 'rect' ? slider('Corner radius', 0, 200, 1, scfg.cornerRadius, upd('cornerRadius')) : null,
      slider('Opacity', 0.05, 1, 0.01, scfg.opacity, upd('opacity')));
  },
};
