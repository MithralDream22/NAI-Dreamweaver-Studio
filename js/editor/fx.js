// Motion & Impact FX — motion lines, smears, impact spikes, shockwaves, tremble marks.
// Geometry and rendering ported from the "Motion & Impact FX" userscript.

import { colorSlot } from './colorBox.js';
import { h, clamp, hexToRgb, rgbToHex, lsGet, lsSet, debounce } from '../util.js';
import { slider, switchEl, seg } from '../ui/widgets.js';

let E = null;
const C = lsGet('ndws.fx.v1', {});
const motion = Object.assign({ color: '#000000', maxWidth: 6, taper: 'dual', echoes: 2, echoSpacing: 10, smoothing: 2, opacity: 1,
  colorMode: 'ink', darkEdge: true, fade: 0, flat: 'center', echoStart: 'staggered' }, C.motion);
if (motion.peak == null) motion.peak = motion.taper === 'whip' ? 0 : 0.5;
const smear = Object.assign({ autoSample: true, manualColor: '#f5b89a', maxWidth: 28, outlineWidth: 2, taper: 'tail', openBase: true, tipFade: 0.35, opacity: 1 }, C.smear);
const spike = Object.assign({ autoFill: true, fillColor: '#f5b89a', outlineColor: '#000000', baseWidth: 20, outlineWidth: 4, bend: 0, cluster: 1, opacity: 1,
  style: 'grow', fromImage: true, place: 'one', rowSpacing: 30, rowLength: 40, lengthVar: 0.3 }, C.spike);
const shock = Object.assign({ subStyle: 'zigzag', colorMode: 'auto', customColor: '#ffffff', halo: true, spreadDeg: 130, count: 9, innerGap: 20, irregularity: 0.65, lineWidth: 4, tipFade: 0.35, opacity: 1 }, C.shock);
const tremble = Object.assign({ style: 'jagged', color: '#000000', maxWidth: 3, echoes: 2, echoSpacing: 8, shakeAmp: 4, wavelength: 18, tickCount: 3, opacity: 1 }, C.tremble);
let mode = C.mode || 'SPIKES';
let target = C.target || 'new';
const save = debounce(() => lsSet('ndws.fx.v1', { motion, smear, spike, shock, tremble, mode, target }), 200);

const MODES = [
  ['MOTION', '〰️', 'Motion', 'Drag along the path of movement. Lines are smoothed and tapered automatically.'],
  ['SMEAR', '💨', 'Smear', 'Start on a limb or object and drag along its motion. The colour is sampled where you start; a darker outline is added.'],
  ['SPIKES', '✴️', 'Spikes', 'Grow from shape: press inside a shape and drag out past its outline to the tip; fill, outline colour and outline width are read from the image. Row: press inside near the edge and drag along the outline.'],
  ['SHOCKWAVE', '⚡', 'Shock', 'Press at the impact point and drag in the blast direction. Distance sets the reach.'],
  ['TREMBLE', '📳', 'Tremble', 'Drag alongside a shaking limb or outline to add vibration marks.'],
];

let items = [], preview = null, drag = null, seeds = [], hover = null, hoverRef = null, lastDir = { x: -1, y: 0 };

// ------------------------------------------------------------------ colour helpers
const hexA = (hex, a) => { const { r, g, b } = hexToRgb(hex); return `rgba(${r},${g},${b},${a})`; };
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let hh = 0, s = 0; const l = (mx + mn) / 2;
  if (mx !== mn) { const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); hh = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; hh /= 6; }
  return { h: hh, s, l };
}
function hslToRgb(hh, s, l) {
  if (!s) return { r: l * 255, g: l * 255, b: l * 255 };
  const f = (p, q, t) => { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  return { r: f(p, q, hh + 1 / 3) * 255, g: f(p, q, hh) * 255, b: f(p, q, hh - 1 / 3) * 255 };
}
function darker(hex) { const { r, g, b } = hexToRgb(hex); const { h: hh, s, l } = rgbToHsl(r, g, b); const o = hslToRgb(hh, Math.min(1, s * 1.15), clamp(l * 0.34, 0.05, 0.28)); return rgbToHex(o.r, o.g, o.b); }
function imgData(x, y, w, hh) { return E.composite().getContext('2d', { willReadFrequently: true }).getImageData(x, y, w, hh).data; }
function samplePatch(pt, radius = 6, skipDark = 58) {
  const sx = Math.max(0, Math.floor(pt.x - radius)), sy = Math.max(0, Math.floor(pt.y - radius));
  const sw = Math.min(E.doc.w - sx, radius * 2 + 1), sh = Math.min(E.doc.h - sy, radius * 2 + 1);
  if (sw <= 0 || sh <= 0) return null;
  const d = imgData(sx, sy, sw, sh), valid = [], all = [];
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 40) continue;
    const c = { r: d[i], g: d[i + 1], b: d[i + 2] };
    all.push(c);
    if (0.299 * c.r + 0.587 * c.g + 0.114 * c.b >= skipDark) valid.push(c);
  }
  const pool = valid.length ? valid : all;
  if (!pool.length) return null;
  const s = pool.reduce((a, c) => ({ r: a.r + c.r, g: a.g + c.g, b: a.b + c.b }), { r: 0, g: 0, b: 0 });
  return rgbToHex(s.r / pool.length, s.g / pool.length, s.b / pool.length);
}
function sampleInterior(base, dir) {
  const R = 32, sx = Math.max(0, Math.floor(base.x - R)), sy = Math.max(0, Math.floor(base.y - R));
  const sw = Math.min(E.doc.w - sx, R * 2), sh = Math.min(E.doc.h - sy, R * 2);
  if (sw <= 0 || sh <= 0) return spike.fillColor;
  const d = imgData(sx, sy, sw, sh), perp = { x: -dir.y, y: dir.x }, out = [];
  let fb = null;
  for (let k = 4; k <= 26 && out.length < 5; k += 2) for (const lat of [0, -3, 3]) {
    const px = Math.round(base.x - dir.x * k + perp.x * lat) - sx, py = Math.round(base.y - dir.y * k + perp.y * lat) - sy;
    if (px < 0 || py < 0 || px >= sw || py >= sh) continue;
    const i = (py * sw + px) * 4;
    if (d[i + 3] < 40) continue;
    const c = { r: d[i], g: d[i + 1], b: d[i + 2] };
    fb = fb || c;
    if (0.299 * c.r + 0.587 * c.g + 0.114 * c.b >= 65) { out.push(c); if (out.length >= 5) break; }
  }
  const ch = out.length ? out : fb ? [fb] : [];
  if (!ch.length) return spike.fillColor;
  const s = ch.reduce((a, c) => ({ r: a.r + c.r, g: a.g + c.g, b: a.b + c.b }), { r: 0, g: 0, b: 0 });
  return rgbToHex(s.r / ch.length, s.g / ch.length, s.b / ch.length);
}
function autoContrast(pt) { const a = samplePatch(pt, 20, 0); if (!a) return '#ffffff'; const { r, g, b } = hexToRgb(a); return 0.299 * r + 0.587 * g + 0.114 * b > 142 ? '#000000' : '#ffffff'; }

// ------------------------------------------------------------------ geometry
function chaikin(pts, it) {
  if (pts.length < 3 || it <= 0) return pts.slice();
  let cur = pts.slice();
  for (let k = 0; k < it; k++) {
    const n = [cur[0]];
    for (let i = 0; i < cur.length - 1; i++) {
      const a = cur[i], b = cur[i + 1];
      if (i > 0) n.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
      if (i < cur.length - 2) n.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
    }
    n.push(cur[cur.length - 1]); cur = n;
  }
  return cur;
}
function resample(pts, step = 4) {
  if (pts.length < 2) return pts.slice();
  const out = [pts[0]]; let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    let a = pts[i - 1]; const b = pts[i];
    let len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-4) continue;
    while (acc + len >= step) { const t = (step - acc) / len; const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }; out.push(p); a = p; len = Math.hypot(b.x - a.x, b.y - a.y); acc = 0; }
    acc += len;
  }
  const last = pts[pts.length - 1], prev = out[out.length - 1];
  if (Math.hypot(last.x - prev.x, last.y - prev.y) > 0.5) out.push(last);
  return out;
}
function offsetLine(pts, off, trim = 0) {
  if (pts.length < 2) return pts.slice();
  const n = pts.length, s = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
    s.push({ x: pts[i].x + (-dy / l) * off, y: pts[i].y + (dx / l) * off });
  }
  if (trim > 0 && s.length > 6) { const c = Math.floor((s.length * trim) / 2); return s.slice(c, s.length - c); }
  return s;
}
function edges(pts, wFn) {
  const n = pts.length, L = [], R = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
    const nx = -dy / l, ny = dx / l, hw = Math.max(0, wFn(i / (n - 1))) / 2;
    L.push({ x: pts[i].x + nx * hw, y: pts[i].y + ny * hw }); R.push({ x: pts[i].x - nx * hw, y: pts[i].y - ny * hw });
  }
  return { L, R };
}
function ribbon(ctx, pts, wFn, fill) {
  if (!pts || pts.length < 2) return;
  const { L, R } = edges(pts, wFn);
  ctx.beginPath(); ctx.moveTo(L[0].x, L[0].y);
  for (let i = 1; i < L.length; i++) ctx.lineTo(L[i].x, L[i].y);
  for (let i = R.length - 1; i >= 0; i--) ctx.lineTo(R[i].x, R[i].y);
  ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
}
function fadeGrad(ctx, p0, p1, hex, fade) {
  if (!fade || Math.hypot(p1.x - p0.x, p1.y - p0.y) < 1.5) return hex;
  const g = ctx.createLinearGradient(p0.x, p0.y, p1.x, p1.y);
  g.addColorStop(0, hexA(hex, 1)); g.addColorStop(0.55, hexA(hex, 1 - fade * 0.25)); g.addColorStop(1, hexA(hex, Math.max(0, 1 - fade)));
  return g;
}
function quad(p0, c, p1, n = 14) {
  const o = [];
  for (let i = 0; i <= n; i++) { const t = i / n, m = 1 - t; o.push({ x: m * m * p0.x + 2 * m * t * c.x + t * t * p1.x, y: m * m * p0.y + 2 * m * t * c.y + t * t * p1.y }); }
  return o;
}

// ------------------------------------------------------------------ item builders
function buildMotion(raw, startColor) {
  const sm = resample(chaikin(raw, motion.smoothing), 3.5), strokes = [];
  for (let i = 0; i < motion.echoes; i++) {
    let pts;
    if (motion.echoStart === 'together') {
      // every echo starts on the same cross line at the same width; lengths differ, so shorter ones taper out sooner
      const { side, rank } = echoPlace(i);
      const full = i === 0 ? sm : offsetLine(sm, side * rank * motion.echoSpacing);
      const keep = i === 0 ? 1 : Math.max(0.25, 1 - rank * 0.2 - (seeds[i] - 0.5) * 0.16);
      pts = full.slice(0, Math.max(2, Math.round(full.length * keep)));
      if (pts.length >= 2) strokes.push({ pts, maxWidth: motion.maxWidth });
    } else {
      const { side, rank } = echoPlace(i);
      pts = i === 0 ? sm : offsetLine(sm, side * rank * motion.echoSpacing, rank * 0.12);
      if (pts.length >= 2) strokes.push({ pts, maxWidth: motion.maxWidth * Math.pow(0.84, i) });
    }
  }
  const color = motion.colorMode === 'start' ? startColor || motion.color : motion.color;
  return { kind: 'MOTION', color, edge: motion.colorMode === 'start' && motion.darkEdge ? darker(color) : null, peak: motion.peak, flat: 'center', fade: motion.fade, opacity: motion.opacity, strokes };
}
/** Where echo line i goes: the line under the cursor is i = 0; the others go to its left, its right, or alternate (seen in the drag direction). */
function echoPlace(i) {
  if (motion.flat === 'left') return { side: -1, rank: i };
  if (motion.flat === 'right') return { side: 1, rank: i };
  return { side: i % 2 ? 1 : -1, rank: Math.ceil(i / 2) };
}
/** Width profile with its thickest point at `peak` (0 = start, 1 = end). */
function peakProfile(peak) {
  if (peak <= 0.001) return (t) => Math.pow(1 - t, 0.85);
  if (peak >= 0.999) return (t) => Math.pow(t, 0.85);
  return (t) => (t < peak ? Math.pow(t / peak, 0.75) : Math.pow((1 - t) / (1 - peak), 0.85));
}
/** Ribbon whose width can sit all on one side of the path ('left' / 'right' edge kept straight). */
function ribbonSide(ctx, pts, wFn, flat, fill) {
  if (!pts || pts.length < 2) return;
  const fl = flat === 'left' ? 0 : flat === 'right' ? 1 : 0.5, n = pts.length, L = [], Rr = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
    const nx = -dy / l, ny = dx / l, w = Math.max(0, wFn(i / (n - 1)));
    L.push({ x: pts[i].x - nx * w * fl, y: pts[i].y - ny * w * fl }); Rr.push({ x: pts[i].x + nx * w * (1 - fl), y: pts[i].y + ny * w * (1 - fl) });
  }
  ctx.beginPath(); ctx.moveTo(L[0].x, L[0].y);
  for (let i = 1; i < n; i++) ctx.lineTo(L[i].x, L[i].y);
  for (let i = n - 1; i >= 0; i--) ctx.lineTo(Rr[i].x, Rr[i].y);
  ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
}
function buildSmear(raw, fill) {
  let pts = resample(chaikin(raw, 2), 3.5);
  if (pts.length < 2) return null;
  if (smear.openBase) {
    const dx = pts[1].x - pts[0].x, dy = pts[1].y - pts[0].y, l = Math.hypot(dx, dy) || 1, ins = Math.max(2.5, smear.outlineWidth * 1.2);
    pts = [{ x: pts[0].x - (dx / l) * ins, y: pts[0].y - (dy / l) * ins }, ...pts];
  }
  return { kind: 'SMEAR', pts, fillColor: fill, outlineColor: darker(fill), ...pick(smear, ['maxWidth', 'outlineWidth', 'taper', 'openBase', 'tipFade', 'opacity']) };
}
const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o[k]]));
function oneSpike(base, tip, ws, bend) {
  const dx = tip.x - base.x, dy = tip.y - base.y, len = Math.hypot(dx, dy);
  if (len < 4) return null;
  const dir = { x: dx / len, y: dy / len }, perp = { x: -dir.y, y: dir.x };
  const bw = spike.baseWidth * ws, ow = Math.max(0.5, spike.outlineWidth * (0.7 + 0.3 * ws)), ins = Math.max(3, ow * 1.1);
  const bi = { x: base.x - dir.x * ins, y: base.y - dir.y * ins };
  const bL = { x: bi.x + perp.x * bw / 2, y: bi.y + perp.y * bw / 2 }, bR = { x: bi.x - perp.x * bw / 2, y: bi.y - perp.y * bw / 2 };
  const bp = len * bend;
  return { baseL: bL, baseR: bR, ctrlL: { x: (bL.x + tip.x) / 2 + perp.x * bp, y: (bL.y + tip.y) / 2 + perp.y * bp }, ctrlR: { x: (bR.x + tip.x) / 2 + perp.x * bp, y: (bR.y + tip.y) / 2 + perp.y * bp }, tip, ow };
}
function buildSpikes(base, tip, fill) {
  const dx = tip.x - base.x, dy = tip.y - base.y, len = Math.hypot(dx, dy);
  if (len < 6) return null;
  const dir = { x: dx / len, y: dy / len }, perp = { x: -dir.y, y: dir.x }, s = [];
  const m = oneSpike(base, tip, 1, spike.bend); if (m) s.push(m);
  if (spike.cluster >= 2) { const o = spike.baseWidth * 0.95, b1 = { x: base.x + perp.x * o, y: base.y + perp.y * o }; const t = oneSpike(b1, { x: b1.x + (dir.x * 0.92 + perp.x * 0.22) * len * 0.62, y: b1.y + (dir.y * 0.92 + perp.y * 0.22) * len * 0.62 }, 0.72, spike.bend * 0.8); if (t) s.push(t); }
  if (spike.cluster >= 3) { const o = -spike.baseWidth * 0.95, b2 = { x: base.x + perp.x * o, y: base.y + perp.y * o }; const t = oneSpike(b2, { x: b2.x + (dir.x * 0.92 - perp.x * 0.22) * len * 0.48, y: b2.y + (dir.y * 0.92 - perp.y * 0.22) * len * 0.48 }, 0.58, spike.bend * 0.8); if (t) s.push(t); }
  return { kind: 'SPIKES', fillColor: fill, outlineColor: spike.outlineColor, opacity: spike.opacity, spikes: s };
}
// ---- Spikes that grow out of a shape: read the fill, outline colour and outline width from the image
let pix = null;   // { d, w, h } snapshot of the visible image, taken on press
function snapPixels() { const w = E.doc.w, hh = E.doc.h; pix = { d: imgData(0, 0, w, hh), w, h: hh }; }
function px(x, y) {
  x = Math.round(x); y = Math.round(y);
  if (!pix || x < 0 || y < 0 || x >= pix.w || y >= pix.h) return null;
  const i = (y * pix.w + x) * 4; return { r: pix.d[i], g: pix.d[i + 1], b: pix.d[i + 2], a: pix.d[i + 3] };
}
const cdist = (a, b) => (!a || !b ? 999 : Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b)) + (a.a < 40) * 999);
const TOL = 46;
function avgRgb(list) { const s = list.reduce((a, c) => ({ r: a.r + c.r, g: a.g + c.g, b: a.b + c.b }), { r: 0, g: 0, b: 0 }); return { r: s.r / list.length, g: s.g / list.length, b: s.b / list.length, a: 255 }; }
function fillAt(p) {
  const c = []; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const q = px(p.x + dx, p.y + dy); if (q && q.a >= 40) c.push(q); }
  return c.length ? avgRgb(c) : null;
}
/** Walk from `from` along `dir` through the fill; returns where the fill ends, the outline's colour and width. */
function findEdge(from, dir, fill, maxLen) {
  let e1 = -1;
  for (let k = 0; k <= maxLen; k += 0.5) { if (cdist(px(from.x + dir.x * k, from.y + dir.y * k), fill) > TOL) { e1 = k; break; } }
  if (e1 < 0) return null;
  // the outline's colour is taken a little past the anti-aliased first pixel, where it is most different from the fill
  let o0 = null, best = -1;
  for (let k = e1; k <= e1 + 4; k += 0.5) { const q = px(from.x + dir.x * k, from.y + dir.y * k); const dd = cdist(q, fill); if (q && q.a >= 40 && dd < 999 && dd > best) { best = dd; o0 = q; } }
  if (!o0) return { at: e1, outline: null, width: 0 };   // shape with no outline: edge is the background
  const oc = []; let e2 = e1;
  for (let k = e1; k <= e1 + 60; k += 0.5) {
    const q = px(from.x + dir.x * k, from.y + dir.y * k);
    const dO = cdist(q, o0);
    if (k > e1 + 2 && dO > TOL * 1.3) break;
    if (dO <= TOL * 1.3) oc.push(q);
    e2 = k;
  }
  return { at: e1, outline: oc.length ? avgRgb(oc) : o0, width: Math.max(1, e2 - e1 + 0.5) };
}
const toHex = (c) => rgbToHex(c.r, c.g, c.b);
/** One spike: base corners pushed into the fill, so the shape's outline opens and the spike grows out of it. */
function growSpike(edgePt, dir, len, bw, ow, bend, fill) {
  const perp = { x: -dir.y, y: dir.x }, ins = 2 + ow * 0.3;
  const bi = { x: edgePt.x - dir.x * ins, y: edgePt.y - dir.y * ins }, tip = { x: edgePt.x + dir.x * len, y: edgePt.y + dir.y * len };
  const bL = { x: bi.x + perp.x * bw / 2, y: bi.y + perp.y * bw / 2 }, bR = { x: bi.x - perp.x * bw / 2, y: bi.y - perp.y * bw / 2 }, bp = len * bend;
  const cL = { x: (bL.x + tip.x) / 2 + perp.x * bp, y: (bL.y + tip.y) / 2 + perp.y * bp }, cR = { x: (bR.x + tip.x) / 2 + perp.x * bp, y: (bR.y + tip.y) / 2 + perp.y * bp };
  const qL = quad(bL, cL, tip, 24), qR = quad(bR, cR, tip, 24);
  // the outline starts where each side leaves the fill
  const cut = (q) => { let i = 0; while (i < q.length - 2 && cdist(px(q[i].x, q[i].y), fill) <= TOL) i++; return q.slice(i); };
  return { bL, cL, tip, cR, bR, sideL: fill ? cut(qL) : qL, sideR: fill ? cut(qR) : qR };
}
function buildGrow(d, p) {
  const fillC = spike.fromImage ? d.fillRgb : null;
  const fillHex = fillC ? toHex(fillC) : spike.fillColor;
  const look = (e) => ({ ow: spike.fromImage && e?.outline ? Math.min(30, e.width) : spike.outlineWidth, oc: spike.fromImage ? (e?.outline ? toHex(e.outline) : null) : spike.outlineColor });
  const spikes = [];
  if (spike.place === 'row') {
    if (!d.fillRgb || d.pts.length < 2) return null;
    const path = resample(chaikin(d.pts, 2), 2), step = Math.max(6, spike.rowSpacing);
    let acc = step / 2, k = 0;
    for (let i = 1; i < path.length; i++) {
      acc += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
      if (acc < step) continue; acc = 0;
      const q = path[i], n = outwardNormal(q, d.fillRgb);
      if (!n) continue;
      const from = { x: q.x - n.x * 30, y: q.y - n.y * 30 };
      if (cdist(px(from.x, from.y), d.fillRgb) > TOL) continue;
      const e = findEdge(from, n, d.fillRgb, 80); if (!e) continue;
      const ep = { x: from.x + n.x * e.at, y: from.y + n.y * e.at }, L = look(e);
      const len = spike.rowLength * (1 + spike.lengthVar * ((k++ % 2 ? 0.5 : -0.3) + (seeds[k % 64] - 0.5) * 0.8));
      spikes.push({ ...growSpike(ep, n, len + L.ow, spike.baseWidth, L.ow, spike.bend, d.fillRgb), ow: L.ow, oc: L.oc });
    }
  } else {
    const dx = p.x - d.start.x, dy = p.y - d.start.y, dist = Math.hypot(dx, dy);
    if (dist < 6) return null;
    const dir = { x: dx / dist, y: dy / dist }, perp = { x: -dir.y, y: dir.x };
    const e = d.fillRgb ? findEdge(d.start, dir, d.fillRgb, dist) : null;
    const ep = e ? { x: d.start.x + dir.x * e.at, y: d.start.y + dir.y * e.at } : d.start, len = Math.hypot(p.x - ep.x, p.y - ep.y), L = look(e);
    if (len < 4) return null;
    const one = (b, ang, lf, ws) => {
      const dd = { x: dir.x * Math.cos(ang) - dir.y * Math.sin(ang), y: dir.x * Math.sin(ang) + dir.y * Math.cos(ang) };
      spikes.push({ ...growSpike(b, dd, len * lf, spike.baseWidth * ws, L.ow, spike.bend * (ws < 1 ? 0.8 : 1), e ? d.fillRgb : null), ow: L.ow * (0.7 + 0.3 * ws), oc: L.oc });
    };
    if (spike.cluster >= 2) one({ x: ep.x + perp.x * spike.baseWidth * 0.95, y: ep.y + perp.y * spike.baseWidth * 0.95 }, 0.24, 0.62, 0.72);
    if (spike.cluster >= 3) one({ x: ep.x - perp.x * spike.baseWidth * 0.95, y: ep.y - perp.y * spike.baseWidth * 0.95 }, -0.24, 0.48, 0.58);
    one(ep, 0, 1, 1);
  }
  if (!spikes.length) return null;
  return { kind: 'GROW', fillColor: fillHex, outlineColor: spike.outlineColor, opacity: spike.opacity, spikes };
}
/** Outward direction of the shape near q: away from the centre of the fill-coloured pixels around it. */
function outwardNormal(q, fill) {
  const R = 22; let sx = 0, sy = 0, n = 0;
  for (let y = -R; y <= R; y += 2) for (let x = -R; x <= R; x += 2) { if (x * x + y * y > R * R) continue; if (cdist(px(q.x + x, q.y + y), fill) <= TOL) { sx += x; sy += y; n++; } }
  if (n < 4) return null;
  const l = Math.hypot(sx, sy); if (l < 1e-3) return null;
  return { x: -sx / l, y: -sy / l };
}
function buildShock(o, p, auto) {
  const dx = p.x - o.x, dy = p.y - o.y, dist = Math.hypot(dx, dy);
  if (dist < 10) return null;
  const ca = Math.atan2(dy, dx), spread = (shock.spreadDeg * Math.PI) / 180, n = shock.count, rIn = shock.innerGap, reach = Math.max(rIn + 18, dist), irr = shock.irregularity;
  const color = shock.colorMode === 'white' ? '#ffffff' : shock.colorMode === 'black' ? '#000000' : shock.colorMode === 'custom' ? shock.customColor : auto;
  const S = (i) => seeds[i] ?? 0.5, legs = [];
  if (shock.subStyle === 'zigzag') {
    const vs = [], ps = [], a0 = ca - spread / 2, st = spread / n;
    for (let i = 0; i <= n; i++) {
      const va = a0 + i * st + (S(i * 2) - 0.5) * st * 0.28 * irr, vr = rIn * (1 + (S(i * 2 + 1) - 0.5) * 0.25 * irr);
      vs.push({ x: o.x + Math.cos(va) * vr, y: o.y + Math.sin(va) * vr });
      if (i < n) {
        const pa = a0 + (i + 0.5) * st + (S(i * 2 + 20) - 0.5) * st * 0.35 * irr;
        const alt = i % 2 === 0 ? 0.55 + S(i + 40) * 0.45 : 0.22 + S(i + 40) * 0.42;
        const pr = rIn + (reach - rIn) * ((1 - irr) * 0.85 + irr * alt);
        ps.push({ x: o.x + Math.cos(pa) * pr, y: o.y + Math.sin(pa) * pr });
      }
    }
    for (let i = 0; i < n; i++) { legs.push({ valley: vs[i], peak: ps[i] }); legs.push({ valley: vs[i + 1], peak: ps[i] }); }
  } else {
    const a0 = ca - spread / 2, st = n > 1 ? spread / (n - 1) : 0;
    for (let i = 0; i < n; i++) {
      const ang = (n === 1 ? ca : a0 + i * st) + (S(i) - 0.5) * st * 0.3 * irr;
      const alt = i % 2 === 0 ? 0.55 + S(i + 40) * 0.45 : 0.28 + S(i + 40) * 0.45;
      const vr = rIn * (1 + (S(i + 20) - 0.5) * 0.3 * irr), pr = rIn + (reach - rIn) * ((1 - irr) * 0.88 + irr * alt);
      legs.push({ valley: { x: o.x + Math.cos(ang) * vr, y: o.y + Math.sin(ang) * vr }, peak: { x: o.x + Math.cos(ang) * pr, y: o.y + Math.sin(ang) * pr } });
    }
  }
  return { kind: 'SHOCKWAVE', color, halo: shock.halo, lineWidth: shock.lineWidth, tipFade: shock.tipFade, opacity: shock.opacity, legs };
}
function buildTremble(raw) {
  const base = resample(chaikin(raw, 2), 3);
  if (base.length < 3) return null;
  const strokes = [];
  if (tremble.style === 'jagged') {
    const wl = Math.max(6, tremble.wavelength);
    for (let e = 0; e < tremble.echoes; e++) {
      const op = e === 0 ? base : offsetLine(base, e * tremble.echoSpacing, e * 0.1);
      if (op.length < 3) continue;
      const out = []; let acc = 0;
      for (let i = 0; i < op.length; i++) {
        if (i > 0) acc += Math.hypot(op[i].x - op[i - 1].x, op[i].y - op[i - 1].y);
        const a = op[Math.max(0, i - 1)], b = op[Math.min(op.length - 1, i + 1)], dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
        const wave = Math.sin((acc / wl) * Math.PI * 2 + e * 1.4) * tremble.shakeAmp * Math.pow(0.85, e) * Math.sin((Math.PI * i) / (op.length - 1));
        out.push({ x: op[i].x + (-dy / l) * wave, y: op[i].y + (dx / l) * wave });
      }
      strokes.push({ pts: out, maxWidth: tremble.maxWidth * Math.pow(0.88, e) });
    }
  } else {
    const t = Math.max(1, tremble.tickCount);
    for (let e = 0; e < tremble.echoes; e++) {
      const op = e === 0 ? base : offsetLine(base, e * tremble.echoSpacing, e * 0.08);
      if (op.length < 4) continue;
      const seg = op.length / t;
      for (let k = 0; k < t; k++) {
        const s = Math.floor(k * seg + (t > 1 ? seg * 0.08 : 0)), en = Math.min(op.length, Math.ceil((k + 1) * seg - (t > 1 ? seg * 0.08 : 0)));
        const sl = op.slice(s, en);
        if (sl.length >= 2) strokes.push({ pts: sl, maxWidth: tremble.maxWidth * Math.pow(0.88, e) });
      }
    }
  }
  return { kind: 'TREMBLE', color: tremble.color, opacity: tremble.opacity, strokes };
}

function render(ctx, it) {
  if (!it) return;
  ctx.save();
  ctx.globalAlpha *= it.opacity ?? 1;
  if (it.kind === 'MOTION') {
    const prof = it.peak != null ? peakProfile(it.peak) : it.taper === 'whip' ? (t) => Math.pow(1 - t, 0.85) : (t) => Math.pow(Math.sin(Math.PI * t), 0.75);
    for (const s of it.strokes) {
      const a = s.pts[0], b = s.pts[s.pts.length - 1];
      if (it.edge) ribbonSide(ctx, s.pts, (t) => s.maxWidth * prof(t) + (prof(t) > 0.02 ? 3.5 : 0), it.flat, fadeGrad(ctx, a, b, it.edge, it.fade));
      ribbonSide(ctx, s.pts, (t) => s.maxWidth * prof(t), it.flat, fadeGrad(ctx, a, b, it.color, it.fade));
    }
  } else if (it.kind === 'GROW') {
    for (const sp of it.spikes) {
      ctx.beginPath(); ctx.moveTo(sp.bL.x, sp.bL.y);
      ctx.quadraticCurveTo(sp.cL.x, sp.cL.y, sp.tip.x, sp.tip.y);
      ctx.quadraticCurveTo(sp.cR.x, sp.cR.y, sp.bR.x, sp.bR.y);
      ctx.closePath(); ctx.fillStyle = it.fillColor; ctx.fill();
      if (sp.ow > 0 && sp.oc !== null) {
        ctx.beginPath(); ctx.moveTo(sp.sideL[0].x, sp.sideL[0].y);
        for (const q of sp.sideL) ctx.lineTo(q.x, q.y);
        for (let i = sp.sideR.length - 1; i >= 0; i--) ctx.lineTo(sp.sideR[i].x, sp.sideR[i].y);
        ctx.lineWidth = sp.ow; ctx.lineJoin = 'round'; ctx.lineCap = 'butt'; ctx.strokeStyle = sp.oc || it.outlineColor; ctx.stroke();
      }
    }
  } else if (it.kind === 'SMEAR') {
    const pts = it.pts, wFn = it.taper === 'dual' ? (t) => it.maxWidth * Math.pow(Math.sin(Math.PI * t), 0.65) : (t) => it.maxWidth * Math.pow(1 - t, 0.72);
    const { L, R } = edges(pts, wFn), a = pts[0], b = pts[pts.length - 1];
    ctx.beginPath(); ctx.moveTo(L[0].x, L[0].y);
    for (let i = 1; i < L.length; i++) ctx.lineTo(L[i].x, L[i].y);
    for (let i = R.length - 1; i >= 0; i--) ctx.lineTo(R[i].x, R[i].y);
    ctx.closePath(); ctx.fillStyle = fadeGrad(ctx, a, b, it.fillColor, it.tipFade); ctx.fill();
    if (it.outlineWidth > 0) {
      const of = fadeGrad(ctx, a, b, it.outlineColor, it.tipFade);
      if (it.openBase) { const ow = (t) => it.outlineWidth * (1 - t * 0.65); ribbon(ctx, L, ow, of); ribbon(ctx, R, ow, of); }
      else { ctx.strokeStyle = of; ctx.lineWidth = it.outlineWidth; ctx.lineJoin = 'round'; ctx.stroke(); }
    }
  } else if (it.kind === 'SPIKES') {
    for (const sp of it.spikes) {
      ctx.beginPath(); ctx.moveTo(sp.baseL.x, sp.baseL.y);
      ctx.quadraticCurveTo(sp.ctrlL.x, sp.ctrlL.y, sp.tip.x, sp.tip.y);
      ctx.quadraticCurveTo(sp.ctrlR.x, sp.ctrlR.y, sp.baseR.x, sp.baseR.y);
      ctx.closePath(); ctx.fillStyle = it.fillColor; ctx.fill();
      ribbon(ctx, quad(sp.baseL, sp.ctrlL, sp.tip), (t) => sp.ow * Math.pow(1 - t, 0.85), it.outlineColor);
      ribbon(ctx, quad(sp.baseR, sp.ctrlR, sp.tip), (t) => sp.ow * Math.pow(1 - t, 0.85), it.outlineColor);
    }
  } else if (it.kind === 'SHOCKWAVE') {
    const legs = (bonus, hex, k) => {
      ctx.save(); ctx.globalAlpha *= k;
      for (const l of it.legs) { const pts = resample([l.valley, l.peak], 10); if (pts.length >= 2) ribbon(ctx, pts, (t) => (it.lineWidth + bonus) * Math.pow(1 - t, 0.88), fadeGrad(ctx, l.valley, l.peak, hex, it.tipFade)); }
      ctx.restore();
    };
    if (it.halo) { const { r, g, b } = hexToRgb(it.color); legs(2.2, 0.299 * r + 0.587 * g + 0.114 * b > 128 ? '#000000' : '#ffffff', 0.42); }
    legs(0, it.color, 1);
  } else if (it.kind === 'TREMBLE') {
    for (const s of it.strokes) ribbon(ctx, s.pts, (t) => s.maxWidth * Math.pow(Math.sin(Math.PI * t), 0.7), it.color);
  }
  ctx.restore();
}

function build(d, p) {
  if (mode === 'MOTION') return d.pts.length > 1 ? buildMotion(d.pts, d.fill) : null;
  if (mode === 'SMEAR') return d.pts.length > 1 ? buildSmear(d.pts, d.fill) : null;
  if (mode === 'SPIKES') return spike.style === 'grow' ? buildGrow(d, p) : buildSpikes(d.start, p, d.fill);
  if (mode === 'SHOCKWAVE') return buildShock(d.start, p, d.fill);
  if (mode === 'TREMBLE') return d.pts.length > 2 ? buildTremble(d.pts) : null;
  return null;
}

/** Staged effects go onto a new "FX" layer above the active one (or into the active pixel layer). */
function commit() {
  if (!items.length) return;
  if (target === 'new') {
    const L = E.newRasterLayer(E.doc.w, E.doc.h, 'FX');
    const ctx = L.canvas.getContext('2d');
    for (const it of items) render(ctx, it);
    E.addLayer(L, { label: 'Motion & Impact FX' });
  } else {
    const L = E.rasterTarget();
    const commitEdit = E.beginEdit(L.id);
    const ctx = L.canvas.getContext('2d');
    for (const it of items) render(ctx, it);
    commitEdit('Motion & Impact FX');
  }
  items = [];
  hud(); E.refreshPanel();
}
function hud() {
  if (E.tool?.id !== 'fx') return;
  if (!items.length) { E.setHud(null); return; }
  E.setHud([h('span.small', { style: { padding: '0 6px', alignSelf: 'center' } }, `${items.length} effect${items.length > 1 ? 's' : ''} staged`),
    h('button.btn', { title: 'Undo last (Backspace)', on: { click: () => { items.pop(); hud(); E.requestDraw(); } } }, '↶ Undo last'),
    h('button.btn.primary', { title: 'Commit all (Enter)', on: { click: commit } }, '✓ Commit'),
    h('button.btn', { title: 'Discard all (Esc)', on: { click: () => { items = []; hud(); E.requestDraw(); } } }, '✕')]);
}

export const fxTool = {
  id: 'fx', icon: '⚡', label: 'Motion & Impact FX', short: 'FX', key: 'K', cursor: 'crosshair', allowMouse: true,
  help: 'Draw effects by dragging; they are staged as a batch. Enter commits them all (onto a new FX layer by default), Backspace undoes the last one, Esc discards.',
  init(e) { E = e; },
  activate() { hud(); },
  deactivate() { if (items.length) commit(); E.setHud(null); },
  onDown(p) {
    seeds = Array.from({ length: 64 }, () => Math.random());
    let fill = null;
    if (mode === 'SMEAR') fill = smear.autoSample ? samplePatch(p) || smear.manualColor : smear.manualColor;
    if (mode === 'SHOCKWAVE') fill = autoContrast(p);
    if (mode === 'MOTION' && motion.colorMode === 'start') fill = samplePatch(p, 3, 0) || motion.color;
    drag = { start: p, pts: [p], fill };
    if (mode === 'SPIKES' && spike.style === 'grow') { snapPixels(); drag.fillRgb = fillAt(p); }
  },
  onMove(p) {
    if (!drag) return;
    const last = drag.pts[drag.pts.length - 1];
    if (Math.hypot(p.x - last.x, p.y - last.y) > 1.5) drag.pts.push(p);
    if (mode === 'SPIKES' && spike.style !== 'grow') {
      const dx = p.x - drag.start.x, dy = p.y - drag.start.y, l = Math.hypot(dx, dy) || 1;
      drag.fill = spike.autoFill ? sampleInterior(drag.start, { x: dx / l, y: dy / l }) : spike.fillColor;
    }
    preview = build(drag, p);
  },
  onHover(p) {
    // the hover preview turns with the mouse: it points the way the pointer is moving (smoothed, so it doesn't jitter)
    if (hover && mode === 'MOTION') {
      const dx = p.x - hoverRef.x, dy = p.y - hoverRef.y, l = Math.hypot(dx, dy), min = 4 / Math.max(0.2, E.view?.zoom || 1);
      if (l > min) {
        const nx = lastDir.x * 0.6 + (dx / l) * 0.4, ny = lastDir.y * 0.6 + (dy / l) * 0.4, nl = Math.hypot(nx, ny);
        if (nl > 1e-3) lastDir = { x: nx / nl, y: ny / nl };
        hoverRef = p;
      }
    } else hoverRef = p;
    hover = p; if (mode === 'MOTION') E.requestDraw();
  },
  onLeave() { hover = null; hoverRef = null; E.requestDraw(); },
  onUp(p) {
    if (!drag) return;
    if (mode === 'MOTION' && drag.pts.length > 1) { const a = drag.pts[Math.max(0, drag.pts.length - 6)], dx = p.x - a.x, dy = p.y - a.y, l = Math.hypot(dx, dy); if (l > 3) lastDir = { x: dx / l, y: dy / l }; }
    const it = build(drag, p);
    drag = null; preview = null; pix = null;
    if (it) items.push(it);
    hud(); E.refreshOptions();
  },
  onUndo() { if (items.length) { items.pop(); hud(); E.requestDraw(); return true; } return false; },
  onKey(e) {
    if (e.key === 'Enter' && items.length) { commit(); return true; }
    if (e.key === 'Backspace' && items.length) { items.pop(); hud(); E.requestDraw(); return true; }
    if (e.key === 'Escape' && items.length) { items = []; hud(); E.requestDraw(); return true; }
    return false;
  },
  drawOverlay(ctx) {
    for (const it of items) render(ctx, it);
    if (preview) render(ctx, preview);
    else if (mode === 'MOTION' && hover && !drag) {
      // hover preview: a short ghost of the lines, heading the way the mouse is moving
      if (seeds.length < 8) seeds = Array.from({ length: 64 }, () => 0.5);
      const len = Math.max(50, motion.maxWidth * 10, motion.echoSpacing * motion.echoes * 1.5) / Math.max(0.2, E.view?.zoom || 1);
      const pts = [hover, { x: hover.x + lastDir.x * len, y: hover.y + lastDir.y * len }];
      const it = buildMotion(pts, motion.colorMode === 'start' ? samplePatch(hover, 3, 0) : null);
      if (it) { ctx.save(); ctx.globalAlpha *= 0.5; render(ctx, it); ctx.restore(); }
    }
  },
  options(el) {
    el.append(h('div.opt-group', MODES.map(([id, ic, short, hint]) => h('button.opt-btn.wide' + (mode === id ? '.on' : ''), { title: hint, on: { click: () => { mode = id; save(); E.refreshPanel(); } } }, ic + ' ' + short))),
      h('span.opt-sep'));
    el.append(h('button.btn.small.primary', { disabled: !items.length, title: 'Commit staged effects (Enter)', on: { click: commit } }, `✓ Commit${items.length ? ' ' + items.length : ''}`));
  },
  panel(el) {
    el.append(h('p.small.muted', MODES.find((m) => m[0] === mode)[3]),
      h('div.row', h('span.small.muted', 'Commit to'), seg([['new', 'New layer'], ['active', 'Active layer']], target, (v) => { target = v; save(); })));
    const u = (o, k) => (v) => { o[k] = v; save(); };
    const color = (label, o, k) => h('div.row', h('span.small.muted.grow', label), colorSlot(`fx:${mode}:${k}`, o[k], u(o, k), `${label} colour`));
    const box = h('div.col');
    const re = (o, k) => (v) => { o[k] = v; save(); E.refreshPanel(); };
    if (mode === 'MOTION') box.append(h('div.row', h('span.small.muted', 'Colour'), seg([['ink', 'Ink'], ['start', 'From start point']], motion.colorMode, re(motion, 'colorMode'))),
      motion.colorMode === 'start' ? switchEl('Darker edge', motion.darkEdge, u(motion, 'darkEdge')) : color('Ink', motion, 'color'),
      slider('Fade toward the tail', 0, 1, 0.05, motion.fade, u(motion, 'fade')),
      slider('Thickest point (start … end)', 0, 1, 0.05, motion.peak, u(motion, 'peak')),
      h('div.row', h('span.small.muted', { title: 'Which side of the line under the cursor the shorter echo lines go, seen in the direction you drag' }, 'Echo lines on'), seg([['center', 'Both sides'], ['left', 'Left'], ['right', 'Right']], motion.flat, u(motion, 'flat'))),
      h('div.row', h('span.small.muted', 'Echo lines start'), seg([['staggered', 'Staggered'], ['together', 'Together']], motion.echoStart, u(motion, 'echoStart'))),
      slider('Width', 1, 30, 0.5, motion.maxWidth, u(motion, 'maxWidth')), slider('Echo lines', 1, 6, 1, motion.echoes, u(motion, 'echoes')), slider('Spacing', 2, 40, 1, motion.echoSpacing, u(motion, 'echoSpacing')), slider('Opacity', 0.05, 1, 0.01, motion.opacity, u(motion, 'opacity')));
    if (mode === 'SMEAR') box.append(switchEl('Sample colour automatically', smear.autoSample, u(smear, 'autoSample')), color('Manual colour', smear, 'manualColor'),
      h('div.row', seg([['tail', 'Tail'], ['dual', 'Dual']], smear.taper, u(smear, 'taper'))), switchEl('Open base', smear.openBase, u(smear, 'openBase')),
      slider('Width', 4, 120, 1, smear.maxWidth, u(smear, 'maxWidth')), slider('Outline', 0, 10, 0.5, smear.outlineWidth, u(smear, 'outlineWidth')), slider('Tip fade', 0, 1, 0.05, smear.tipFade, u(smear, 'tipFade')), slider('Opacity', 0.05, 1, 0.01, smear.opacity, u(smear, 'opacity')));
    if (mode === 'SPIKES') {
      box.append(h('div.row', h('span.small.muted', 'Shape'), seg([['grow', 'Grow from shape'], ['free', 'Free']], spike.style, re(spike, 'style'))));
      if (spike.style === 'grow') {
        box.append(h('div.row', h('span.small.muted', 'Placement'), seg([['one', 'One at a time'], ['row', 'Row along outline']], spike.place, re(spike, 'place'))),
          switchEl('Fill and outline from the image', spike.fromImage, re(spike, 'fromImage')));
        if (!spike.fromImage) box.append(color('Fill', spike, 'fillColor'), color('Outline', spike, 'outlineColor'), slider('Outline', 0, 12, 0.5, spike.outlineWidth, u(spike, 'outlineWidth')));
        box.append(slider('Width at base', 4, 80, 1, spike.baseWidth, u(spike, 'baseWidth')));
        if (spike.place === 'row') box.append(slider('Spacing', 8, 120, 1, spike.rowSpacing, u(spike, 'rowSpacing')), slider('Length', 8, 200, 1, spike.rowLength, u(spike, 'rowLength')), slider('Length variation', 0, 1, 0.05, spike.lengthVar, u(spike, 'lengthVar')));
        else box.append(slider('Cluster', 1, 3, 1, spike.cluster, u(spike, 'cluster')));
        box.append(slider('Bend', -0.6, 0.6, 0.05, spike.bend, u(spike, 'bend')), slider('Opacity', 0.05, 1, 0.01, spike.opacity, u(spike, 'opacity')));
      } else box.append(switchEl('Sample fill automatically', spike.autoFill, u(spike, 'autoFill')), color('Fill', spike, 'fillColor'), color('Outline', spike, 'outlineColor'),
        slider('Base width', 4, 80, 1, spike.baseWidth, u(spike, 'baseWidth')), slider('Outline', 0, 12, 0.5, spike.outlineWidth, u(spike, 'outlineWidth')), slider('Bend', -0.6, 0.6, 0.05, spike.bend, u(spike, 'bend')), slider('Cluster', 1, 3, 1, spike.cluster, u(spike, 'cluster')), slider('Opacity', 0.05, 1, 0.01, spike.opacity, u(spike, 'opacity')));
    }
    if (mode === 'SHOCKWAVE') box.append(h('div.row', seg([['zigzag', 'Zig-zag fan'], ['detached', 'Rays']], shock.subStyle, u(shock, 'subStyle'))),
      h('div.row', seg([['auto', 'Auto'], ['white', 'White'], ['black', 'Black'], ['custom', 'Custom']], shock.colorMode, u(shock, 'colorMode'))), color('Custom', shock, 'customColor'), switchEl('Contrast halo', shock.halo, u(shock, 'halo')),
      slider('Spread °', 20, 360, 5, shock.spreadDeg, u(shock, 'spreadDeg')), slider('Count', 2, 30, 1, shock.count, u(shock, 'count')), slider('Inner gap', 0, 120, 1, shock.innerGap, u(shock, 'innerGap')),
      slider('Irregular', 0, 1, 0.05, shock.irregularity, u(shock, 'irregularity')), slider('Weight', 1, 20, 0.5, shock.lineWidth, u(shock, 'lineWidth')), slider('Tip fade', 0, 1, 0.05, shock.tipFade, u(shock, 'tipFade')), slider('Opacity', 0.05, 1, 0.01, shock.opacity, u(shock, 'opacity')));
    if (mode === 'TREMBLE') box.append(h('div.row', seg([['jagged', 'Jagged shake'], ['ticks', 'Smooth ticks']], tremble.style, u(tremble, 'style'))), color('Ink', tremble, 'color'),
      slider('Width', 1, 12, 0.5, tremble.maxWidth, u(tremble, 'maxWidth')), slider('Echoes', 1, 5, 1, tremble.echoes, u(tremble, 'echoes')), slider('Spacing', 2, 30, 1, tremble.echoSpacing, u(tremble, 'echoSpacing')),
      slider('Amplitude', 0, 20, 0.5, tremble.shakeAmp, u(tremble, 'shakeAmp')), slider('Wavelength', 6, 60, 1, tremble.wavelength, u(tremble, 'wavelength')), slider('Ticks', 1, 8, 1, tremble.tickCount, u(tremble, 'tickCount')), slider('Opacity', 0.05, 1, 0.01, tremble.opacity, u(tremble, 'opacity')));
    el.append(box);
  },
};
