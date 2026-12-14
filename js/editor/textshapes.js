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

// ------------------------------------------------------------------ text (GIMP-style text boxes)
// Click the canvas to open an empty text box and type straight into it; drag to make a box with a fixed
// width (lines wrap). Click a text layer to edit it again. Clicking outside finishes the box, and a box
// left empty is removed.

const tcfg = Object.assign({ fontFamily: 'Caveat', fontSize: 48, bold: true, italic: false, align: 'left', fill: '#ffffff', hasStroke: true, stroke: '#000000', strokeWidth: 3, opacity: 1, lineHeight: 1.28, letterSpacing: 0, shadow: false }, lsGet('ndws.text.v2', {}));
const saveT = debounce(() => { const { content, boxW, ...style } = tcfg; lsSet('ndws.text.v2', style); }, 200);
let textTransformer = null;

const fontOf = (c) => `${c.italic ? 'italic ' : ''}${c.bold ? 'bold ' : ''}${c.fontSize}px "${c.fontFamily}", sans-serif`;
const textPad = (c) => Math.max(10, (c.hasStroke ? Math.max(0, c.strokeWidth) : 0) * 1.5 + 6) + (c.shadow ? Math.ceil(c.fontSize * 0.12) : 0);

/** Split text into lines; with a fixed box width, wrap words (and over-long words) to fit. */
function layoutLines(x, c) {
  const raw = String(c.content ?? '').split(/\r?\n/);
  if (!c.boxW) return raw;
  const maxW = Math.max(8, c.boxW - textPad(c) * 2);
  const out = [];
  for (const para of raw) {
    if (!para) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      const tryLine = line + word;
      if (x.measureText(tryLine).width <= maxW || !line.trim()) {
        if (x.measureText(tryLine).width > maxW && !line.trim()) {
          // a single word wider than the box: break it by characters
          for (const ch of word) { if (x.measureText(line + ch).width > maxW && line) { out.push(line); line = ''; } line += ch; }
        } else line = tryLine;
      } else { out.push(line.replace(/\s+$/, '')); line = word.replace(/^\s+/, ''); }
    }
    out.push(line);
  }
  return out;
}

function renderText(c = tcfg) {
  const cv = makeCanvas(10, 10), x = cv.getContext('2d');
  const setup = () => { x.font = fontOf(c); if ('letterSpacing' in x) x.letterSpacing = (c.letterSpacing || 0) + 'px'; };
  setup();
  const lines = layoutLines(x, c);
  const maxW = Math.max(0, ...lines.map((l) => x.measureText(l).width));
  const sw = c.hasStroke ? Math.max(0, c.strokeWidth) : 0;
  const sh = c.shadow ? Math.ceil(c.fontSize * 0.12) : 0;
  const pad = textPad(c), lh = Math.ceil(c.fontSize * (c.lineHeight || 1.28));
  cv.width = c.boxW ? Math.max(24, Math.round(c.boxW)) : Math.max(Math.ceil(c.fontSize * 0.6) + pad * 2, Math.ceil(maxW) + pad * 2);
  cv.height = Math.max(lh + pad * 2, lines.length * lh + pad * 2);
  setup(); x.textBaseline = 'middle'; x.textAlign = c.align;
  const dx = c.align === 'left' ? pad : c.align === 'right' ? cv.width - pad : cv.width / 2;
  lines.forEach((l, i) => {
    const y = pad + (i + 0.5) * lh;
    if (sh) { x.save(); x.shadowColor = 'rgba(0,0,0,.55)'; x.shadowBlur = sh; x.shadowOffsetX = sh / 2; x.shadowOffsetY = sh / 2; x.fillStyle = c.fill; x.fillText(l, dx, y); x.restore(); }
    if (sw > 0) { x.strokeStyle = c.stroke; x.lineWidth = sw; x.lineJoin = 'round'; x.miterLimit = 2; x.strokeText(l, dx, y); }
    x.fillStyle = c.fill; x.fillText(l, dx, y);
  });
  cv._pad = pad; cv._lh = lh;
  return cv;
}
const curText = () => { const L = E.activeObject(); return L && L.sub === 'text' ? L : null; };
const textName = (t) => 'Text: ' + ((t || '').split('\n')[0].trim() || 'Text').slice(0, 20);

// ---- editing session: a transparent-background textarea laid exactly over the text box
let ed = null;        // { layer|null, params, anchor:{x,y} (top-left corner in doc), sx, sy, rot, ta, cv }
let pending = null;   // pointer gesture in progress: { kind: 'new'|'hit', start, cur, moved }
const blank = makeCanvas(1, 1);

function geometry(e, cv) {
  // the box grows from its top-left corner (like GIMP), also when it is rotated / scaled
  const c = Math.cos(e.rot), s = Math.sin(e.rot);
  const hx = (cv.width * e.sx) / 2, hy = (cv.height * e.sy) / 2;
  return { cx: e.anchor.x + hx * c - hy * s, cy: e.anchor.y + hx * s + hy * c };
}
function startEdit(layer, at, boxW = null) {
  finishEdit();
  loadFonts();
  if (layer) {
    const c = Math.cos(layer.rot), s = Math.sin(layer.rot);
    const hx = (layer.canvas.width * layer.sx) / 2, hy = (layer.canvas.height * layer.sy) / 2;
    ed = { layer, params: JSON.parse(JSON.stringify(layer.params)), anchor: { x: layer.cx - hx * c + hy * s, y: layer.cy - hx * s - hy * c }, sx: layer.sx, sy: layer.sy, rot: layer.rot };
    Object.assign(tcfg, { ...ed.params, content: undefined, boxW: undefined });
  } else {
    const params = { ...tcfg, content: '', boxW };
    const pad = textPad(params);
    ed = { layer: null, params, anchor: boxW ? { x: at.x, y: at.y } : { x: at.x - pad, y: at.y - pad - Math.ceil(params.fontSize * (params.lineHeight || 1.28)) / 2 }, sx: 1, sy: 1, rot: 0 };
  }
  const ta = h('textarea.text-edit', { spellcheck: false, value: ed.params.content || '' });
  ta.addEventListener('input', () => { ed.params.content = ta.value; layoutOverlay(); E.requestDraw(); });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); e.stopPropagation(); finishEdit(); }
  });
  ta.addEventListener('pointerdown', (e) => e.stopPropagation());
  ed.ta = ta;
  E.viewEl().append(ta);
  layoutOverlay();
  E.refreshPanel();
  E.requestDraw();
  requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
}
/** Size and place the textarea so its text sits where the rendered text will be. */
function layoutOverlay() {
  if (!ed) return;
  const p = ed.params, cv = renderText(p), ta = ed.ta;
  ed.cv = cv;
  const g = geometry(ed, cv), vr = E.viewRect(), sc = E.toScreen(g.cx, g.cy);
  const z = E.view.zoom, sw = p.hasStroke ? Math.max(0, p.strokeWidth) : 0;
  Object.assign(ta.style, {
    width: cv.width + 'px', height: cv.height + 'px', padding: `${cv._pad}px`,
    font: fontOf(p), lineHeight: cv._lh + 'px', letterSpacing: (p.letterSpacing || 0) + 'px', textAlign: p.align,
    color: p.fill, caretColor: p.fill, opacity: p.opacity,
    whiteSpace: p.boxW ? 'pre-wrap' : 'pre',
    webkitTextStroke: sw ? `${sw}px ${p.stroke}` : '0',
    textShadow: p.shadow ? `${p.fontSize * 0.06}px ${p.fontSize * 0.06}px ${p.fontSize * 0.12}px rgba(0,0,0,.55)` : 'none',
    transform: `translate(${sc.x - vr.left}px, ${sc.y - vr.top}px) rotate(${ed.rot}rad) scale(${ed.sx * z}, ${ed.sy * z}) translate(${-cv.width / 2}px, ${-cv.height / 2}px)`,
  });
}
/** End the editing session: an empty box is removed, otherwise the text becomes / updates a layer (one undo step). */
function finishEdit() {
  if (!ed) return;
  const e = ed;
  ed = null;
  e.ta.remove();
  const text = e.params.content || '';
  if (!text.trim()) {
    if (e.layer && E.doc.layers.includes(e.layer)) E.layersChange('Delete empty text', () => { E.doc.layers = E.doc.layers.filter((l) => l !== e.layer); E.doc.activeId = (E.doc.layers[E.doc.layers.length - 1] || {}).id; });
    E.refreshPanel(); E.requestDraw();
    return;
  }
  const cv = renderText(e.params), g = geometry(e, cv);
  if (!e.layer) {
    E.addObjectLayer(cv, { name: textName(text), sub: 'text', params: e.params, cx: g.cx, cy: g.cy, fit: false, scale: 1, tool: false, label: 'Add text' });
    E.layer(E.doc.activeId).opacity = e.params.opacity;
  } else if (JSON.stringify(e.params) !== JSON.stringify(e.layer.params) && E.doc.layers.includes(e.layer)) {
    const L = e.layer;
    E.layersChange('Edit text', () => {
      L.params = e.params; L.canvas = cv; L.opacity = e.params.opacity; L.name = textName(text);
      if (!L.corners) { L.cx = g.cx; L.cy = g.cy; }
    });
  }
  E.refreshPanel(); E.requestDraw();
}

const setText = (k) => (v) => {
  tcfg[k] = v; saveT();
  if (ed) { ed.params[k] = v; layoutOverlay(); E.requestDraw(); return; }
  const o = curText();
  if (o) setParam(o, k, v, renderText);
};

export const textTool = {
  id: 'text', icon: '🔤', label: 'Text', short: 'Text', key: 'T', cursor: 'text', allowMouse: true,
  help: 'Click on the canvas to open a text box and type into it; drag to make a box with a fixed width (lines wrap). Click a text layer to edit it. Click outside (or Esc / Ctrl+Enter) to finish — an empty box disappears. Drag a selected text layer to move it; handles scale and rotate, 📐 gives perspective.',
  init(e) {
    E = e;
    textTransformer = createTransformer(E, () => (ed ? null : curText()), () => E.coalesce());
    E.on('restored', () => { if (ed) { ed.ta.remove(); ed = null; } });
    E.on('doc', () => { if (ed) { ed.ta.remove(); ed = null; } });
  },
  activate() { loadFonts(); },
  deactivate() { finishEdit(); pending = null; },
  beforeGenerate() { finishEdit(); },
  onDown(p) {
    if (ed) finishEdit();                                  // a click outside the open box finishes it
    const o = curText();
    const handle = o ? textTransformer.hit(p) : null;
    if (handle && handle !== 'move') { E.coalesceStart('Transform text'); textTransformer.down(p); pending = { kind: 'handle' }; return; }
    const hit = hitSub(p, 'text');
    if (hit) {
      if (hit !== o) E.setActive(hit.id);
      E.coalesceStart('Move text'); textTransformer.down(p);
      pending = { kind: 'hit', layer: hit, start: p, moved: false };
      return;
    }
    pending = { kind: 'new', start: p, cur: p };
  },
  onMove(p) {
    if (!pending) return;
    if (pending.kind === 'new') { pending.cur = p; return; }
    if (pending.kind === 'hit' && !pending.moved && Math.hypot(p.x - pending.start.x, p.y - pending.start.y) * E.view.zoom < 4) return;
    if (pending.kind === 'hit') pending.moved = true;
    textTransformer.move(p, E.keys);
  },
  onHover(p) {
    if (ed) { E.viewEl().style.cursor = 'text'; return; }
    const o = curText(), c = o ? textTransformer.cursorAt(p) : null;
    E.viewEl().style.cursor = c && c !== 'move' ? c : 'text';
  },
  onUp() {
    const pd = pending; pending = null;
    if (!pd) return;
    if (pd.kind === 'new') {
      const w = Math.abs(pd.cur.x - pd.start.x);
      if (w * E.view.zoom > 12) startEdit(null, { x: Math.min(pd.start.x, pd.cur.x), y: Math.min(pd.start.y, pd.cur.y) }, Math.round(w));
      else startEdit(null, pd.start);
      return;
    }
    textTransformer.up();
    E.flushCoalesce();
    if (pd.kind === 'hit' && !pd.moved) startEdit(pd.layer);   // a click (not a drag) on text edits it
    else E.refreshPanel();
  },
  onCancel() { pending = null; },
  /** hide the layer being edited: the textarea shows the text instead */
  previewLayer(L) { return ed && ed.layer === L ? blank : null; },
  drawOverlay(ctx) {
    const z = E.view.zoom;
    if (pending?.kind === 'new' && Math.abs(pending.cur.x - pending.start.x) * z > 12) {
      const a = pending.start, b = pending.cur;
      ctx.save(); ctx.strokeStyle = '#00e5ff'; ctx.lineWidth = 1.5 / z; ctx.setLineDash([5 / z, 4 / z]);
      ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.max(Math.abs(b.y - a.y), 20 / z)); ctx.restore();
    }
    if (ed) {
      layoutOverlay();
      const cv = ed.cv, g = geometry(ed, cv);
      ctx.save(); ctx.translate(g.cx, g.cy); ctx.rotate(ed.rot); ctx.scale(ed.sx, ed.sy);
      ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 3 / z / Math.abs(ed.sx); ctx.strokeRect(-cv.width / 2, -cv.height / 2, cv.width, cv.height);
      ctx.strokeStyle = '#ffd479'; ctx.lineWidth = 1.2 / z / Math.abs(ed.sx); ctx.setLineDash([6 / z, 4 / z]); ctx.strokeRect(-cv.width / 2, -cv.height / 2, cv.width, cv.height);
      ctx.restore();
    } else if (curText()) textTransformer.draw(ctx);
  },
  statusText() { return ed ? 'typing — click outside or Esc to finish' : ''; },
  options(el) {
    loadFonts();
    const c = ed?.params || curText()?.params || tcfg;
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
    const o = curText();
    const c = ed?.params || o?.params || tcfg;
    el.append(
      h('p.small.muted', ed ? 'Typing in the text box on the canvas. Click outside it, or press Esc / Ctrl+Enter, to finish.'
        : o ? 'Click the text on the canvas to edit it, drag it to move. Click empty canvas for a new text box.'
          : 'Click on the canvas and start typing, or drag to make a box with a fixed width.'),
      slider('Outline width', 0, 30, 1, c.strokeWidth, setText('strokeWidth')),
      slider('Line height', 0.8, 2.5, 0.02, c.lineHeight || 1.28, setText('lineHeight')),
      slider('Letter spacing', -10, 40, 1, c.letterSpacing || 0, setText('letterSpacing')),
      switchEl('Drop shadow', !!c.shadow, setText('shadow')),
      slider('Opacity', 0.05, 1, 0.01, c.opacity, setText('opacity')));
    if (c.boxW) el.append(h('div.row', h('span.small.muted.grow', `Fixed box: ${Math.round(c.boxW)} px wide`), h('button.btn.small', { title: 'Let the box grow with the text instead of wrapping', on: { click: () => setText('boxW')(null) } }, '↔ Auto width')));
    if (o && !ed) {
      el.append(h('div.label', 'Transform'), h('div.row.wrap', ...transformButtons(E, o, () => { E.coalesce(); E.flushCoalesce(); E.refreshPanel(); }, () => E.coalesceStart('Transform text'))),
        h('div.row.wrap',
          h('button.btn.small', { on: { click: () => startEdit(o) } }, '✎ Edit text'),
          h('button.btn.small', { title: 'Turn into pixels (no longer editable as text)', on: { click: () => E.rasterize(o) } }, '▦ Rasterise')));
    }
  },
};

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
