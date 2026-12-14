// Colour box: a foldable panel at the top right of the canvas with a triangular HSV colour wheel
// (hue ring + saturation/value triangle), hex input, foreground/background, recent colours and palettes.

import { h, clear, clamp, hexToRgb, rgbToHex, rgbToHsv, hsvToRgb } from '../util.js';
import { select } from '../ui/widgets.js';
import { brushState, setFg, saveBrush, swapColors, resetColors, pickerPreset } from './brush.js';

export const PALETTES = {
  custom: ['My palette', null],
  skin: ['Skin tones', ['#ffe8d9', '#fddcc8', '#f8cfb2', '#f1c27d', '#e8b48f', '#e0ac69', '#d08b5b', '#c68642', '#a0673f', '#8d5524', '#6b4226', '#4a2c1a', '#f3b6a0', '#e89f8a', '#c97c6b', '#9a5b4d']],
  hair: ['Hair', ['#fbf0c4', '#f3e2a9', '#e6c27a', '#d4a24c', '#b8860b', '#a0522d', '#8b5a2b', '#5a3825', '#3b2417', '#1c120c', '#0e0e10', '#4b4f58', '#a9a9a9', '#e8e8e8', '#c0392b', '#ff7eb6', '#b88cff', '#6c5ce7', '#3fa7d6', '#2ecc71']],
  eyes: ['Eyes', ['#1e90ff', '#4fc3f7', '#00897b', '#2e7d32', '#8bc34a', '#c0ca33', '#ffb300', '#ff6f00', '#8d6e63', '#5d4037', '#d50000', '#ad1457', '#7b1fa2', '#9e9e9e']],
  pastel: ['Pastel', ['#ffd1dc', '#ffc4d6', '#ffe4b5', '#fffacd', '#f6eac2', '#d0f0c0', '#cde7be', '#b5ead7', '#d4f1f4', '#c7ceea', '#e0bbe4', '#fec8d8', '#ffdfd3', '#f1e3ff']],
  vivid: ['Vivid', ['#ff1744', '#ff5252', '#ff9100', '#ffc400', '#ffea00', '#76ff03', '#00e676', '#1de9b6', '#00e5ff', '#2979ff', '#3d5afe', '#651fff', '#d500f9', '#f50057']],
  greys: ['Greys', ['#000000', '#141414', '#262626', '#3a3a3a', '#4d4d4d', '#666666', '#808080', '#999999', '#b3b3b3', '#cccccc', '#e0e0e0', '#f0f0f0', '#ffffff']],
};

/** Triangular HSV wheel. getHsv/setHsv work in {h: 0..360, s: 0..1, v: 0..1}. */
function triangleWheel(size, { getHsv, onInput, onCommit }) {
  const dpr = Math.min(2, devicePixelRatio || 1);
  const S = Math.round(size * dpr);
  const cv = h('canvas.tri-wheel', { width: S, height: S, style: { width: size + 'px', height: size + 'px' } });
  const ctx = cv.getContext('2d');
  const c = S / 2, R = c - 1.5 * dpr, r = R * 0.8, tr = r - 4 * dpr;
  let baseHue = null, base = null, mode = null;

  const ang = (hue) => (-hue * Math.PI) / 180;                 // hue grows counter-clockwise, red to the right
  const verts = (hue) => {
    const a = ang(hue);
    const at = (t) => ({ x: c + Math.cos(t) * tr, y: c + Math.sin(t) * tr });
    return { H: at(a), W: at(a + (2 * Math.PI) / 3), B: at(a + (4 * Math.PI) / 3) };
  };
  function bary(p, { H, W, B }) {
    const d = (W.y - B.y) * (H.x - B.x) + (B.x - W.x) * (H.y - B.y);
    const wH = ((W.y - B.y) * (p.x - B.x) + (B.x - W.x) * (p.y - B.y)) / d;
    const wW = ((B.y - H.y) * (p.x - B.x) + (H.x - B.x) * (p.y - B.y)) / d;
    return { wH, wW, wB: 1 - wH - wW };
  }
  function renderBase(hue) {
    const img = ctx.createImageData(S, S), d = img.data;
    const V = verts(hue), hc = hsvToRgb(hue, 1, 1), th = tr * 1.5;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const dx = x + 0.5 - c, dy = y + 0.5 - c, dist = Math.hypot(dx, dy), i = (y * S + x) * 4;
      if (dist >= r - 1 && dist <= R + 1) {
        let hh = (-Math.atan2(dy, dx) * 180) / Math.PI; if (hh < 0) hh += 360;
        const col = hsvToRgb(hh, 1, 1);
        d[i] = col.r; d[i + 1] = col.g; d[i + 2] = col.b;
        d[i + 3] = 255 * clamp(Math.min(dist - r, R - dist) + 0.5, 0, 1);
      } else if (dist < r) {
        const b = bary({ x: x + 0.5, y: y + 0.5 }, V);
        const edge = Math.min(b.wH, b.wW, b.wB) * th;
        if (edge < -1) continue;
        const wH = clamp(b.wH, 0, 1), wW = clamp(b.wW, 0, 1);
        d[i] = hc.r * wH + 255 * wW; d[i + 1] = hc.g * wH + 255 * wW; d[i + 2] = hc.b * wH + 255 * wW;
        d[i + 3] = 255 * clamp(edge + 0.5, 0, 1);
      }
    }
    base = img; baseHue = hue;
  }
  function draw() {
    const { h: hue, s, v } = getHsv();
    if (baseHue !== hue) renderBase(hue);
    ctx.putImageData(base, 0, 0);
    // hue marker on the ring
    const a = ang(hue), rm = (r + R) / 2;
    ring(c + Math.cos(a) * rm, c + Math.sin(a) * rm, (R - r) / 2 + 1.5 * dpr);
    // saturation / value marker in the triangle
    const V = verts(hue), wH = s * v, wW = v * (1 - s), wB = 1 - v;
    ring(V.H.x * wH + V.W.x * wW + V.B.x * wB, V.H.y * wH + V.W.y * wW + V.B.y * wB, 6 * dpr);
  }
  function ring(x, y, rad) {
    ctx.lineWidth = 3 * dpr; ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 1.6 * dpr; ctx.strokeStyle = '#fff'; ctx.stroke();
  }
  function at(e) {
    const b = cv.getBoundingClientRect();
    const p = { x: ((e.clientX - b.left) / b.width) * S, y: ((e.clientY - b.top) / b.height) * S };
    const cur = getHsv();
    if (mode === 'hue') {
      let hh = (-Math.atan2(p.y - c, p.x - c) * 180) / Math.PI; if (hh < 0) hh += 360;
      onInput({ ...cur, h: hh });
    } else {
      const bb = bary(p, verts(cur.h));
      let wH = Math.max(0, bb.wH), wW = Math.max(0, bb.wW), wB = Math.max(0, bb.wB);
      const sum = wH + wW + wB || 1; wH /= sum; wW /= sum; wB /= sum;
      const v = clamp(wH + wW, 0, 1), s = v > 0.0001 ? clamp(wH / v, 0, 1) : cur.s;
      onInput({ ...cur, s, v });
    }
    draw();
  }
  cv.addEventListener('pointerdown', (e) => {
    const b = cv.getBoundingClientRect();
    const dist = Math.hypot(((e.clientX - b.left) / b.width) * S - c, ((e.clientY - b.top) / b.height) * S - c);
    if (dist > R + 2 * dpr) return;
    mode = dist >= r - 3 * dpr ? 'hue' : 'sv';
    cv.setPointerCapture(e.pointerId);
    at(e);
  });
  cv.addEventListener('pointermove', (e) => { if (mode) at(e); });
  const end = () => { if (mode) { mode = null; onCommit(); } };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  return { el: cv, draw };
}

export function buildColorBox(E, { open = true, onToggle } = {}) {
  let hsv = (() => { const c = hexToRgb(brushState.fg); return rgbToHsv(c.r, c.g, c.b); })();
  let dragging = false;
  const fgSw = h('span.cb-fg'), bgSw = h('span.cb-bg');
  const hexLbl = h('span.cbx-hex');
  const chev = h('span.tb-chev');
  const head = h('div.cbx-head', { title: 'Colour picker — click to fold / unfold' }, h('span.cbx-stack', fgSw, bgSw), h('b', '🎨 Colour'), hexLbl, h('span.grow'), chev);
  const wheel = triangleWheel(196, {
    getHsv: () => hsv,
    onInput: (n) => { dragging = true; hsv = n; const c = hsvToRgb(n.h, n.s, n.v); brushState.fg = rgbToHex(c.r, c.g, c.b); paintSwatches(); E.emit('color'); },
    onCommit: () => { dragging = false; setFg(brushState.fg); renderLists(); },
  });
  const hexInp = h('input.field.cbx-hexin', { value: brushState.fg, spellcheck: false, title: 'Hex colour' });
  hexInp.addEventListener('change', () => { const v = hexInp.value.trim().replace('#', ''); if (/^[0-9a-f]{6}$/i.test(v) || /^[0-9a-f]{3}$/i.test(v)) setFg('#' + (v.length === 3 ? v.replace(/./g, '$&$&') : v).toLowerCase()); else hexInp.value = brushState.fg; });
  const fgBig = h('button.cbx-big.fg', { title: 'Foreground (paints)' }), bgBig = h('button.cbx-big.bg', { title: 'Background — click to swap (X)', on: { click: swapColors } });
  const recentEl = h('div.cbx-swatches'), palEl = h('div.cbx-swatches');
  const palSel = select(Object.entries(PALETTES).map(([id, [label]]) => [id, label]), brushState.paletteSet || 'custom', (v) => { brushState.paletteSet = v; saveBrush(); renderLists(); }, '.field.small-field');
  const body = h('div.cbx-body',
    h('div.cbx-wheel', wheel.el),
    h('div.row.cbx-row', h('span.cbx-pair', fgBig, bgBig), hexInp,
      h('button.icon-btn.sm', { title: 'Swap foreground / background (X)', on: { click: swapColors } }, '⇄'),
      h('button.icon-btn.sm.cbx-bw', { title: 'Black / white (D)', on: { click: resetColors } }, 'B/W'),
      h('button.icon-btn.sm', { title: 'Pick a colour from the image (I, or hold Alt with the brush)', on: { click: () => pickerPreset() } }, '💧')),
    h('div.cbx-label', 'Recent'), recentEl,
    h('div.row.cbx-row', h('span.cbx-label.grow', 'Palette'), palSel), palEl);
  const el = h('div.ed-colorbox', head, body);

  function paintSwatches() {
    fgSw.style.background = fgBig.style.background = brushState.fg;
    bgSw.style.background = bgBig.style.background = brushState.bg;
    hexLbl.textContent = brushState.fg.toUpperCase();
    if (document.activeElement !== hexInp) hexInp.value = brushState.fg;
  }
  function swatch(c, extra = {}) {
    return h('button.cbx-sw' + (c.toLowerCase() === brushState.fg.toLowerCase() ? '.on' : ''), { style: { background: c }, title: extra.title || c, on: { click: () => setFg(c), ...(extra.on || {}) } });
  }
  function renderLists() {
    clear(recentEl); clear(palEl);
    for (const c of brushState.recent) recentEl.append(swatch(c));
    const set = brushState.paletteSet || 'custom';
    if (set === 'custom') {
      brushState.palette.forEach((c, i) => palEl.append(swatch(c, {
        title: `${c} · right-click to replace with the current colour, middle-click to remove`,
        on: {
          contextmenu: (e) => { e.preventDefault(); brushState.palette[i] = brushState.fg; saveBrush(); renderLists(); },
          auxclick: (e) => { if (e.button === 1) { e.preventDefault(); brushState.palette.splice(i, 1); saveBrush(); renderLists(); } },
        },
      })));
      if (brushState.palette.length < 32) palEl.append(h('button.cbx-sw.add', { title: 'Add the current colour', on: { click: () => { brushState.palette.push(brushState.fg); saveBrush(); renderLists(); } } }, '+'));
    } else for (const c of PALETTES[set][1]) palEl.append(swatch(c));
  }
  function setOpen(v) {
    open = v;
    el.classList.toggle('folded', !open);
    chev.textContent = open ? '▴' : '▾';
    if (open) wheel.draw();
  }
  head.addEventListener('click', () => { setOpen(!open); onToggle?.(open); });
  E.on('color', () => {
    paintSwatches();
    if (!dragging) {
      const c = hexToRgb(brushState.fg), n = rgbToHsv(c.r, c.g, c.b);
      // keep the hue when the colour is grey / black (hue is undefined there)
      hsv = { h: n.s > 0.001 && n.v > 0.001 ? n.h : hsv.h, s: n.v > 0.001 ? n.s : hsv.s, v: n.v };
      if (open) wheel.draw();
      renderLists();
    }
  });
  paintSwatches(); renderLists(); setOpen(open);
  return { el, setOpen };
}
