// Move / scale / rotate handles for objects ({canvas, cx, cy, sx, sy, rot}) and corner-pin mode ({corners}).
import { h } from '../util.js';

export const transformPrefs = { keepRatio: true };

export function createTransformer(E, getObj, onChange = () => {}) {
  let drag = null;
  const hs = () => 7 / E.view.zoom;                 // handle half-size in doc px
  const toLocal = (o, p) => {
    const dx = p.x - o.cx, dy = p.y - o.cy, c = Math.cos(-o.rot), s = Math.sin(-o.rot);
    return { x: (dx * c - dy * s) / o.sx, y: (dx * s + dy * c) / o.sy };
  };
  const toDoc = (o, lx, ly) => {
    const x = lx * o.sx, y = ly * o.sy, c = Math.cos(o.rot), s = Math.sin(o.rot);
    return { x: o.cx + x * c - y * s, y: o.cy + x * s + y * c };
  };
  function handles(o) {
    if (o.corners) return o.corners.map((p, i) => ({ id: 'c' + i, ...p }));
    const w = o.canvas.width / 2, hh = o.canvas.height / 2;
    const pts = { nw: [-w, -hh], n: [0, -hh], ne: [w, -hh], e: [w, 0], se: [w, hh], s: [0, hh], sw: [-w, hh], w: [-w, 0] };
    const out = Object.entries(pts).map(([id, [x, y]]) => ({ id, ...toDoc(o, x, y) }));
    const top = toDoc(o, 0, -hh);
    const dir = { x: Math.sin(o.rot) * Math.sign(o.sy), y: -Math.cos(o.rot) * Math.sign(o.sy) };
    out.push({ id: 'rot', x: top.x + dir.x * 26 / E.view.zoom, y: top.y + dir.y * 26 / E.view.zoom });
    return out;
  }
  function hit(p) {
    const o = getObj();
    if (!o) return null;
    for (const hd of handles(o)) if (Math.abs(p.x - hd.x) <= hs() * 1.4 && Math.abs(p.y - hd.y) <= hs() * 1.4) return hd.id;
    if (o.corners) return pointInPoly(p, o.corners) ? 'move' : null;
    const l = toLocal(o, p);
    return Math.abs(l.x) <= o.canvas.width / 2 && Math.abs(l.y) <= o.canvas.height / 2 ? 'move' : null;
  }
  return {
    hit,
    cursorAt(p) {
      const id = hit(p);
      return !id ? null : id === 'move' ? 'move' : id === 'rot' ? 'grab' : id.startsWith('c') ? 'crosshair' : 'nwse-resize';
    },
    down(p) {
      const o = getObj();
      const id = hit(p);
      if (!o || !id) return false;
      drag = { id, start: p, o0: { ...o, corners: o.corners?.map((c) => ({ ...c })) }, l0: o.corners ? null : toLocal(o, p) };
      return true;
    },
    move(p, keys) {
      if (!drag) return false;
      const o = getObj(), o0 = drag.o0;
      const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      if (drag.id === 'move') {
        o.cx = o0.cx + dx; o.cy = o0.cy + dy;
        if (o.corners) o.corners = o0.corners.map((c) => ({ x: c.x + dx, y: c.y + dy }));
      } else if (drag.id.startsWith('c')) {
        const i = +drag.id.slice(1);
        o.corners[i] = { x: o0.corners[i].x + dx, y: o0.corners[i].y + dy };
      } else if (drag.id === 'rot') {
        const a0 = Math.atan2(drag.start.y - o0.cy, drag.start.x - o0.cx), a1 = Math.atan2(p.y - o0.cy, p.x - o0.cx);
        let r = o0.rot + a1 - a0;
        if (keys.shift) r = Math.round(r / (Math.PI / 12)) * (Math.PI / 12);
        o.rot = r;
      } else {
        // scale relative to the opposite handle, in local space
        const w = o0.canvas.width / 2, hh = o0.canvas.height / 2;
        const l = toLocal({ ...o0 }, p);
        const ratio = transformPrefs.keepRatio !== !!keys.shift;
        let sx = o0.sx, sy = o0.sy;
        const id = drag.id;
        const fx = id.includes('e') ? 1 : id.includes('w') ? -1 : 0;
        const fy = id.includes('s') ? 1 : id.includes('n') ? -1 : 0;
        // new half extents in local units of the original object
        let nx = fx ? (l.x * fx + w) / 2 : w, ny = fy ? (l.y * fy + hh) / 2 : hh;
        let kx = nx / w, ky = ny / hh;
        if (ratio && fx && fy) { const k = Math.max(kx, ky); kx = ky = k; }
        kx = Math.max(0.02, kx); ky = Math.max(0.02, ky);
        sx = o0.sx * kx; sy = o0.sy * ky;
        // keep the opposite edge fixed
        const anchor = toDoc(o0, -fx * w, -fy * hh);
        o.sx = sx; o.sy = sy; o.cx = o0.cx; o.cy = o0.cy;
        const now = toDoc(o, -fx * w, -fy * hh);
        o.cx += anchor.x - now.x; o.cy += anchor.y - now.y;
      }
      onChange();
      return true;
    },
    up() { const was = !!drag; drag = null; return was; },
    get dragging() { return !!drag; },
    draw(ctx) {
      const o = getObj();
      if (!o) return;
      const z = E.view.zoom;
      ctx.save();
      ctx.lineWidth = 1.5 / z;
      ctx.setLineDash([6 / z, 4 / z]);
      ctx.strokeStyle = '#00e5ff';
      ctx.beginPath();
      if (o.corners) { o.corners.forEach((c, i) => (i ? ctx.lineTo(c.x, c.y) : ctx.moveTo(c.x, c.y))); ctx.closePath(); }
      else {
        const w = o.canvas.width / 2, hh = o.canvas.height / 2;
        [[-w, -hh], [w, -hh], [w, hh], [-w, hh]].map(([x, y]) => toDoc(o, x, y)).forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.closePath();
      }
      ctx.stroke();
      ctx.setLineDash([]);
      const s = hs();
      for (const hd of handles(o)) {
        ctx.fillStyle = hd.id === 'rot' ? '#ffb8e4' : '#fff';
        ctx.strokeStyle = '#0a5f6b';
        ctx.beginPath();
        if (hd.id === 'rot' || hd.id.startsWith('c')) ctx.arc(hd.x, hd.y, s, 0, Math.PI * 2); else ctx.rect(hd.x - s, hd.y - s, s * 2, s * 2);
        ctx.fill(); ctx.stroke();
      }
      ctx.restore();
    },
  };
}

function pointInPoly(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Standard HUD row: flip, rotate, ratio lock. */
export function transformButtons(E, o, after = () => {}) {
  const btn = (label, title, fn) => h('button.btn', { title, on: { click: () => { fn(); after(); E.requestDraw(); } } }, label);
  return [
    btn('⇋', 'Flip horizontally', () => { o.sx *= -1; }),
    btn('⇵', 'Flip vertically', () => { o.sy *= -1; }),
    btn('⟲', 'Rotate −90°', () => { o.rot -= Math.PI / 2; }),
    btn('⟳', 'Rotate +90°', () => { o.rot += Math.PI / 2; }),
    btn(transformPrefs.keepRatio ? '🔒' : '🔓', 'Keep aspect ratio when scaling from a corner (Shift toggles)', () => { transformPrefs.keepRatio = !transformPrefs.keepRatio; }),
  ];
}

/** Draws src warped onto 4 corner pins (port of the Text tool's perspective warp). */
export function drawPerspectiveWarp(ctx, src, corners, divs = 16) {
  const [p0, p1, p2, p3] = corners;
  const lerp = (u, v) => ({
    x: (1 - u) * (1 - v) * p0.x + u * (1 - v) * p1.x + u * v * p2.x + (1 - u) * v * p3.x,
    y: (1 - u) * (1 - v) * p0.y + u * (1 - v) * p1.y + u * v * p2.y + (1 - u) * v * p3.y,
  });
  const tri = (x0, y0, x1, y1, x2, y2, sa, ta, sb, tb, sc, tc) => {
    ctx.save();
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.lineTo(x2, y2); ctx.closePath(); ctx.clip();
    const den = sa * (tb - tc) + sb * (tc - ta) + sc * (ta - tb);
    if (Math.abs(den) > 1e-6) {
      const a = (x0 * (tb - tc) + x1 * (tc - ta) + x2 * (ta - tb)) / den;
      const b = (y0 * (tb - tc) + y1 * (tc - ta) + y2 * (ta - tb)) / den;
      const c = (x0 * (sc - sb) + x1 * (sa - sc) + x2 * (sb - sa)) / den;
      const d = (y0 * (sc - sb) + y1 * (sa - sc) + y2 * (sb - sa)) / den;
      const e = (x0 * (sb * tc - sc * tb) + x1 * (sc * ta - sa * tc) + x2 * (sa * tb - sb * ta)) / den;
      const f = (y0 * (sb * tc - sc * tb) + y1 * (sc * ta - sa * tc) + y2 * (sa * tb - sb * ta)) / den;
      ctx.transform(a, b, c, d, e, f);
      ctx.drawImage(src, 0, 0);
    }
    ctx.restore();
  };
  for (let i = 0; i < divs; i++) for (let j = 0; j < divs; j++) {
    const u0 = i / divs, u1 = (i + 1) / divs, v0 = j / divs, v1 = (j + 1) / divs;
    const q00 = lerp(u0, v0), q10 = lerp(u1, v0), q11 = lerp(u1, v1), q01 = lerp(u0, v1);
    const sx0 = u0 * src.width, sy0 = v0 * src.height, sw = (u1 - u0) * src.width, sh = (v1 - v0) * src.height;
    tri(q00.x, q00.y, q10.x, q10.y, q11.x, q11.y, sx0, sy0, sx0 + sw, sy0, sx0 + sw, sy0 + sh);
    tri(q00.x, q00.y, q11.x, q11.y, q01.x, q01.y, sx0, sy0, sx0 + sw, sy0 + sh, sx0, sy0 + sh);
  }
}

/** Corners of an object's current box (for switching to corner-pin mode). */
export function objCorners(o) {
  const w = o.canvas.width / 2, hh = o.canvas.height / 2, c = Math.cos(o.rot), s = Math.sin(o.rot);
  return [[-w, -hh], [w, -hh], [w, hh], [-w, hh]].map(([x, y]) => ({ x: o.cx + x * o.sx * c - y * o.sy * s, y: o.cy + x * o.sx * s + y * o.sy * c }));
}
