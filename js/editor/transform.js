// Transform handles and perspective warping for object layers.
// Box mode: move / scale (corners keep ratio, Shift toggles) / rotate (Shift snaps 15°).
// Perspective mode (o.corners set): drag the 4 corner pins or the 4 edge handles; inside drag moves all.
import { h, clamp } from '../util.js';

export const transformPrefs = { keepRatio: true };

// ------------------------------------------------------------------ homography (true perspective)

/** 3x3 matrix mapping the unit square (0,0)-(1,1) onto quad p0..p3 (clockwise from top-left). */
function squareToQuad(p) {
  const [a, b, c, d] = p;
  const dx1 = b.x - c.x, dx2 = d.x - c.x, dx3 = a.x - b.x + c.x - d.x;
  const dy1 = b.y - c.y, dy2 = d.y - c.y, dy3 = a.y - b.y + c.y - d.y;
  let g = 0, hh = 0;
  const den = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(den) > 1e-9) { g = (dx3 * dy2 - dx2 * dy3) / den; hh = (dx1 * dy3 - dx3 * dy1) / den; }
  return [
    b.x - a.x + g * b.x, d.x - a.x + hh * d.x, a.x,
    b.y - a.y + g * b.y, d.y - a.y + hh * d.y, a.y,
    g, hh, 1,
  ];
}
function mapPt(m, u, v) {
  const w = m[6] * u + m[7] * v + m[8];
  return { x: (m[0] * u + m[1] * v + m[2]) / w, y: (m[3] * u + m[4] * v + m[5]) / w };
}

/** Draw src onto the quad corners [tl, tr, br, bl] with real perspective (subdivided affine triangles). */
export function drawPerspectiveWarp(ctx, src, corners) {
  const m = squareToQuad(corners);
  const edge = Math.max(...corners.map((p, i) => Math.hypot(p.x - corners[(i + 1) % 4].x, p.y - corners[(i + 1) % 4].y)));
  const n = clamp(Math.ceil(edge / 36), 8, 40);
  const W = src.width, H = src.height;
  const pts = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) pts.push(mapPt(m, i / n, j / n));
  const P = (i, j) => pts[j * (n + 1) + i];
  const tri = (d0, d1, d2, s0, s1, s2) => {
    // grow the clip triangle a little around its centroid to hide hairline seams
    const cx = (d0.x + d1.x + d2.x) / 3, cy = (d0.y + d1.y + d2.y) / 3;
    const grow = (p) => { const dx = p.x - cx, dy = p.y - cy, l = Math.hypot(dx, dy) || 1; return { x: p.x + (dx / l) * 0.6, y: p.y + (dy / l) * 0.6 }; };
    const g0 = grow(d0), g1 = grow(d1), g2 = grow(d2);
    ctx.save();
    ctx.beginPath(); ctx.moveTo(g0.x, g0.y); ctx.lineTo(g1.x, g1.y); ctx.lineTo(g2.x, g2.y); ctx.closePath(); ctx.clip();
    const den = s0.x * (s1.y - s2.y) + s1.x * (s2.y - s0.y) + s2.x * (s0.y - s1.y);
    if (Math.abs(den) > 1e-9) {
      const a = (d0.x * (s1.y - s2.y) + d1.x * (s2.y - s0.y) + d2.x * (s0.y - s1.y)) / den;
      const b = (d0.y * (s1.y - s2.y) + d1.y * (s2.y - s0.y) + d2.y * (s0.y - s1.y)) / den;
      const c = (d0.x * (s2.x - s1.x) + d1.x * (s0.x - s2.x) + d2.x * (s1.x - s0.x)) / den;
      const d = (d0.y * (s2.x - s1.x) + d1.y * (s0.x - s2.x) + d2.y * (s1.x - s0.x)) / den;
      const e = (d0.x * (s1.x * s2.y - s2.x * s1.y) + d1.x * (s2.x * s0.y - s0.x * s2.y) + d2.x * (s0.x * s1.y - s1.x * s0.y)) / den;
      const f = (d0.y * (s1.x * s2.y - s2.x * s1.y) + d1.y * (s2.x * s0.y - s0.x * s2.y) + d2.y * (s0.x * s1.y - s1.x * s0.y)) / den;
      ctx.transform(a, b, c, d, e, f);
      ctx.drawImage(src, 0, 0);
    }
    ctx.restore();
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const s00 = { x: (i / n) * W, y: (j / n) * H }, s10 = { x: ((i + 1) / n) * W, y: (j / n) * H };
    const s11 = { x: ((i + 1) / n) * W, y: ((j + 1) / n) * H }, s01 = { x: (i / n) * W, y: ((j + 1) / n) * H };
    tri(P(i, j), P(i + 1, j), P(i + 1, j + 1), s00, s10, s11);
    tri(P(i, j), P(i + 1, j + 1), P(i, j + 1), s00, s11, s01);
  }
}

/** Corners of an object's current box (tl, tr, br, bl). */
export function objCorners(o) {
  const w = o.canvas.width / 2, hh = o.canvas.height / 2, c = Math.cos(o.rot), s = Math.sin(o.rot);
  return [[-w, -hh], [w, -hh], [w, hh], [-w, hh]].map(([x, y]) => ({ x: o.cx + x * o.sx * c - y * o.sy * s, y: o.cy + x * o.sx * s + y * o.sy * c }));
}

function pointInPoly(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// ------------------------------------------------------------------ handles

export function createTransformer(E, getObj, onChange = () => {}) {
  let drag = null;
  const hs = () => 7 / E.view.zoom;
  const toLocal = (o, p) => {
    const dx = p.x - o.cx, dy = p.y - o.cy, c = Math.cos(-o.rot), s = Math.sin(-o.rot);
    return { x: (dx * c - dy * s) / o.sx, y: (dx * s + dy * c) / o.sy };
  };
  const toDoc = (o, lx, ly) => {
    const x = lx * o.sx, y = ly * o.sy, c = Math.cos(o.rot), s = Math.sin(o.rot);
    return { x: o.cx + x * c - y * s, y: o.cy + x * s + y * c };
  };
  function handles(o) {
    if (o.corners) {
      const cs = o.corners;
      const out = cs.map((p, i) => ({ id: 'c' + i, ...p }));
      for (let i = 0; i < 4; i++) { const a = cs[i], b = cs[(i + 1) % 4]; out.push({ id: 'e' + i, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }); }
      return out;
    }
    const w = o.canvas.width / 2, hh = o.canvas.height / 2;
    const pts = { nw: [-w, -hh], n: [0, -hh], ne: [w, -hh], e: [w, 0], se: [w, hh], s: [0, hh], sw: [-w, hh], w: [-w, 0] };
    const out = Object.entries(pts).map(([id, [x, y]]) => ({ id, ...toDoc(o, x, y) }));
    const top = toDoc(o, 0, -hh);
    const dir = { x: Math.sin(o.rot) * Math.sign(o.sy), y: -Math.cos(o.rot) * Math.sign(o.sy) };
    out.push({ id: 'rot', x: top.x + (dir.x * 26) / E.view.zoom, y: top.y + (dir.y * 26) / E.view.zoom });
    return out;
  }
  function hit(p) {
    const o = getObj();
    if (!o) return null;
    for (const hd of handles(o)) if (Math.abs(p.x - hd.x) <= hs() * 1.5 && Math.abs(p.y - hd.y) <= hs() * 1.5) return hd.id;
    if (o.corners) return pointInPoly(p, o.corners) ? 'move' : null;
    const l = toLocal(o, p);
    return Math.abs(l.x) <= o.canvas.width / 2 && Math.abs(l.y) <= o.canvas.height / 2 ? 'move' : null;
  }
  return {
    hit,
    cursorAt(p) {
      const id = hit(p);
      if (!id) return null;
      if (id === 'move') return 'move';
      if (id === 'rot') return 'grab';
      if (id.startsWith('c') || id.startsWith('e')) return 'crosshair';
      return ['n', 's'].includes(id) ? 'ns-resize' : ['e', 'w'].includes(id) ? 'ew-resize' : 'nwse-resize';
    },
    down(p) {
      const o = getObj();
      const id = hit(p);
      if (!o || !id) return false;
      drag = { id, start: p, o0: { ...o, corners: o.corners?.map((c) => ({ ...c })) } };
      return true;
    },
    move(p, keys) {
      if (!drag) return false;
      const o = getObj(), o0 = drag.o0;
      if (!o) { drag = null; return false; }
      let dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      if (drag.id === 'move') {
        // light snapping of the object's edges to the image edges
        if (E.snapDelta) [dx, dy] = E.snapDelta(drag.b0 ||= E.objBounds(o0), dx, dy);
        o.cx = o0.cx + dx; o.cy = o0.cy + dy;
        if (o.corners) o.corners = o0.corners.map((c) => ({ x: c.x + dx, y: c.y + dy }));
      } else if (drag.id.startsWith('c')) {
        const i = +drag.id.slice(1);
        o.corners = o0.corners.map((c) => ({ ...c }));
        o.corners[i] = { x: o0.corners[i].x + dx, y: o0.corners[i].y + dy };
        if (keys.shift) {
          // keep the opposite corner's diagonal: move along the original diagonal only
          const opp = o0.corners[(i + 2) % 4], c0 = o0.corners[i];
          const vx = c0.x - opp.x, vy = c0.y - opp.y, l2 = vx * vx + vy * vy || 1;
          const t = ((o.corners[i].x - opp.x) * vx + (o.corners[i].y - opp.y) * vy) / l2;
          o.corners[i] = { x: opp.x + vx * t, y: opp.y + vy * t };
        }
      } else if (drag.id.startsWith('e')) {
        const i = +drag.id.slice(1), j = (i + 1) % 4;
        o.corners = o0.corners.map((c) => ({ ...c }));
        o.corners[i] = { x: o0.corners[i].x + dx, y: o0.corners[i].y + dy };
        o.corners[j] = { x: o0.corners[j].x + dx, y: o0.corners[j].y + dy };
      } else if (drag.id === 'rot') {
        const a0 = Math.atan2(drag.start.y - o0.cy, drag.start.x - o0.cx), a1 = Math.atan2(p.y - o0.cy, p.x - o0.cx);
        let r = o0.rot + a1 - a0;
        if (keys.shift) r = Math.round(r / (Math.PI / 12)) * (Math.PI / 12);
        o.rot = r;
      } else {
        const w = o0.canvas.width / 2, hh = o0.canvas.height / 2;
        const l = toLocal(o0, p);
        const ratio = transformPrefs.keepRatio !== !!keys.shift;
        const id = drag.id;
        const fx = id.includes('e') ? 1 : id.includes('w') ? -1 : 0;
        const fy = id.includes('s') ? 1 : id.includes('n') ? -1 : 0;
        let kx = fx ? (l.x * fx + w) / 2 / w : 1, ky = fy ? (l.y * fy + hh) / 2 / hh : 1;
        if (ratio && fx && fy) { const k = Math.max(kx, ky); kx = ky = k; }
        kx = Math.max(0.02, kx); ky = Math.max(0.02, ky);
        const anchor = toDoc(o0, -fx * w, -fy * hh);
        o.sx = o0.sx * kx; o.sy = o0.sy * ky; o.cx = o0.cx; o.cy = o0.cy;
        const now = toDoc(o, -fx * w, -fy * hh);
        o.cx += anchor.x - now.x; o.cy += anchor.y - now.y;
      }
      if (o.corners) { o.cx = o.corners.reduce((a, c) => a + c.x, 0) / 4; o.cy = o.corners.reduce((a, c) => a + c.y, 0) / 4; }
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
      ctx.strokeStyle = o.corners ? '#ffb8e4' : '#00e5ff';
      const box = o.corners || (() => { const w = o.canvas.width / 2, hh = o.canvas.height / 2; return [[-w, -hh], [w, -hh], [w, hh], [-w, hh]].map(([x, y]) => toDoc(o, x, y)); })();
      ctx.beginPath(); box.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.stroke();
      if (o.corners) {
        // perspective grid preview
        ctx.globalAlpha = 0.35; ctx.setLineDash([]);
        const m = squareToQuad(o.corners);
        ctx.beginPath();
        for (let k = 1; k < 4; k++) {
          let a = mapPt(m, k / 4, 0), b = mapPt(m, k / 4, 1); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
          a = mapPt(m, 0, k / 4); b = mapPt(m, 1, k / 4); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
        }
        ctx.stroke(); ctx.globalAlpha = 1;
      }
      ctx.setLineDash([]);
      const s = hs();
      for (const hd of handles(o)) {
        ctx.fillStyle = hd.id === 'rot' ? '#ffb8e4' : hd.id.startsWith('c') ? '#ffb8e4' : '#fff';
        ctx.strokeStyle = '#0a2a3b';
        ctx.beginPath();
        if (hd.id === 'rot' || hd.id.startsWith('c')) ctx.arc(hd.x, hd.y, s, 0, Math.PI * 2);
        else ctx.rect(hd.x - s * 0.8, hd.y - s * 0.8, s * 1.6, s * 1.6);
        ctx.fill(); ctx.stroke();
      }
      ctx.restore();
    },
  };
}

/** Flip / rotate / ratio-lock / perspective buttons for an object. */
export function transformButtons(E, o, after = () => {}, before = () => {}) {
  const btn = (label, title, fn, on = false) => h('button.btn.small' + (on ? '.on' : ''), { title, on: { click: () => { before(); fn(); after(); E.requestDraw(); } } }, label);
  if (o.corners) {
    return [
      btn('⟲ Reset', 'Back to a flat box (keeps position and size)', () => { resetPerspective(o); }),
      btn('📐 Perspective', 'Leave perspective mode', () => { resetPerspective(o); }, true),
    ];
  }
  return [
    btn('⇋', 'Flip horizontally', () => { o.sx *= -1; }),
    btn('⇵', 'Flip vertically', () => { o.sy *= -1; }),
    btn('⟲', 'Rotate −90°', () => { o.rot -= Math.PI / 2; }),
    btn('⟳', 'Rotate +90°', () => { o.rot += Math.PI / 2; }),
    btn(transformPrefs.keepRatio ? '🔗' : '⛓️‍💥', 'Keep aspect ratio when scaling from a corner (Shift toggles)', () => { transformPrefs.keepRatio = !transformPrefs.keepRatio; }),
    btn('📐 Perspective', 'Perspective: drag the four corner pins or the edges (P)', () => { o.corners = objCorners(o); }),
  ];
}

export function resetPerspective(o) {
  if (!o.corners) return;
  const c = o.corners;
  const w = (Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y) + Math.hypot(c[2].x - c[3].x, c[2].y - c[3].y)) / 2;
  const hh = (Math.hypot(c[3].x - c[0].x, c[3].y - c[0].y) + Math.hypot(c[2].x - c[1].x, c[2].y - c[1].y)) / 2;
  o.rot = Math.atan2(c[1].y - c[0].y, c[1].x - c[0].x);
  o.sx = Math.max(0.02, w / o.canvas.width);
  o.sy = Math.max(0.02, hh / o.canvas.height);
  o.cx = (c[0].x + c[1].x + c[2].x + c[3].x) / 4; o.cy = (c[0].y + c[1].y + c[2].y + c[3].y) / 4;
  o.corners = null;
}
