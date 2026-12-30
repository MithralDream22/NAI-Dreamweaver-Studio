// Extend / Crop: fit an image into one of NovelAI's sizes (by default the free 832×1216, 1216×832 and
// 1024×1024). Make the canvas bigger than the image to extend it (the new area is filled and masked for
// inpainting), or smaller / zoom the image in to crop it. Drag to reposition. The result is scaled to the
// target resolution so it can go straight into Img2Img or Inpaint.

import { h, clear, clamp, makeCanvas, resizeCanvas, modal } from '../util.js';
import { FREE_SHAPES, RESOLUTIONS } from '../api/models.js';
import { slider, seg, switchEl, select } from '../ui/widgets.js';
import * as gen from '../generate.js';

const prefs = { room: 0.25, fill: 'blur', mask: true, overlap: 24, feather: 12, scale: 1 };
const MIN_ROOM = -0.8, MAX_ZOOM = 4;

function shapeOf(w, hh) { const a = w / hh; return a > 1.08 ? 'landscape' : a < 0.92 ? 'portrait' : 'square'; }

export function openExtend(source, { sourceId = null, meta = null, fromEditor = false } = {}) {
  const w0 = source.width, h0 = source.height;
  const srcShape = shapeOf(w0, h0);
  // default target: the other free shape is most common for outpainting, but start with the same shape
  const st = { target: FREE_SHAPES.find((s) => s.id === srcShape) || FREE_SHAPES[0], ox: null, oy: null, ...prefs };
  const allSizes = RESOLUTIONS.flatMap((g) => g.items.map(([l, w, hh]) => [`${w}x${hh}`, `${g.group} ${l} ${w}×${hh}`]));

  const pv = h('canvas', { style: { display: 'block' } });
  const frame = h('div.ext-preview', pv);
  const info = h('div.small.muted');
  const ctrls = h('div.col', { style: { minWidth: '280px', flex: 1 } });

  /** Frame = the output canvas in original-image pixels. Bigger than the image extends, smaller crops. */
  function geom() {
    const A = st.target.w / st.target.h;
    const CW0 = Math.max(w0, h0 * A), CH0 = CW0 / A;          // smallest frame that holds the whole image
    const CW = CW0 * (1 + st.room), CH = CH0 * (1 + st.room);
    const cw = w0 * st.scale, ch = h0 * st.scale;              // the image, zoomed
    if (st.ox == null) { st.ox = (CW - cw) / 2; st.oy = (CH - ch) / 2; }
    // the image can sit partly outside the frame (that part is cropped off), as long as a tenth of it stays in
    st.ox = clamp(st.ox, -cw * 0.9, CW - cw * 0.1); st.oy = clamp(st.oy, -ch * 0.9, CH - ch * 0.1);
    return { CW, CH, cw, ch, k: st.target.w / CW, CW0, CH0 };
  }

  /** Render the result at output size (or a scaled preview). Returns {image, mask}. */
  function render(previewScale = 1) {
    const g = geom();
    const tw = Math.round(st.target.w * previewScale), th = Math.round(st.target.h * previewScale);
    const s = g.k * previewScale;
    const rx = st.ox * s, ry = st.oy * s, rw = g.cw * s, rh = g.ch * s;
    const out = makeCanvas(tw, th), x = out.getContext('2d');
    x.imageSmoothingQuality = 'high';
    const src = previewScale < 1 ? source : (rw < w0 * 0.75 ? resizeCanvas(source, Math.round(rw), Math.round(rh)) : source);
    if (st.fill === 'white' || st.fill === 'black' || st.fill === 'grey') { x.fillStyle = { white: '#fff', black: '#000', grey: '#808080' }[st.fill]; x.fillRect(0, 0, tw, th); }
    else if (st.fill === 'blur') {
      // average colour underneath so blurred edges never fade to transparent
      const one = makeCanvas(1, 1), ox = one.getContext('2d');
      ox.drawImage(resizeCanvas(source, Math.max(1, w0 >> 4), Math.max(1, h0 >> 4)), 0, 0, 1, 1);
      const [ar, ag, ab] = ox.getImageData(0, 0, 1, 1).data;
      x.fillStyle = `rgb(${ar},${ag},${ab})`; x.fillRect(0, 0, tw, th);
      const cov = Math.max(tw / w0, th / h0) * 1.2;
      x.save(); x.filter = `blur(${Math.max(4, 40 * previewScale)}px)`;
      x.drawImage(source, (tw - w0 * cov) / 2, (th - h0 * cov) / 2, w0 * cov, h0 * cov);
      x.restore();
    } else if (st.fill === 'edge') {
      const L = Math.ceil(rx), T = Math.ceil(ry), R = Math.floor(rx + rw), B = Math.floor(ry + rh);
      x.save(); x.imageSmoothingEnabled = false;
      // only the sides where the frame has new area (an image past an edge has nothing to stretch there)
      const l = L > 0, t = T > 0, r = R < tw, b = B < th;
      if (l) x.drawImage(source, 0, 0, 1, h0, 0, ry, L + 1, rh);                 // left
      if (r) x.drawImage(source, w0 - 1, 0, 1, h0, R - 1, ry, tw - R + 1, rh);   // right
      if (t) x.drawImage(source, 0, 0, w0, 1, rx, 0, rw, T + 1);                 // top
      if (b) x.drawImage(source, 0, h0 - 1, w0, 1, rx, B - 1, rw, th - B + 1);   // bottom
      if (l && t) x.drawImage(source, 0, 0, 1, 1, 0, 0, L + 1, T + 1);
      if (r && t) x.drawImage(source, w0 - 1, 0, 1, 1, R - 1, 0, tw - R + 1, T + 1);
      if (l && b) x.drawImage(source, 0, h0 - 1, 1, 1, 0, B - 1, L + 1, th - B + 1);
      if (r && b) x.drawImage(source, w0 - 1, h0 - 1, 1, 1, R - 1, B - 1, tw - R + 1, th - B + 1);
      x.restore();
      // soften the stretched streaks
      const soft = makeCanvas(tw, th), sx = soft.getContext('2d');
      sx.filter = `blur(${Math.max(2, 14 * previewScale)}px)`; sx.drawImage(out, 0, 0);
      x.drawImage(soft, 0, 0);
    }
    x.drawImage(src, rx, ry, rw, rh);
    let mask = null;
    if (st.mask) {
      mask = makeCanvas(tw, th);
      const m = mask.getContext('2d');
      m.fillStyle = '#fff'; m.fillRect(0, 0, tw, th);
      const o = st.overlap * previewScale;
      // only overlap the sides that border new area
      const l = rx > 0.5 ? o : 0, t = ry > 0.5 ? o : 0, r = rx + rw < tw - 0.5 ? o : 0, b = ry + rh < th - 0.5 ? o : 0;
      m.clearRect(rx + l, ry + t, rw - l - r, rh - t - b);
      if (st.feather > 0) {
        const f = makeCanvas(tw, th), fx = f.getContext('2d');
        fx.filter = `blur(${st.feather * previewScale}px)`; fx.drawImage(mask, 0, 0);
        // keep the outer new area fully masked
        fx.filter = 'none'; fx.globalCompositeOperation = 'source-over';
        const keep = makeCanvas(tw, th), kx = keep.getContext('2d');
        kx.fillStyle = '#fff'; kx.fillRect(0, 0, tw, th); kx.clearRect(rx, ry, rw, rh);
        fx.drawImage(keep, 0, 0);
        mask = f;
      }
    }
    return { image: out, mask, g, rect: { rx, ry, rw, rh } };
  }

  function draw() {
    const box = { w: Math.min(560, innerWidth - 420), h: Math.min(520, innerHeight - 220) };
    const A = st.target.w / st.target.h;
    let pw = box.w, ph = pw / A;
    if (ph > box.h) { ph = box.h; pw = ph * A; }
    const ps = pw / st.target.w;
    const r = render(ps);
    pv.width = Math.round(pw); pv.height = Math.round(ph);
    frame.style.width = pv.width + 'px'; frame.style.height = pv.height + 'px';
    const x = pv.getContext('2d');
    x.clearRect(0, 0, pv.width, pv.height);
    x.drawImage(r.image, 0, 0);
    if (r.mask) { const t = makeCanvas(pv.width, pv.height), tx = t.getContext('2d'); tx.drawImage(r.mask, 0, 0); tx.globalCompositeOperation = 'source-in'; tx.fillStyle = '#ff3d7f'; tx.fillRect(0, 0, t.width, t.height); x.globalAlpha = 0.35; x.drawImage(t, 0, 0); x.globalAlpha = 1; }
    x.strokeStyle = '#00e5ff'; x.setLineDash([5, 4]); x.lineWidth = 1.5; x.strokeRect(r.rect.rx, r.rect.ry, r.rect.rw, r.rect.rh); x.setLineDash([]);
    const g = r.g;
    const ix = Math.max(0, Math.min(g.CW, st.ox + g.cw) - Math.max(0, st.ox)), iy = Math.max(0, Math.min(g.CH, st.oy + g.ch) - Math.max(0, st.oy));
    const shownPct = Math.round((ix * iy) / (g.cw * g.ch) * 100), coverPct = Math.round((ix * iy) / (g.CW * g.CH) * 100);
    const zoom = g.k * st.scale;
    info.textContent = `Result ${st.target.w}×${st.target.h}. `
      + (shownPct < 100 ? `Cropped: shows ${shownPct}% of the original` : 'Shows the whole original')
      + (coverPct < 100 ? `, ${100 - coverPct}% of the result is new area` : '')
      + ` · image scaled ×${zoom.toFixed(2)}${zoom > 1.05 ? ' (upscaled)' : ''}.`;
    pv._ps = ps;
  }

  // drag the original inside the preview
  pv.addEventListener('pointerdown', (e) => {
    pv.setPointerCapture(e.pointerId);
    const g = geom(), f = 1 / (pv._ps * g.k);
    const start = { x: e.clientX, y: e.clientY, ox: st.ox, oy: st.oy };
    // light snapping to the frame's edges and centre (hold Alt to place freely)
    const snap = (v, size, frameSize, ev) => {
      if (ev.altKey) return v;
      const tol = 8 * f;
      for (const t of [0, frameSize - size, (frameSize - size) / 2]) if (Math.abs(v - t) < tol) return t;
      return v;
    };
    const mv = (ev) => { const g2 = geom(); st.ox = snap(start.ox + (ev.clientX - start.x) * f, g2.cw, g2.CW, ev); st.oy = snap(start.oy + (ev.clientY - start.y) * f, g2.ch, g2.CH, ev); draw(); };
    pv.addEventListener('pointermove', mv);
    pv.addEventListener('pointerup', () => pv.removeEventListener('pointermove', mv), { once: true });
  });
  pv.style.cursor = 'move';

  function anchor(ax, ay) { const g = geom(); st.ox = (g.CW - g.cw) * ax; st.oy = (g.CH - g.ch) * ay; draw(); }
  function controls() {
    clear(ctrls);
    const sizeSel = select([['', 'Other NovelAI sizes…'], ...allSizes], '', (v) => {
      if (!v) return;
      const [w, hh] = v.split('x').map(Number);
      st.target = { id: 'custom', label: `${w}×${hh}`, w, h: hh }; st.ox = null; controls(); draw();
    });
    ctrls.append(
      h('div.small.muted', `Original: ${w0}×${h0} (${srcShape})`),
      h('div.label', 'Target shape'),
      seg(FREE_SHAPES.map((s) => [s.id, `${s.label} ${s.w}×${s.h}`]), st.target.id, (v) => { st.target = FREE_SHAPES.find((s) => s.id === v); st.ox = null; draw(); controls(); }, '.block'),
      sizeSel,
      st.target.id === 'custom' ? h('div.small', 'Target: ' + st.target.label) : null,
      h('div.row.wrap',
        h('button.btn.small', { title: 'Show the whole image, extending where the shape differs', on: { click: () => { st.room = 0; st.scale = 1; st.ox = null; draw(); controls(); } } }, '⤢ Fit (extend)'),
        h('button.btn.small', { title: 'Fill the shape completely, cropping the overhang', on: { click: () => { const g = geom(); st.room = 0; st.scale = Math.max(g.CW0 / w0, g.CH0 / h0); st.ox = null; draw(); controls(); } } }, '✂ Fill (crop)')),
      slider('Canvas size', MIN_ROOM, 1.5, 0.05, st.room, (v) => { st.room = v; prefs.room = v; st.ox = null; draw(); }, { title: 'Above 0 adds room around the image (extend); below 0 makes the frame smaller (crop)' }),
      slider('Image zoom', 0.3, MAX_ZOOM, 0.01, st.scale, (v) => { st.scale = v; prefs.scale = v; st.ox = null; draw(); }, { title: 'Shrink the image inside the frame, or zoom in to crop to a detail' }),
      h('div.label', 'Position (or drag the image; it may stick out past the edges, Alt: no snapping)'),
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, 34px)', gap: '3px' } },
        ...[[0, 0, '↖'], [0.5, 0, '↑'], [1, 0, '↗'], [0, 0.5, '←'], [0.5, 0.5, '•'], [1, 0.5, '→'], [0, 1, '↙'], [0.5, 1, '↓'], [1, 1, '↘']].map(([ax, ay, l]) => h('button.btn.small', { on: { click: () => anchor(ax, ay) } }, l))),
      h('div.label', 'Fill new area with'),
      seg([['blur', 'Blurred image'], ['edge', 'Edge stretch'], ['grey', 'Grey'], ['white', 'White'], ['black', 'Black']], st.fill, (v) => { st.fill = v; prefs.fill = v; draw(); }),
      switchEl('Mask the new area for inpainting', st.mask, (v) => { st.mask = v; prefs.mask = v; draw(); controls(); }),
      st.mask ? slider('Overlap', 0, 96, 2, st.overlap, (v) => { st.overlap = v; prefs.overlap = v; draw(); }, { title: 'How far the mask reaches into the original so the seam blends' }) : null,
      st.mask ? slider('Feather', 0, 48, 1, st.feather, (v) => { st.feather = v; prefs.feather = v; draw(); }) : null,
      info);
  }

  const m = modal('Extend / crop canvas', h('div.row', { style: { alignItems: 'flex-start', gap: '16px', flexWrap: 'wrap' } }, frame, ctrls), {
    wide: true,
    footer: [
      h('button.btn', { on: { click: () => m.close() } }, 'Cancel'),
      h('button.btn', { title: 'Use as the Image2Image / Inpaint base in the sidebar', on: { click: () => finish('base') } }, '🖼️ Use as base'),
      h('button.btn.primary', { on: { click: () => finish('editor') } }, '🎨 Open in canvas'),
    ],
  });
  controls(); draw();

  async function finish(where) {
    const r = render(1);
    m.close();
    if (where === 'base') { gen.setBase(r.image, { mask: r.mask, sourceId, meta }); document.body.classList.add('sb-open'); return; }
    const { openEditor, closeEditor } = await import('./editor.js');
    if (fromEditor) await closeEditor(true);
    openEditor({ canvas: r.image, mask: r.mask, sourceId, meta, title: 'Extended' });
  }
}
