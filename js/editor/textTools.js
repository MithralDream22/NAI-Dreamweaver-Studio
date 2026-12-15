// Text and Speech Bubble tools — GIMP-style text boxes that stay editable vector layers.
//  * Click the canvas to open a text box and type straight into it; drag to make a box of a chosen width.
//  * The box has handles like GIMP's: dragging them resizes the box (the text re-wraps) instead of scaling
//    the letters. Scale / rotate / perspective live in the Move tool and the Transform buttons.
//  * A speech bubble is a text layer with a bubble around it: the bubble grows around the text as you type;
//    shape (oval, rounded, box, thought cloud, shout burst, whisper), colours and a tail whose tip you drag.
//  * Clicking outside finishes the box; a box left empty is removed.

import { colorSlot } from './colorBox.js';
import { h, makeCanvas, lsGet, lsSet, debounce, clamp } from '../util.js';
import { slider, switchEl, seg, select } from '../ui/widgets.js';
import { objBounds } from './editor.js';
import { transformButtons } from './transform.js';

let E = null;
export const FONTS = [['Caveat', 'Caveat (handwriting)'], ['Merriweather', 'Merriweather (serif)'], ['Barlow', 'Barlow (clean sans)'], ['Bangers', 'Bangers (comic)'], ['Comic Neue', 'Comic Neue'], ['system-ui', 'System sans'], ['Georgia', 'Georgia'], ['Impact', 'Impact'], ['Comic Sans MS', 'Comic Sans']];
let fontsLoaded = false;
export function loadFonts() {
  if (fontsLoaded) return;
  fontsLoaded = true;
  document.head.append(h('link', { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Bangers&family=Barlow:ital,wght@0,400;0,700;1,400;1,700&family=Caveat:wght@400;700&family=Comic+Neue:ital,wght@0,400;0,700;1,400;1,700&family=Merriweather:ital,wght@0,400;0,700;1,400;1,700&display=swap' }));
  document.fonts?.ready.then(() => { for (const L of E?.doc?.layers || []) if (L.sub === 'text' && L.params) refreshLayer(L); E?.changed(); });
}
// colour swatches edited with the colour wheel above the tool options
const colorInput = (value, onInput, title) => colorSlot('text:' + title, value, onInput, title);

// ------------------------------------------------------------------ settings

const tcfg = Object.assign({ fontFamily: 'Caveat', fontSize: 48, bold: true, italic: false, align: 'left', fill: '#ffffff', hasStroke: true, stroke: '#000000', strokeWidth: 3, opacity: 1, lineHeight: 1.28, letterSpacing: 0, shadow: false }, lsGet('ndws.text.v2', {}));
const btcfg = Object.assign({ fontFamily: 'Comic Neue', fontSize: 34, bold: true, italic: false, align: 'center', fill: '#111111', hasStroke: false, stroke: '#ffffff', strokeWidth: 2, opacity: 1, lineHeight: 1.18, letterSpacing: 0, shadow: false }, lsGet('ndws.bubbletext.v1', {}));
const bcfg = Object.assign({ shape: 'oval', fill: '#ffffff', stroke: '#111111', strokeWidth: 3, padding: 0.55, tail: true, tailWidth: 0.9, tailCurve: 0.35 }, lsGet('ndws.bubble.v1', {}));
const strip = (c) => { const { content, boxW, boxH, bubble, ...style } = c; return style; };
const saveT = debounce(() => { lsSet('ndws.text.v2', strip(tcfg)); lsSet('ndws.bubbletext.v1', strip(btcfg)); lsSet('ndws.bubble.v1', bcfg); }, 200);

export const BUBBLE_SHAPES = [['oval', '◯', 'Speech (oval)'], ['round', '▢', 'Speech (rounded)'], ['rect', '▭', 'Caption box'], ['cloud', '☁', 'Thought cloud'], ['burst', '✸', 'Shout (burst)'], ['whisper', '◌', 'Whisper (dashed)']];

// ------------------------------------------------------------------ layout & rendering

const fontOf = (c) => `${c.italic ? 'italic ' : ''}${c.bold ? 'bold ' : ''}${c.fontSize}px "${c.fontFamily}", sans-serif`;
const textPad = (c) => (c.bubble ? Math.max(4, (c.hasStroke ? c.strokeWidth : 0) + 4) : Math.max(10, (c.hasStroke ? Math.max(0, c.strokeWidth) : 0) * 1.5 + 6) + (c.shadow ? Math.ceil(c.fontSize * 0.12) : 0));
const measureCv = makeCanvas(4, 4), mx = measureCv.getContext('2d');

function wrapLines(c) {
  mx.font = fontOf(c);
  if ('letterSpacing' in mx) mx.letterSpacing = (c.letterSpacing || 0) + 'px';
  const raw = String(c.content ?? '').split(/\r?\n/);
  if (!c.boxW) return raw;
  const maxW = Math.max(8, c.boxW - textPad(c) * 2);
  const out = [];
  for (const para of raw) {
    if (!para) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      const tryLine = line + word;
      if (mx.measureText(tryLine).width <= maxW || !line.trim()) {
        if (mx.measureText(tryLine).width > maxW && !line.trim()) {
          for (const ch of word) { if (mx.measureText(line + ch).width > maxW && line) { out.push(line); line = ''; } line += ch; }
        } else line = tryLine;
      } else { out.push(line.replace(/\s+$/, '')); line = word.replace(/^\s+/, ''); }
    }
    out.push(line);
  }
  return out;
}
/** Size of the text box (GIMP's box) and its lines. */
export function textLayout(c) {
  const lines = wrapLines(c);
  const maxW = Math.max(0, ...lines.map((l) => mx.measureText(l).width));
  const pad = textPad(c), lh = Math.ceil(c.fontSize * (c.lineHeight || 1.28));
  const contentH = Math.max(1, lines.length) * lh + pad * 2;
  const w = c.boxW ? Math.max(24, Math.round(c.boxW)) : Math.max(Math.ceil(c.fontSize * 0.6) + pad * 2, Math.ceil(maxW) + pad * 2);
  const hh = Math.max(contentH, c.boxH ? Math.round(c.boxH) : 0);
  return { lines, pad, lh, w, h: hh, contentH };
}
function drawLines(x, c, L, ox, oy) {
  x.save();
  x.font = fontOf(c); if ('letterSpacing' in x) x.letterSpacing = (c.letterSpacing || 0) + 'px';
  x.textBaseline = 'middle'; x.textAlign = c.align;
  const sw = c.hasStroke ? Math.max(0, c.strokeWidth) : 0, sh = c.shadow ? Math.ceil(c.fontSize * 0.12) : 0;
  const dx = ox + (c.align === 'left' ? L.pad : c.align === 'right' ? L.w - L.pad : L.w / 2);
  const top = oy + (c.bubble ? (L.h - L.contentH) / 2 : 0);     // bubbles centre the text vertically
  L.lines.forEach((l, i) => {
    const y = top + L.pad + (i + 0.5) * L.lh;
    if (sh) { x.save(); x.shadowColor = 'rgba(0,0,0,.55)'; x.shadowBlur = sh; x.shadowOffsetX = sh / 2; x.shadowOffsetY = sh / 2; x.fillStyle = c.fill; x.fillText(l, dx, y); x.restore(); }
    if (sw > 0) { x.strokeStyle = c.stroke; x.lineWidth = sw; x.lineJoin = 'round'; x.miterLimit = 2; x.strokeText(l, dx, y); }
    x.fillStyle = c.fill; x.fillText(l, dx, y);
  });
  x.restore();
}

// --- bubble geometry (all relative to the text box centre)
function ellipseR(L, b, k = 1) { const P = b.padding * L.fs; return { rx: (L.w / 2) * 1.2 * k + P, ry: (L.h / 2) * 1.32 * k + P }; }
const seeded = (i) => { const s = Math.sin(i * 12.9898 + 4.1414) * 43758.5453; return s - Math.floor(s); };
function bodyShape(L, b) {
  const P = b.padding * L.fs;
  if (b.shape === 'round' || b.shape === 'rect') {
    const w = L.w + P * (b.shape === 'rect' ? 1 : 2), hh = L.h + P * (b.shape === 'rect' ? 1 : 2);
    const r = b.shape === 'rect' ? 2 : Math.min(hh / 2, w / 2, L.fs * 0.9);
    return { ext: { x: w / 2, y: hh / 2 }, path: (x) => { x.beginPath(); x.roundRect ? x.roundRect(-w / 2, -hh / 2, w, hh, r) : x.rect(-w / 2, -hh / 2, w, hh); }, edge: (ux, uy) => { const t = Math.min((w / 2) / Math.abs(ux || 1e-6), (hh / 2) / Math.abs(uy || 1e-6)); return { x: ux * t, y: uy * t }; } };
  }
  const { rx, ry } = ellipseR(L, b, b.shape === 'cloud' ? 1.04 : 1);
  const edge = (ux, uy) => { const t = 1 / Math.sqrt((ux / rx) ** 2 + (uy / ry) ** 2); return { x: ux * t, y: uy * t }; };
  if (b.shape === 'cloud') {
    const per = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
    const n = clamp(Math.round(per / (L.fs * 1.15)), 8, 30);
    return {
      ext: { x: rx * 1.14, y: ry * 1.14 }, edge,
      path: (x) => {
        x.beginPath();
        for (let i = 0; i <= n; i++) {
          const a = (i / n) * Math.PI * 2, p = { x: Math.cos(a) * rx, y: Math.sin(a) * ry };
          if (!i) { x.moveTo(p.x, p.y); continue; }
          const am = ((i - 0.5) / n) * Math.PI * 2, k = 1.22 + seeded(i) * 0.08;
          x.quadraticCurveTo(Math.cos(am) * rx * k, Math.sin(am) * ry * k, p.x, p.y);
        }
        x.closePath();
      },
    };
  }
  if (b.shape === 'burst') {
    const per = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
    const n = clamp(Math.round(per / (L.fs * 0.95)), 10, 34);
    return {
      ext: { x: rx * 1.42, y: ry * 1.42 }, edge,
      path: (x) => {
        x.beginPath();
        for (let i = 0; i < n * 2; i++) {
          const a = (i / (n * 2)) * Math.PI * 2, k = i % 2 ? 1.0 : 1.26 + seeded(i) * 0.16;
          const p = { x: Math.cos(a) * rx * k, y: Math.sin(a) * ry * k };
          i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y);
        }
        x.closePath();
      },
    };
  }
  return { ext: { x: rx, y: ry }, edge, path: (x) => { x.beginPath(); x.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); } };
}
/** Default tail tip: below and a little to the right of the bubble. */
export function defaultTail(c) {
  const L = { ...textLayout(c), fs: c.fontSize }, body = bodyShape(L, c.bubble);
  return { x: body.ext.x * 0.35, y: body.ext.y + c.fontSize * 1.6 };
}
function tailParts(L, b, body) {
  const T = { x: b.tx ?? body.ext.x * 0.35, y: b.ty ?? body.ext.y + L.fs * 1.6 };
  const len = Math.hypot(T.x, T.y);
  if (b.link && b.joined && len >= 1) {
    // chained bubble: a straight bridge of even width into the bubble it continues from
    const ux = T.x / len, uy = T.y / len, px = -uy, py = ux, w = Math.max(6, b.tailWidth * L.fs * 0.7);
    const b1 = { x: px * w / 2, y: py * w / 2 }, b2 = { x: -px * w / 2, y: -py * w / 2 };
    const t1 = { x: T.x + b1.x, y: T.y + b1.y }, t2 = { x: T.x + b2.x, y: T.y + b2.y };
    return {
      tip: T, link: true,
      path: (x) => { x.beginPath(); x.moveTo(b1.x, b1.y); x.lineTo(t1.x, t1.y); x.lineTo(t2.x, t2.y); x.lineTo(b2.x, b2.y); x.closePath(); },
      // only the long sides get an outline, so the bridge melts into both bubbles
      sides: (x) => { x.beginPath(); x.moveTo(b1.x, b1.y); x.lineTo(t1.x, t1.y); x.moveTo(b2.x, b2.y); x.lineTo(t2.x, t2.y); },
    };
  }
  if (!b.tail || len < 1) return null;
  const ux = T.x / len, uy = T.y / len;
  const e = body.edge(ux, uy);
  if (Math.hypot(e.x, e.y) >= len - 2) return null;        // tip inside the bubble: no tail
  if (b.shape === 'cloud') {
    const d = { x: T.x - e.x, y: T.y - e.y };
    const circles = [0.18, 0.5, 0.86].map((t, i) => ({ x: e.x + d.x * t, y: e.y + d.y * t, r: L.fs * (0.36 - i * 0.1) }));
    return { tip: T, circles };
  }
  const w = b.tailWidth * L.fs, px = -uy, py = ux;
  const b1 = { x: px * w / 2, y: py * w / 2 }, b2 = { x: -px * w / 2, y: -py * w / 2 };
  const bend = b.tailCurve * len * 0.35;
  const c1 = { x: (b1.x + T.x) / 2 + px * bend, y: (b1.y + T.y) / 2 + py * bend };
  const c2 = { x: (b2.x + T.x) / 2 + px * bend, y: (b2.y + T.y) / 2 + py * bend };
  return { tip: T, path: (x) => { x.beginPath(); x.moveTo(b1.x, b1.y); x.quadraticCurveTo(c1.x, c1.y, T.x, T.y); x.quadraticCurveTo(c2.x, c2.y, b2.x, b2.y); x.closePath(); } };
}

/** Web fonts load on first use: draw with a fallback now, then redraw every text layer once the font is in. */
const pendingFonts = new Set();
function ensureFont(c) {
  const f = fontOf(c);
  if (!document.fonts || pendingFonts.has(f)) return;
  try { if (document.fonts.check(f)) return; } catch { return; }
  pendingFonts.add(f);
  document.fonts.load(f).then(() => {
    pendingFonts.delete(f);
    if (!E?.doc) return;
    for (const L of E.doc.layers) if (isText(L)) refreshLayer(L);
    if (ed) layoutOverlay();
    E.changed();
  }).catch(() => pendingFonts.delete(f));
}

/** Render a text (or bubble) layer. The canvas carries _tb = the text box rectangle inside it. */
export function renderText(c, { noText = false } = {}) {
  if (!noText) ensureFont(c);
  const L = textLayout(c);
  if (!c.bubble) {
    const cv = makeCanvas(L.w, L.h);
    if (!noText) drawLines(cv.getContext('2d'), c, L, 0, 0);
    cv._tb = { x: 0, y: 0, w: L.w, h: L.h, pad: L.pad, lh: L.lh, contentH: L.contentH };
    return cv;
  }
  const b = c.bubble;
  L.fs = c.fontSize;
  const body = bodyShape(L, b), tail = tailParts(L, b, body);
  const m = Math.ceil(b.strokeWidth * 1.5 + 4);
  let minX = -body.ext.x, maxX = body.ext.x, minY = -body.ext.y, maxY = body.ext.y;
  if (tail) {
    const e = tail.link ? Math.max(6, b.tailWidth * L.fs * 0.7) : 0;
    minX = Math.min(minX, tail.tip.x - e); maxX = Math.max(maxX, tail.tip.x + e); minY = Math.min(minY, tail.tip.y - e); maxY = Math.max(maxY, tail.tip.y + e);
  }
  const cv = makeCanvas(Math.ceil(maxX - minX + m * 2), Math.ceil(maxY - minY + m * 2));
  let x = cv.getContext('2d');
  const O = { x: Math.round(-minX + m), y: Math.round(-minY + m) };
  x.save(); x.translate(O.x, O.y);
  const shapes = (fn, outline = false) => {
    body.path(x); fn();
    if (tail?.link && outline) { tail.sides(x); fn(); }
    else if (tail?.path) { tail.path(x); fn(); }
    if (tail?.circles) for (const q of tail.circles) { x.beginPath(); x.arc(q.x, q.y, q.r, 0, Math.PI * 2); fn(); }
  };
  if (b.strokeWidth > 0) {
    // outline drawn double width underneath, fill on top: only the outer edge of body + tail remains
    const merge = b.link && b.joined && b.join;
    const sc = merge ? makeCanvas(cv.width, cv.height) : null, sx = merge ? sc.getContext('2d') : x;
    if (merge) sx.translate(O.x, O.y);
    sx.lineWidth = b.strokeWidth * 2; sx.strokeStyle = b.stroke; sx.lineJoin = 'round'; sx.lineCap = 'round';
    if (b.shape === 'whisper') sx.setLineDash([b.strokeWidth * 3.5, b.strokeWidth * 2.5]);
    const keep = x; x = sx; shapes(() => x.stroke(), true); x = keep;
    sx.setLineDash([]);
    if (merge) {
      // conjoined: no outline where this bubble overlaps the one it continues from, so they read as one shape
      const j = b.join, LA = { w: j.w, h: j.h, fs: j.fs };
      sx.save(); sx.transform(...j.m);
      sx.globalCompositeOperation = 'destination-out';
      bodyShape(LA, { shape: j.shape, padding: j.padding }).path(sx); sx.fill();
      sx.restore();
      x.save(); x.setTransform(1, 0, 0, 1, 0, 0); x.drawImage(sc, 0, 0); x.restore();
    }
  }
  x.fillStyle = b.fill;
  shapes(() => x.fill());
  x.restore();
  const tb = { x: O.x - L.w / 2, y: O.y - L.h / 2, w: L.w, h: L.h, pad: L.pad, lh: L.lh, contentH: L.contentH };
  if (!noText) drawLines(x, c, L, tb.x, tb.y);
  cv._tb = tb;
  return cv;
}

// ------------------------------------------------------------------ geometry helpers

const rotv = (x, y, a) => ({ x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) });
const isText = (L) => L && L.kind === 'object' && L.sub === 'text' && L.params;
const isBubble = (L) => isText(L) && !!L.params.bubble;
/** Layer centre that puts the text box's top-left corner at `anchor`. */
function centerFor(anchor, cv, sx, sy, rot) {
  const tb = cv._tb, v = rotv(sx * (cv.width / 2 - tb.x), sy * (cv.height / 2 - tb.y), rot);
  return { x: anchor.x + v.x, y: anchor.y + v.y };
}
function anchorOf(L) {
  const cv = L.canvas._tb ? L.canvas : renderText(L.params);
  const tb = cv._tb, v = rotv(L.sx * (cv.width / 2 - tb.x), L.sy * (cv.height / 2 - tb.y), L.rot);
  return { x: L.cx - v.x, y: L.cy - v.y };
}
const layerName = (c) => (c.bubble ? 'Bubble: ' : 'Text: ') + ((c.content || '').split('\n')[0].trim() || (c.bubble ? 'Bubble' : 'Text')).slice(0, 20);
/** Re-render a text layer after its params changed, keeping its text box where it was. */
function applyParams(L, params, anchor = anchorOf(L)) {
  const cv = renderText(params);
  L.params = params; L.canvas = cv; L.name = layerName(params); L.opacity = params.opacity ?? 1;
  if (!L.corners) { const c = centerFor(anchor, cv, L.sx, L.sy, L.rot); L.cx = c.x; L.cy = c.y; }
}
function refreshLayer(L) { const a = anchorOf(L); applyParams(L, L.params, a); }

/** Box handles (GIMP-style) and the bubble's tail tip, in document coordinates. */
function frameOf(target) {
  // target: the editing session or a layer: {anchor, sx, sy, rot, params}
  const cv = target.cv || renderText(target.params), tb = cv._tb;
  const P = (lx, ly) => { const v = rotv(target.sx * lx, target.sy * ly, target.rot); return { x: target.anchor.x + v.x, y: target.anchor.y + v.y }; };
  const z = E.view.zoom, off = 7 / z / Math.abs(target.sx || 1);   // handles sit just outside the box
  const W = tb.w, H = tb.h;
  const handles = [
    ['nw', -off, -off], ['n', W / 2, -off], ['ne', W + off, -off], ['e', W + off, H / 2],
    ['se', W + off, H + off], ['s', W / 2, H + off], ['sw', -off, H + off], ['w', -off, H / 2],
  ].map(([id, lx, ly]) => ({ id, ...P(lx, ly) }));
  let tip = null;
  if (target.params.bubble?.tail && !(target.params.bubble.link && target.params.bubble.joined)) {
    const b = target.params.bubble, d = b.tx == null ? defaultTail(target.params) : { x: b.tx, y: b.ty };
    tip = P(W / 2 + d.x, H / 2 + d.y);
  }
  return { tb, corners: [P(0, 0), P(W, 0), P(W, H), P(0, H)], handles, tip, P };
}
const targetOfLayer = (L) => ({ layer: L, anchor: anchorOf(L), sx: L.sx, sy: L.sy, rot: L.rot, params: L.params, cv: L.canvas._tb ? L.canvas : null });

// ------------------------------------------------------------------ chained bubbles

/** Text-box centre of a target ({anchor, sx, sy, rot, params}) in document coordinates. */
function boxCenter(t, tb) { const v = rotv(t.sx * tb.w / 2, t.sy * tb.h / 2, t.rot); return { x: t.anchor.x + v.x, y: t.anchor.y + v.y }; }
/** Where a chained bubble's bridge should end: just inside the edge of the bubble it continues from. */
function linkTip(t, A) {
  const tA = targetOfLayer(A);
  const cvA = A.canvas._tb ? A.canvas : renderText(A.params), cA = boxCenter(tA, cvA._tb);
  const LB = textLayout(t.params), cB = boxCenter(t, { w: LB.w, h: LB.h });
  const d = rotv(cB.x - cA.x, cB.y - cA.y, -A.rot), lx = d.x / (A.sx || 1), ly = d.y / (A.sy || 1), len = Math.hypot(lx, ly);
  if (len < 1) return null;
  const LA = { ...textLayout(A.params), fs: A.params.fontSize }, bodyA = bodyShape(LA, A.params.bubble);
  const e = bodyA.edge(lx / len, ly / len), inset = Math.max(1.5, A.params.bubble.strokeWidth * 0.6);
  const el = Math.hypot(e.x, e.y), k = Math.max(0, el - inset) / el;
  const pe = rotv(A.sx * e.x * k, A.sy * e.y * k, A.rot), P = { x: cA.x + pe.x, y: cA.y + pe.y };
  const toB = (lx2, ly2) => { const a = rotv(A.sx * lx2, A.sy * ly2, A.rot), q2 = rotv(cA.x + a.x - cB.x, cA.y + a.y - cB.y, -t.rot); return { x: q2.x / (t.sx || 1), y: q2.y / (t.sy || 1) }; };
  const o = toB(0, 0), ex = toB(1, 0), ey = toB(0, 1), r4 = (v) => Math.round(v * 1e4) / 1e4;
  const q = rotv(P.x - cB.x, P.y - cB.y, -t.rot);
  return {
    tx: Math.round((q.x / (t.sx || 1)) * 2) / 2, ty: Math.round((q.y / (t.sy || 1)) * 2) / 2,
    // the partner's body in this bubble's coordinates, so overlapping outlines can be merged away
    join: { shape: A.params.bubble.shape, padding: A.params.bubble.padding, w: LA.w, h: LA.h, fs: LA.fs, m: [r4(ex.x - o.x), r4(ex.y - o.y), r4(ey.x - o.x), r4(ey.y - o.y), r4(o.x), r4(o.y)] },
  };
}
const linkTarget = (b) => { const A = b?.link ? E.layer(b.link) : null; return A && isBubble(A) && A.visible ? A : null; };
/** Point the bridge of a params object at its partner (used live while typing, and for layers). */
function updateLink(t) {
  const b = t.params.bubble;
  if (!b?.link) return false;
  const A = linkTarget(b);
  const tip = A ? linkTip(t, A) : null;
  const joined = !!tip;
  if (joined === !!b.joined && (!tip || (Math.abs(tip.tx - b.tx) < 0.5 && Math.abs(tip.ty - b.ty) < 0.5 && JSON.stringify(tip.join) === JSON.stringify(b.join)))) return false;
  if (tip) { b.tx = tip.tx; b.ty = tip.ty; b.join = tip.join; }
  b.joined = joined;
  return true;
}
let relinking = false;
/** Keep every chained bubble attached when either bubble moves or changes. */
function relink() {
  if (relinking || !E?.doc) return;
  relinking = true;
  try {
    for (let pass = 0; pass < 3; pass++) {
      let changedAny = false;
      for (const L of E.doc.layers) {
        if (!isBubble(L) || !L.params.bubble.link || L.corners) continue;
        const t = targetOfLayer(L);
        t.params = JSON.parse(JSON.stringify(L.params));
        if (updateLink(t)) { applyParams(L, t.params, t.anchor); changedAny = true; }
      }
      if (!changedAny) break;
    }
  } finally { relinking = false; }
}
/** Bubbles another bubble may chain to (no loops). */
function chainCandidates(self) {
  const reaches = (from, id) => { let L = from, n = 0; while (L && n++ < 50) { if (L.id === id) return true; L = linkTarget(L.params?.bubble); } return false; };
  return E.doc.layers.filter((L) => isBubble(L) && L !== self && !(self && reaches(L, self.id)));
}

// ------------------------------------------------------------------ editing session

let ed = null;        // { layer|null, tool, params, anchor, sx, sy, rot, ta, cv }
let lastBubble = null; // most recently finished bubble (what "chain" continues from)
let pending = null;   // pointer gesture
const blank = makeCanvas(1, 1);

function startEdit(tool, layer, at, box = null) {
  finishEdit();
  loadFonts();
  if (layer) {
    ed = { tool, layer, params: JSON.parse(JSON.stringify(layer.params)), anchor: anchorOf(layer), sx: layer.sx, sy: layer.sy, rot: layer.rot };
  } else {
    const style = tool.bubble ? btcfg : tcfg;
    const params = { ...strip(style), content: '', boxW: box?.w || null, boxH: box?.h || null };
    if (tool.bubble) {
      const { chain, ...shape } = bcfg;
      params.bubble = { ...shape, tx: null, ty: null, link: null, joined: false };
      const prev = chain ? (isBubble(E.active()) ? E.active() : lastBubble) : null;
      if (prev && E.doc.layers.includes(prev)) params.bubble.link = prev.id;
    }
    const L = textLayout(params);
    // a click puts the first line's middle at the pointer; a dragged box starts at its corner
    const anchor = box ? { x: at.x, y: at.y } : tool.bubble ? { x: at.x - L.w / 2, y: at.y - L.h / 2 } : { x: at.x - L.pad, y: at.y - L.pad - L.lh / 2 };
    ed = { tool, layer: null, params, anchor, sx: 1, sy: 1, rot: 0 };
  }
  const ta = h('textarea.text-edit', { spellcheck: false, value: ed.params.content || '' });
  ta.addEventListener('input', () => { ed.params.content = ta.value; layoutOverlay(); E.requestDraw(); });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); e.stopPropagation(); finishEdit(); }
  });
  ed.ta = ta;
  E.viewEl().append(ta);
  layoutOverlay();
  E.refreshPanel();
  E.requestDraw();
  requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
}
/** Lay the textarea exactly over the text box so typed text sits where the rendered text will be. */
function layoutOverlay() {
  if (!ed) return;
  if (ed.params.bubble?.link) updateLink(ed);
  const p = ed.params, cv = renderText(p, { noText: true }), tb = cv._tb, ta = ed.ta;
  ed.cv = cv;
  const vr = E.viewRect(), a = E.toScreen(ed.anchor.x, ed.anchor.y), z = E.view.zoom, sw = p.hasStroke ? Math.max(0, p.strokeWidth) : 0;
  const vpad = p.bubble ? (tb.h - tb.contentH) / 2 : 0;
  Object.assign(ta.style, {
    width: tb.w + 'px', height: tb.h + 'px', padding: `${tb.pad + vpad}px ${tb.pad}px ${tb.pad}px`,
    font: fontOf(p), lineHeight: tb.lh + 'px', letterSpacing: (p.letterSpacing || 0) + 'px', textAlign: p.align,
    color: p.fill, caretColor: p.bubble ? p.fill : p.fill, opacity: p.opacity,
    whiteSpace: p.boxW ? 'pre-wrap' : 'pre',
    webkitTextStroke: sw ? `${sw}px ${p.stroke}` : '0',
    textShadow: p.shadow ? `${p.fontSize * 0.06}px ${p.fontSize * 0.06}px ${p.fontSize * 0.12}px rgba(0,0,0,.55)` : 'none',
    background: p.bubble ? 'transparent' : 'rgba(0, 0, 0, .08)',
    transform: `translate(${a.x - vr.left}px, ${a.y - vr.top}px) rotate(${ed.rot}rad) scale(${ed.sx * z}, ${ed.sy * z})`,
  });
}
/** End the session: an empty box is removed; otherwise the text becomes / updates a layer (one undo step). */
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
  const cv = renderText(e.params);
  if (!e.layer) {
    if (e.params.bubble && e.params.bubble.tx == null) { const d = defaultTail(e.params); e.params.bubble.tx = Math.round(d.x); e.params.bubble.ty = Math.round(d.y); }
    if (e.params.bubble?.link) updateLink(e);
    const c = centerFor(e.anchor, renderText(e.params), 1, 1, 0);
    E.addObjectLayer(renderText(e.params), { name: layerName(e.params), sub: 'text', params: e.params, cx: c.x, cy: c.y, fit: false, scale: 1, tool: false, label: e.params.bubble ? 'Add speech bubble' : 'Add text' });
    E.layer(E.doc.activeId).opacity = e.params.opacity;
    if (e.params.bubble) lastBubble = E.layer(E.doc.activeId);
  } else if (E.doc.layers.includes(e.layer)) {
    if (e.layer.params?.bubble) lastBubble = e.layer;
    const L = e.layer, a0 = anchorOf(L);
    if (JSON.stringify(e.params) !== JSON.stringify(L.params) || Math.abs(a0.x - e.anchor.x) > 0.01 || Math.abs(a0.y - e.anchor.y) > 0.01) {
      E.layersChange(e.params.bubble ? 'Edit bubble' : 'Edit text', () => applyParams(L, e.params, e.anchor));
    }
  }
  void cv;
  E.refreshPanel(); E.requestDraw();
}

// ------------------------------------------------------------------ the tools

function makeTool(def) {
  const tool = def;
  const ok = (L) => (tool.bubble ? isBubble(L) : isText(L));
  const cur = () => { const L = E.activeObject(); return ok(L) ? L : null; };
  const cfg = () => (tool.bubble ? btcfg : tcfg);
  /** the box being edited, or the selected layer */
  const target = () => (ed && ed.tool === tool ? ed : cur() && !cur().corners ? targetOfLayer(cur()) : null);
  function hitLayer(p) {
    for (let i = E.doc.layers.length - 1; i >= 0; i--) {
      const L = E.doc.layers[i];
      if (!L.visible || !(tool.bubble ? isBubble(L) : isText(L))) continue;
      const b = objBounds(L);
      if (p.x >= b.x && p.y >= b.y && p.x <= b.x + b.w && p.y <= b.y + b.h) return L;
    }
    return null;
  }
  // apply a change to the editing session or the selected layer (live, one undo step per gesture)
  function change(label, fn) {
    if (ed && ed.tool === tool) { fn(ed.params, ed); layoutOverlay(); E.requestDraw(); return; }
    const L = cur();
    if (!L) return false;
    E.coalesceStart(label);
    const t = { anchor: anchorOf(L), sx: L.sx, sy: L.sy, rot: L.rot };
    const params = JSON.parse(JSON.stringify(L.params));
    fn(params, t);
    applyParams(L, params, t.anchor);
    E.coalesce();
    return true;
  }
  const setText = (k) => (v) => { cfg()[k] = v; saveT(); change(tool.bubble ? 'Edit bubble text' : 'Edit text', (p) => { p[k] = v; }); };
  const setBubble = (k) => (v) => { bcfg[k] = v; saveT(); change('Edit bubble', (p) => { if (p.bubble) p.bubble[k] = v; }); };

  Object.assign(tool, {
    cursor: 'text', allowMouse: true,
    init(e) {
      E = e;
      E.on('restored', () => { if (ed) { ed.ta.remove(); ed = null; } });
      E.on('doc', () => { if (ed) { ed.ta.remove(); ed = null; } lastBubble = null; });
      if (tool.bubble) E.on('changed', relink);
    },
    activate() { loadFonts(); },
    deactivate() { finishEdit(); pending = null; },
    beforeGenerate() { finishEdit(); },
    onDown(p) {
      const t = target(), tol = 8 / E.view.zoom;
      if (t) {
        const fr = frameOf(t);
        if (tool.bubble && fr.tip && Math.hypot(fr.tip.x - p.x, fr.tip.y - p.y) <= tol * 1.4) {
          pending = { kind: 'tail', t, start: p }; if (!ed) E.coalesceStart('Move bubble tail'); return;
        }
        const hd = fr.handles.find((q) => Math.abs(q.x - p.x) <= tol && Math.abs(q.y - p.y) <= tol);
        if (hd) { pending = { kind: 'box', id: hd.id, t, start: p, tb0: { ...fr.tb }, a0: { ...t.anchor } }; if (!ed) E.coalesceStart('Resize text box'); return; }
      }
      if (ed) finishEdit();                                        // a click outside the open box finishes it
      const hit = hitLayer(p);
      if (hit) {
        if (hit !== E.active()) E.setActive(hit.id);
        E.coalesceStart(tool.bubble ? 'Move bubble' : 'Move text');
        pending = { kind: 'hit', layer: hit, start: p, last: p, moved: false };
        return;
      }
      pending = { kind: 'new', start: p, cur: p };
    },
    onMove(p) {
      const pd = pending;
      if (!pd) return;
      if (pd.kind === 'new') { pd.cur = p; return; }
      if (pd.kind === 'hit') {
        if (!pd.moved && Math.hypot(p.x - pd.start.x, p.y - pd.start.y) * E.view.zoom < 4) return;
        pd.moved = true;
        const dx = p.x - pd.last.x, dy = p.y - pd.last.y, L = pd.layer;
        L.cx += dx; L.cy += dy;
        if (L.corners) L.corners = L.corners.map((c) => ({ x: c.x + dx, y: c.y + dy }));
        pd.last = p;
        E.coalesce();
        return;
      }
      const t = pd.t;
      const d = rotv(p.x - pd.start.x, p.y - pd.start.y, -t.rot);
      const lx = d.x / (t.sx || 1), ly = d.y / (t.sy || 1);
      if (pd.kind === 'tail') {
        const fr0 = pd.fr0 ||= frameOf(t);
        const base = { x: fr0.tb.w / 2, y: fr0.tb.h / 2 };
        const b0 = pd.b0 ||= (t.params.bubble.tx == null ? defaultTail(t.params) : { x: t.params.bubble.tx, y: t.params.bubble.ty });
        void base;
        change('Move bubble tail', (pp) => { pp.bubble.tx = Math.round(b0.x + lx); pp.bubble.ty = Math.round(b0.y + ly); });
        return;
      }
      // resize the text box like GIMP: the text re-wraps, the letters keep their size
      const id = pd.id, tb0 = pd.tb0, c = (ed && ed.tool === tool ? ed.params : t.params);
      const minW = c.fontSize + tb0.pad * 2, minH = tb0.lh + tb0.pad * 2;
      let w = tb0.w, hh = tb0.h, ax = 0, ay = 0;
      if (id.includes('e')) w = Math.max(minW, tb0.w + lx);
      if (id.includes('w')) { w = Math.max(minW, tb0.w - lx); ax = tb0.w - w; }
      if (id.includes('s')) hh = Math.max(minH, tb0.h + ly);
      if (id.includes('n')) { hh = Math.max(minH, tb0.h - ly); ay = tb0.h - hh; }
      const v = rotv(t.sx * ax, t.sy * ay, t.rot);
      change('Resize text box', (pp, tt) => {
        pp.boxW = Math.round(w); pp.boxH = Math.round(hh);
        tt.anchor = { x: pd.a0.x + v.x, y: pd.a0.y + v.y };
      });
    },
    onHover(p) {
      if (pending) return;
      const t = target(), tol = 8 / E.view.zoom;
      let c = 'text';
      if (t) {
        const fr = frameOf(t);
        if (tool.bubble && fr.tip && Math.hypot(fr.tip.x - p.x, fr.tip.y - p.y) <= tol * 1.4) c = 'grab';
        else {
          const hd = fr.handles.find((q) => Math.abs(q.x - p.x) <= tol && Math.abs(q.y - p.y) <= tol);
          if (hd) c = ['n', 's'].includes(hd.id) ? 'ns-resize' : ['e', 'w'].includes(hd.id) ? 'ew-resize' : ['nw', 'se'].includes(hd.id) ? 'nwse-resize' : 'nesw-resize';
        }
      }
      if (c === 'text' && !ed && hitLayer(p)) c = 'pointer';
      E.viewEl().style.cursor = c;
    },
    onUp() {
      const pd = pending; pending = null;
      if (!pd) return;
      if (pd.kind === 'new') {
        const w = Math.abs(pd.cur.x - pd.start.x), hh = Math.abs(pd.cur.y - pd.start.y);
        if (w * E.view.zoom > 12) startEdit(tool, null, { x: Math.min(pd.start.x, pd.cur.x), y: Math.min(pd.start.y, pd.cur.y) }, { w: Math.round(w), h: hh * E.view.zoom > 12 ? Math.round(hh) : null });
        else startEdit(tool, null, pd.start);
        return;
      }
      if (!ed) E.flushCoalesce();
      if (pd.kind === 'hit' && !pd.moved) startEdit(tool, pd.layer);   // a click (not a drag) on text edits it
      else E.refreshPanel();
    },
    onCancel() { pending = null; },
    previewLayer(L) { return ed && ed.layer === L ? blank : null; },   // the textarea shows the text meanwhile
    drawOverlay(ctx) {
      const z = E.view.zoom;
      if (pending?.kind === 'new' && Math.abs(pending.cur.x - pending.start.x) * z > 12) {
        const a = pending.start, b = pending.cur;
        ctx.save(); ctx.strokeStyle = '#00e5ff'; ctx.lineWidth = 1.5 / z; ctx.setLineDash([5 / z, 4 / z]);
        ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.max(Math.abs(b.y - a.y), 20 / z)); ctx.restore();
      }
      if (ed && ed.tool === tool) {
        layoutOverlay();
        if (ed.params.bubble) {
          // the bubble forms around the text while you type
          const cv = ed.cv, c = centerFor(ed.anchor, cv, ed.sx, ed.sy, ed.rot);
          ctx.save(); ctx.globalAlpha = ed.params.opacity ?? 1; ctx.translate(c.x, c.y); ctx.rotate(ed.rot); ctx.scale(ed.sx, ed.sy);
          ctx.drawImage(cv, -cv.width / 2, -cv.height / 2); ctx.restore();
        }
      }
      const t = target();
      if (!t) return;
      const fr = frameOf(t);
      ctx.save();
      ctx.beginPath(); fr.corners.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.closePath();
      ctx.lineWidth = 3 / z; ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.stroke();
      ctx.lineWidth = 1.2 / z; ctx.strokeStyle = ed ? '#ffd479' : '#00e5ff'; ctx.setLineDash([6 / z, 4 / z]); ctx.stroke(); ctx.setLineDash([]);
      const s = 4.5 / z;
      for (const q of fr.handles) { ctx.fillStyle = '#fff'; ctx.strokeStyle = '#0a2a3b'; ctx.lineWidth = 1 / z; ctx.fillRect(q.x - s, q.y - s, s * 2, s * 2); ctx.strokeRect(q.x - s, q.y - s, s * 2, s * 2); }
      if (tool.bubble && fr.tip) {
        ctx.beginPath(); ctx.arc(fr.tip.x, fr.tip.y, 7 / z, 0, Math.PI * 2);
        ctx.fillStyle = '#ff8fb1'; ctx.fill(); ctx.lineWidth = 2 / z; ctx.strokeStyle = '#fff'; ctx.stroke();
      }
      ctx.restore();
    },
    statusText() { return ed ? 'typing — click outside or Esc to finish' : ''; },
    options(el) {
      loadFonts();
      const c = (ed && ed.tool === tool ? ed.params : cur()?.params) || cfg();
      if (tool.bubble) {
        const b = c.bubble || bcfg;
        el.append(h('div.opt-group', BUBBLE_SHAPES.map(([id, ic, t]) => h('button.opt-btn' + (b.shape === id ? '.on' : ''), { title: t, on: { click: () => { setBubble('shape')(id); E.refreshOptions(); } } }, ic))),
          h('button.opt-btn.wide' + (bcfg.chain ? '.on' : ''), { title: 'Chain: the next bubble you place joins the selected (or last) bubble with a bridge instead of a tail', on: { click: () => { bcfg.chain = !bcfg.chain; saveT(); E.refreshOptions(); E.refreshPanel(); } } }, '🔗 Chain'),
          h('label.opt-color', 'Bubble', colorInput(b.fill, setBubble('fill'), 'Bubble colour')),
          h('label.opt-color', 'Line', colorInput(b.stroke, setBubble('stroke'), 'Outline colour')),
          h('span.opt-sep'));
      }
      el.append(
        select(FONTS, c.fontFamily, setText('fontFamily'), '.field.font-sel'),
        slider('Size', 8, 300, 1, c.fontSize, setText('fontSize')),
        h('div.opt-group',
          h('button.opt-btn' + (c.bold ? '.on' : ''), { title: 'Bold', on: { click: () => { setText('bold')(!c.bold); E.refreshOptions(); } } }, h('b', 'B')),
          h('button.opt-btn' + (c.italic ? '.on' : ''), { title: 'Italic', on: { click: () => { setText('italic')(!c.italic); E.refreshOptions(); } } }, h('i', 'I'))),
        h('div.opt-group', [['left', '⯇', 'Align left'], ['center', '≡', 'Centre'], ['right', '⯈', 'Align right']].map(([id, ic, t]) => h('button.opt-btn' + (c.align === id ? '.on' : ''), { title: t, on: { click: () => { setText('align')(id); E.refreshOptions(); } } }, ic))),
        h('label.opt-color', 'Text', colorInput(c.fill, setText('fill'), 'Text colour')),
        tool.bubble ? null : h('span.opt-sep'),
        switchEl('Outline', c.hasStroke, (v) => { setText('hasStroke')(v); }),
        h('label.opt-color', colorInput(c.stroke, setText('stroke'), 'Text outline colour')));
    },
    panel(el) {
      const L = cur(), editing = ed && ed.tool === tool;
      const c = (editing ? ed.params : L?.params) || cfg();
      el.append(h('p.small.muted', editing ? 'Typing on the canvas. Drag the box handles to resize it — the text re-wraps. Click outside, or Esc / Ctrl+Enter, to finish.'
        : L ? `Click the ${tool.bubble ? 'bubble' : 'text'} to edit it, drag it to move. The box handles resize the text box${tool.bubble ? ', the pink dot moves the tail' : ''}.`
          : tool.bubble ? 'Click where the bubble should go and start typing — the bubble grows around the text. Drag to start with a box of a set width.'
            : 'Click on the canvas and start typing, or drag to make a box with a fixed width.'));
      if (tool.bubble) {
        const b = c.bubble || bcfg;
        const self = editing ? ed.layer : L;
        if (editing || L) {
          const opts = [['', '🗨 Speaker (free tail)'], ...chainCandidates(self).map((o) => [o.id, '🔗 ' + o.name])];
          el.append(h('div.row', h('span.small.muted', 'Tail goes to'),
            select(opts, b.link && linkTarget(b) ? b.link : '', (v) => {
              change(v ? 'Chain bubble' : 'Unchain bubble', (p, t) => {
                p.bubble.link = v || null; p.bubble.joined = false;
                if (v) updateLink({ ...t, params: p });
                else { const d = defaultTail(p); p.bubble.tx = Math.round(d.x); p.bubble.ty = Math.round(d.y); p.bubble.tail = true; }
              });
              E.refreshPanel();
            }, '.field.grow')));
        } else if (bcfg.chain) el.append(h('p.small.muted', '🔗 Chain is on: the next bubble joins the selected or last bubble.'));
        el.append(h('div.label', 'Bubble'),
          slider('Outline', 0, 16, 0.5, b.strokeWidth, setBubble('strokeWidth')),
          slider('Padding', 0, 2, 0.05, b.padding, setBubble('padding')),
          b.link && b.joined ? slider('Bridge width', 0.2, 3, 0.05, b.tailWidth, setBubble('tailWidth')) : switchEl('Tail', b.tail, (v) => { setBubble('tail')(v); E.refreshPanel(); }),
          b.tail && !(b.link && b.joined) ? slider('Tail width', 0.2, 3, 0.05, b.tailWidth, setBubble('tailWidth')) : null,
          b.tail && !(b.link && b.joined) && b.shape !== 'cloud' ? slider('Tail curve', -1, 1, 0.05, b.tailCurve, setBubble('tailCurve')) : null,
          b.tail && !(b.link && b.joined) && (L || editing) ? h('button.btn.small', { title: 'Put the tail back below the bubble', on: { click: () => change('Reset tail', (p) => { const d = defaultTail(p); p.bubble.tx = Math.round(d.x); p.bubble.ty = Math.round(d.y); }) } }, '↺ Reset tail') : null,
          h('div.label', 'Text'));
      }
      el.append(
        slider('Outline width', 0, 30, 1, c.strokeWidth, setText('strokeWidth')),
        slider('Line height', 0.8, 2.5, 0.02, c.lineHeight || 1.28, setText('lineHeight')),
        slider('Letter spacing', -10, 40, 1, c.letterSpacing || 0, setText('letterSpacing')),
        switchEl('Drop shadow', !!c.shadow, setText('shadow')),
        slider('Opacity', 0.05, 1, 0.01, c.opacity, setText('opacity')));
      if ((editing || L) && (c.boxW || c.boxH)) {
        el.append(h('div.row', h('span.small.muted.grow', `Fixed box ${Math.round(c.boxW || 0) || 'auto'} × ${Math.round(c.boxH || 0) || 'auto'}`),
          h('button.btn.small', { title: 'Let the box grow with the text again', on: { click: () => { change('Auto-size text box', (p) => { p.boxW = null; p.boxH = null; }); E.refreshPanel(); } } }, '↔ Auto size')));
      }
      if (L && !editing) {
        el.append(h('div.label', 'Transform'), h('div.row.wrap', ...transformButtons(E, L, () => { E.coalesce(); E.flushCoalesce(); E.refreshPanel(); }, () => E.coalesceStart('Transform'))),
          h('div.row.wrap',
            h('button.btn.small', { on: { click: () => startEdit(tool, L) } }, '✎ Edit text'),
            h('button.btn.small', { title: 'Turn into pixels (no longer editable)', on: { click: () => E.rasterize(L) } }, '▦ Rasterise')));
      }
    },
  });
  return tool;
}

export const textTool = makeTool({
  id: 'text', icon: '🔤', label: 'Text', short: 'Text', key: 'T', bubble: false,
  help: 'Click on the canvas to open a text box and type into it; drag to make a box of a set size. Click a text layer to edit it, drag it to move it. The handles around the box resize it like in GIMP: the text re-wraps, the letters keep their size. Click outside (or Esc / Ctrl+Enter) to finish — an empty box disappears.',
});
export const bubbleTool = makeTool({
  id: 'bubble', icon: '💬', label: 'Speech bubble', short: 'Bubble', key: 'O', bubble: true,
  help: 'Click where the bubble goes and type: the bubble grows around the text. Drag the pink dot to point the tail, the box handles to resize the text box (the bubble follows). Shapes: speech oval, rounded, caption box, thought cloud, shout burst, whisper. Bubbles stay editable vector layers.',
});
