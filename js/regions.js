// Partial-image generation for Img2Img / Inpaint — the 🎯 Focus area (Re-Stitcher):
// only a chosen box of the image is sent, at NovelAI's free resolution by default (small boxes are scaled
// up for more detail, big ones down), at up to 3 MP, or 1:1 at its own pixels. The result is scaled back and
// stitched into the untouched rest through the mask, so any image size works and keeps its full size.
// With "NovelAI shapes" the box keeps the shape of NovelAI's sizes (1024×1024, 832×1216, 1216×832), so
// it is sent at exactly that size.

import { MAX_PIXELS, snap64 } from './api/models.js';
import { makeCanvas, resizeCanvas, clamp } from './util.js';

export const FREE_PIXELS = 1048576;
const MAX_SIDE = 4096;
const floor64 = (v) => Math.max(64, Math.floor(v / 64) * 64);

/** True when NovelAI would otherwise get a shrunken copy of this image. */
export const needsStitch = (w, h) => snap64(w) * snap64(h) > MAX_PIXELS || snap64(w) > MAX_SIDE || snap64(h) > MAX_SIDE;
/** The size a whole image is shrunk to when it is sent without the Re-Stitcher. */
export function shrunkSize(w, h) {
  let W = snap64(w), H = snap64(h);
  if (W * H > MAX_PIXELS) { const s = Math.sqrt(MAX_PIXELS / (W * H)); W = snap64(W * s - 32); H = snap64(H * s - 32); }
  return { w: W, h: H };
}

/** Bounding box of the painted part of a mask (alpha), or null. */
export function maskBBox(mask) {
  if (!mask) return null;
  const W = mask.width, H = mask.height;
  const d = mask.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    const row = y * W * 4;
    for (let x = 0; x < W; x++) if (d[row + x * 4 + 3] > 20) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

const pad = (r, p) => ({ x: r.x - p, y: r.y - p, w: r.w + p * 2, h: r.h + p * 2 });
const contains = (a, b) => b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h;
const union = (a, b) => { const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }; };
function clampTo(r, W, H, min = 64) {
  let w = clamp(Math.round(r.w), Math.min(min, W), W), h = clamp(Math.round(r.h), Math.min(min, H), H);
  let x = Math.round(r.x + (r.w - w) / 2), y = Math.round(r.y + (r.h - h) / 2);
  x = clamp(x, 0, W - w); y = clamp(y, 0, H - h);
  return { x, y, w, h };
}

/** A sensible focus area: the mask with generous context around it (or the middle of the image). */
export function defaultFocus(bbox, W, H, lock = false) {
  let r;
  if (!bbox) { const s = Math.round(Math.min(W, H) * 0.5); r = clampTo({ x: (W - s) / 2, y: (H - s) / 2, w: s, h: s }, W, H); }
  else {
    const p = Math.max(96, Math.round(Math.max(bbox.w, bbox.h) * 0.45));
    const pr = pad(bbox, p);
    // keep the mask's proportions (within NovelAI's range), with enough context around it
    const w = Math.max(pr.w, 384), hh = Math.max(pr.h, 384);
    r = clampTo({ x: pr.x + (pr.w - w) / 2, y: pr.y + (pr.h - hh) / 2, w, h: hh }, W, H);
  }
  if (!lock) return r;
  const lr = lockRect(r, W, H);
  return { x: lr.x, y: lr.y, w: lr.w, h: lr.h };
}

/** NovelAI's standard shapes; the focus box can be locked to the nearest one. */
export const SHAPES = [{ id: 'square', w: 1024, h: 1024 }, { id: 'portrait', w: 832, h: 1216 }, { id: 'landscape', w: 1216, h: 832 }];
export const nearestShape = (w, h) => SHAPES.reduce((b, s) => (Math.abs(Math.log(s.w / s.h / (w / h))) < Math.abs(Math.log(b.w / b.h / (w / h))) ? s : b));
/** Grow a box to a shape's proportions around its centre, then fit it into the image (shrinking if needed). */
export function lockRect(r, W, H, shape = nearestShape(r.w, r.h)) {
  const ar = shape.w / shape.h;
  let w = r.w, hh = r.h;
  if (w / hh < ar) w = hh * ar; else hh = w / ar;
  const k = Math.min(1, W / w, H / hh);
  w = Math.max(16, Math.floor(w * k)); hh = Math.max(16, Math.floor(w / ar));
  const x = clamp(Math.round(r.x + r.w / 2 - w / 2), 0, W - w), y = clamp(Math.round(r.y + r.h / 2 - hh / 2), 0, H - hh);
  return { x, y, w, h: hh, shape: shape.id };
}
/** Generation size for a box. res: 'free' (≤ 1 MP), 'max' (≤ 3 MP) or 'native' (its own pixels, ≤ 3 MP). */
export function focusGenSize(r, res = 'free', shapeId = null) {
  const shape = shapeId && SHAPES.find((s) => s.id === shapeId);
  if (shape && res === 'free') return { gw: shape.w, gh: shape.h };
  const limit = res === 'free' ? FREE_PIXELS : MAX_PIXELS;
  const bw = shape ? shape.w : r.w, bh = shape ? shape.h : r.h;
  let k = Math.sqrt(limit / (bw * bh));
  if (res === 'native') k = Math.min(Math.sqrt(MAX_PIXELS / (r.w * r.h)), 1) * (r.w / bw);
  let gw = Math.min(floor64(bw * k), MAX_SIDE), gh = Math.min(floor64(bh * k), MAX_SIDE);
  if (shape && res !== 'native') gh = Math.min(floor64(gw * bh / bw), MAX_SIDE);
  while (gw * gh > limit && gw > 64 && gh > 64) { if (gw >= gh) gw -= 64; else gh -= 64; }
  return { gw, gh };
}

/** Largest window (multiples of 64, ≤ NovelAI's limit) that fits the image and can hold minW×minH. */
export function stitchWindowSize(W, H, minW = 0, minH = 0) {
  let best = null;
  for (let gw = 64; gw <= Math.min(Math.floor(W / 64) * 64, MAX_SIDE); gw += 64) {
    const gh = Math.min(Math.floor(H / 64) * 64, Math.floor(MAX_PIXELS / gw / 64) * 64, MAX_SIDE);
    if (gh < 64 || gw < minW || gh < minH) continue;
    const area = gw * gh, ar = Math.abs(Math.log(gw / gh / (W / H)));
    if (!best || area > best.area || (area === best.area && ar < best.ar)) best = { w: gw, h: gh, area, ar };
  }
  return best;
}

/**
 * Work out what to send. req = {mode: 'focus'|'stitch', rect?}; returns
 * {mode, rect (in image pixels), gw, gh (what NovelAI gets), scale, grown?, moved?, fallback?}.
 */
/** Biggest box at NovelAI's free size: the shape's own size when locked, else ≤ 1 MP. */
export function capSize(w, hh, shapeId) {
  const shape = shapeId && SHAPES.find((s) => s.id === shapeId);
  if (shape) { const k = Math.min(1, shape.w / w, shape.h / hh); return { w: Math.min(shape.w, Math.round(w * k)), h: Math.min(shape.h, Math.round(hh * k)) }; }
  if (w * hh <= FREE_PIXELS) return { w, h: hh };
  // free shape: multiples of 64 within 1 MP, so the box goes out 1:1
  const k = Math.sqrt(FREE_PIXELS / (w * hh));
  let cw = floor64(w * k), ch = floor64(hh * k);
  while ((cw + 64) * ch <= FREE_PIXELS && cw + 64 <= w) cw += 64;
  while (cw * (ch + 64) <= FREE_PIXELS && ch + 64 <= hh) ch += 64;
  return { w: cw, h: ch };
}
/** Sides of the box that meet kept image (a seam); sides on the image border need no keep-free band. */
export const seamSides = (r, W, H) => ({ l: r.x > 0, t: r.y > 0, r: r.x + r.w < W, b: r.y + r.h < H });
/** Clear the keep-free band (b pixels, at generation size) from a cropped mask, on the seam sides. */
export function clearBorder(mask, plan, W, H) {
  const b = plan.border || 0;
  if (!b || !mask) return mask;
  const s = seamSides(plan.rect, W, H), x = mask.getContext('2d'), mw = mask.width, mh = mask.height;
  if (s.l) x.clearRect(0, 0, b, mh);
  if (s.r) x.clearRect(mw - b, 0, b, mh);
  if (s.t) x.clearRect(0, 0, mw, b);
  if (s.b) x.clearRect(0, mh - b, mw, b);
  return mask;
}

export function planRegion(req, W, H, bbox, { res = 'free', lock = false, cap = false, border = 0 } = {}) {
  if (req.mode === 'focus' || req.mode === 'stitch') {
    let r = req.rect ? { ...req.rect } : defaultFocus(bbox, W, H, lock);
    let grown = false;
    if (bbox && !contains(r, bbox)) { r = union(r, pad(bbox, 8)); grown = true; }
    r = clampTo(r, W, H, 16);
    let shape = null;
    if (lock) {
      const lr = lockRect(r, W, H);
      // the shape must still hold the mask; if the image is too narrow for that, the box stays free
      if (!bbox || contains(lr, bbox)) { r = { x: lr.x, y: lr.y, w: lr.w, h: lr.h }; shape = lr.shape; }
    }
    // capped: never bigger than NovelAI's free size (as long as the mask still fits)
    let capOver = false;
    if (cap) {
      const c = capSize(r.w, r.h, shape);
      if (c.w < r.w || c.h < r.h) {
        const cr = { x: clamp(Math.round(r.x + (r.w - c.w) / 2), 0, W - c.w), y: clamp(Math.round(r.y + (r.h - c.h) / 2), 0, H - c.h), w: c.w, h: c.h };
        if (bbox && !contains(cr, bbox)) {
          // slide the smaller box over the mask; if it still can't hold it, stay bigger
          cr.x = clamp(cr.x, bbox.x + bbox.w - cr.w, bbox.x); cr.y = clamp(cr.y, bbox.y + bbox.h - cr.h, bbox.y);
          cr.x = clamp(cr.x, 0, W - cr.w); cr.y = clamp(cr.y, 0, H - cr.h);
        }
        if (!bbox || contains(cr, bbox)) r = cr; else capOver = true;
      }
    }
    const { gw, gh } = focusGenSize(r, res, shape);
    return { mode: 'focus', rect: r, gw, gh, scale: gw / r.w, grown, shape, capOver, border: Math.min(border, Math.floor(Math.min(gw, gh) / 4 / 8) * 8) };
  }
  // stitch: the biggest full-resolution window, placed over the mask
  const size = stitchWindowSize(W, H, bbox ? Math.min(bbox.w, W) : 0, bbox ? Math.min(bbox.h, H) : 0);
  if (!size) {
    // the mask is bigger than any window NovelAI accepts: crop around the mask and shrink only that part
    const r = clampTo(pad(bbox, 32), W, H);
    const k = Math.sqrt(MAX_PIXELS / (r.w * r.h));
    return { mode: 'stitch', rect: r, gw: Math.min(floor64(r.w * k), MAX_SIDE), gh: Math.min(floor64(r.h * k), MAX_SIDE), scale: k, fallback: true };
  }
  const gw = size.w, gh = size.h;
  let cx, cy, moved = false;
  if (req.rect) { cx = req.rect.x + req.rect.w / 2; cy = req.rect.y + req.rect.h / 2; }
  else if (bbox) { cx = bbox.x + bbox.w / 2; cy = bbox.y + bbox.h / 2; }
  else { cx = W / 2; cy = H / 2; }
  let x = clamp(Math.round(cx - gw / 2), 0, W - gw), y = clamp(Math.round(cy - gh / 2), 0, H - gh);
  if (bbox) {
    const nx = clamp(x, bbox.x + bbox.w - gw, bbox.x), ny = clamp(y, bbox.y + bbox.h - gh, bbox.y);
    if (nx !== x || ny !== y) { moved = !!req.rect; x = clamp(nx, 0, W - gw); y = clamp(ny, 0, H - gh); }
  }
  return { mode: 'stitch', rect: { x, y, w: gw, h: gh }, gw, gh, scale: 1, moved };
}

/** Cut the planned area out of the image (and mask) at the size NovelAI gets. */
export function cropForPlan(plan, canvas, mask) {
  const { rect: r, gw, gh } = plan;
  const cut = (src) => {
    const c = makeCanvas(r.w, r.h);
    c.getContext('2d').drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    return c.width === gw && c.height === gh ? c : resizeCanvas(c, gw, gh);
  };
  return { image: cut(canvas), mask: mask ? cut(mask) : null };
}

/**
 * Put NovelAI's result back. Returns {full, patch}: the whole stitched image, and a document-sized layer
 * holding only the changed part (transparent elsewhere).
 *  - with a mask: blended through the mask NovelAI actually used (8×8 blocks), softly feathered;
 *  - without: the whole window, with its inner edges faded into the kept image so the seam disappears.
 * quantMask = the cropped mask quantised at generation size (white on transparent) or null.
 */
export function stitchBack(plan, original, result, quantMask) {
  const W = original.width, H = original.height, r = plan.rect;
  const back = result.width === r.w && result.height === r.h ? result : resizeCanvas(result, r.w, r.h);
  const a = makeCanvas(r.w, r.h), ax = a.getContext('2d');
  if (quantMask) {
    const f = Math.max(2, Math.round(3 / Math.min(1, plan.scale || 1)));
    const m = quantMask.width === r.w && quantMask.height === r.h ? quantMask : resizeCanvas(quantMask, r.w, r.h);
    ax.drawImage(m, 0, 0);
    ax.filter = `blur(${f}px)`;
    ax.drawImage(m, 0, 0);
    ax.filter = 'none';
  } else {
    ax.fillStyle = '#fff'; ax.fillRect(0, 0, r.w, r.h);
    const F = Math.max(8, Math.round(Math.min(64, r.w / 8, r.h / 8)));
    ax.globalCompositeOperation = 'destination-out';
    const ramp = (x0, y0, x1, y1, rx, ry, rw, rh) => {
      const g = ax.createLinearGradient(x0, y0, x1, y1);
      g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      ax.fillStyle = g; ax.fillRect(rx, ry, rw, rh);
    };
    // only edges that meet kept image get faded; edges on the image border stay hard
    if (r.x > 0) ramp(0, 0, F, 0, 0, 0, F, r.h);
    if (r.x + r.w < W) ramp(r.w, 0, r.w - F, 0, r.w - F, 0, F, r.h);
    if (r.y > 0) ramp(0, 0, 0, F, 0, 0, r.w, F);
    if (r.y + r.h < H) ramp(0, r.h, 0, r.h - F, 0, r.h - F, r.w, F);
    ax.globalCompositeOperation = 'source-over';
  }
  const piece = makeCanvas(r.w, r.h), px = piece.getContext('2d');
  px.drawImage(back, 0, 0);
  px.globalCompositeOperation = 'destination-in';
  px.drawImage(a, 0, 0);
  const patch = makeCanvas(W, H);
  patch.getContext('2d').drawImage(piece, r.x, r.y);
  const full = makeCanvas(W, H), fx = full.getContext('2d');
  fx.drawImage(original, 0, 0);
  fx.drawImage(patch, 0, 0);
  return { full, patch };
}

/** Character position (0..1 of the whole image) mapped into the cropped area. */
export const mapCenter = (c, plan, W, H) => ({
  x: clamp((c.x * W - plan.rect.x) / plan.rect.w, 0, 1),
  y: clamp((c.y * H - plan.rect.y) / plan.rect.h, 0, 1),
});
