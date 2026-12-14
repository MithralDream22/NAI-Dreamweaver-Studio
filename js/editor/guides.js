// Guides: rule of thirds, ruler (distance + angle), perspective guides with draggable vanishing points.
// Guides are visual only and never become part of the image.

import { h, popupMenu, lsGet, lsSet, debounce, clamp } from '../util.js';

let E = null;
const st = Object.assign({ thirds: false, persp: 'off', vps: null, density: 24, color: '#00e5ff' }, lsGet('ndws.guides.v1', {}));
const save = debounce(() => lsSet('ndws.guides.v1', { ...st, ruler: undefined }), 200);
let ruler = null; // {a, b}
let btnThirds, btnPersp;

function defaultVps() {
  const w = E.doc.w, hh = E.doc.h;
  return { p1: { x: w / 2, y: hh * 0.42 }, l: { x: -w * 0.6, y: hh * 0.42 }, r: { x: w * 1.6, y: hh * 0.42 }, v: { x: w / 2, y: hh * 2.6 } };
}

export const guides = {
  buttons() {
    btnThirds = h('button.icon-btn' + (st.thirds ? '.on' : ''), { title: 'Rule of thirds', on: { click: () => { st.thirds = !st.thirds; btnThirds.classList.toggle('on', st.thirds); save(); E.requestDraw(); } } }, '#️⃣');
    btnPersp = h('button.icon-btn' + (st.persp !== 'off' ? '.on' : ''), { title: 'Perspective guides', on: { click: (e) => perspMenu(e.currentTarget) } }, '📐');
    const rulerBtn = h('button.icon-btn', { title: 'Ruler: drag to measure distance and angle', on: { click: () => E.setTool('ruler') } }, '📏');
    return h('div.row', { style: { gap: '2px' } }, btnThirds, rulerBtn, btnPersp);
  },
  draw(ctx) {
    if (!E?.doc) return;
    const z = E.view.zoom, w = E.doc.w, hh = E.doc.h;
    ctx.save();
    ctx.lineWidth = 1 / z;
    if (st.thirds) {
      ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.setLineDash([6 / z, 6 / z]);
      ctx.beginPath();
      for (const f of [1 / 3, 2 / 3]) { ctx.moveTo(w * f, 0); ctx.lineTo(w * f, hh); ctx.moveTo(0, hh * f); ctx.lineTo(w, hh * f); }
      ctx.stroke(); ctx.setLineDash([]);
    }
    if (st.persp !== 'off') {
      if (!st.vps) st.vps = defaultVps();
      const pts = st.persp === '1' ? [st.vps.p1] : st.persp === '2' || st.persp === 'mirror' ? [st.vps.l, st.vps.r] : [st.vps.l, st.vps.r, st.vps.v];
      if (st.persp === 'mirror') st.vps.r = { x: w - st.vps.l.x, y: st.vps.l.y };
      ctx.beginPath(); ctx.rect(0, 0, w, hh); ctx.clip();
      ctx.strokeStyle = st.color; ctx.globalAlpha = 0.45;
      for (const vp of pts) {
        const R = Math.hypot(w, hh) * 3;
        for (let i = 0; i < st.density; i++) {
          const a = (i / st.density) * Math.PI * 2;
          ctx.beginPath(); ctx.moveTo(vp.x, vp.y); ctx.lineTo(vp.x + Math.cos(a) * R, vp.y + Math.sin(a) * R); ctx.stroke();
        }
      }
      if (st.persp !== '3') { ctx.globalAlpha = 0.8; ctx.beginPath(); ctx.moveTo(-w, pts[0].y); ctx.lineTo(w * 2, pts[0].y); ctx.stroke(); }
      ctx.restore(); ctx.save();
      if (E.tool?.id === 'persp') for (const vp of pts) { ctx.fillStyle = '#ffb8e4'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5 / z; ctx.beginPath(); ctx.arc(vp.x, vp.y, 9 / z, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    }
    if (ruler) {
      const { a, b } = ruler;
      ctx.strokeStyle = '#ffeb3b'; ctx.lineWidth = 2 / z;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      for (const p of [a, b]) { ctx.beginPath(); ctx.arc(p.x, p.y, 4 / z, 0, Math.PI * 2); ctx.fillStyle = '#ffeb3b'; ctx.fill(); }
      const len = Math.hypot(b.x - a.x, b.y - a.y), ang = (-Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      ctx.font = `${13 / z}px system-ui`; ctx.fillStyle = '#000'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 / z;
      const t = `${len.toFixed(1)} px · ${ang.toFixed(1)}°`;
      ctx.strokeText(t, (a.x + b.x) / 2 + 8 / z, (a.y + b.y) / 2 - 8 / z); ctx.fillText(t, (a.x + b.x) / 2 + 8 / z, (a.y + b.y) / 2 - 8 / z);
    }
    ctx.restore();
  },
};

function perspMenu(anchor) {
  const set = (m) => { st.persp = m; if (!st.vps) st.vps = defaultVps(); btnPersp.classList.toggle('on', m !== 'off'); save(); E.requestDraw(); };
  popupMenu(anchor, [
    { label: (st.persp === '1' ? '● ' : '') + 'One-point', fn: () => set('1') },
    { label: (st.persp === '2' ? '● ' : '') + 'Two-point', fn: () => set('2') },
    { label: (st.persp === 'mirror' ? '● ' : '') + 'Dual mirrored', fn: () => set('mirror') },
    { label: (st.persp === '3' ? '● ' : '') + 'Tri-axis (three-point)', fn: () => set('3') },
    { sep: true },
    { label: '✥ Move vanishing points', disabled: st.persp === 'off', fn: () => E.setTool('persp') },
    { label: 'More lines', fn: () => { st.density = Math.min(72, st.density + 8); save(); E.requestDraw(); } },
    { label: 'Fewer lines', fn: () => { st.density = Math.max(8, st.density - 8); save(); E.requestDraw(); } },
    { label: 'Reset points', fn: () => { st.vps = defaultVps(); save(); E.requestDraw(); } },
    { sep: true },
    { label: 'Off', fn: () => set('off') },
  ]);
}

export const rulerTool = {
  id: 'ruler', icon: '📏', label: 'Ruler', cursor: 'crosshair', hidden: true, allowMouse: true,
  help: 'Drag to measure distance and angle. Esc returns to the brush.',
  init(e) {
    E = e;
    // the perspective point editor is registered alongside
    E.tools.persp = perspTool;
  },
  onDown(p) { ruler = { a: p, b: p }; },
  onMove(p) { if (ruler && E.keys.shift) { const a = ruler.a, ang = Math.round(Math.atan2(p.y - a.y, p.x - a.x) / (Math.PI / 12)) * (Math.PI / 12), l = Math.hypot(p.x - a.x, p.y - a.y); ruler.b = { x: a.x + Math.cos(ang) * l, y: a.y + Math.sin(ang) * l }; } else if (ruler) ruler.b = p; },
  onUp() {},
  deactivate() { ruler = null; },
  panel(el) { el.append(h('p.small.muted', 'Drag across the canvas. Shift snaps to 15°. The measurement disappears when you switch tools.')); },
};

let dragVp = null;
const perspTool = {
  id: 'persp', icon: '📐', label: 'Perspective points', cursor: 'default', hidden: true, allowMouse: true,
  help: 'Drag the pink points. Esc returns to the brush.',
  onDown(p) {
    if (!st.vps) return;
    const keys = st.persp === '1' ? ['p1'] : st.persp === '3' ? ['l', 'r', 'v'] : st.persp === 'mirror' ? ['l'] : ['l', 'r'];
    dragVp = keys.find((k) => Math.hypot(st.vps[k].x - p.x, st.vps[k].y - p.y) < 14 / E.view.zoom) || null;
  },
  onMove(p) { if (dragVp) { st.vps[dragVp] = { x: p.x, y: p.y }; save(); } },
  onUp() { dragVp = null; },
  panel(el) { el.append(h('p.small.muted', 'Drag the pink vanishing points (zoom out to reach points outside the image). Choose a guide type with the 📐 button in the top bar.')); },
};
