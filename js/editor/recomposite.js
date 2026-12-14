// Recomposite — keep a snapshot of the canvas, keep working (or generating), then paint a mask to bring
// back only the parts you liked. After every generation in the canvas, the previous version becomes
// the snapshot automatically. Port of the "Recomposite" userscript.

import { h, makeCanvas, cloneCanvas, pickFiles, blobToCanvas, downloadBlob, canvasToBlob, resizeCanvas, lsGet, lsSet, debounce, toast } from '../util.js';
import { slider, seg } from '../ui/widgets.js';

let E = null;
let snap = null, snapLabel = '';
let rmask = null;        // restore mask (white = take from snapshot)
let strokes = [];        // undo stack of rmask canvases
let painting = null, hover = null;
const cfg = Object.assign({ size: 60, softness: 0.5, strength: 1, erase: false, view: 'result' }, lsGet('ndws.recomp.v1', {}));
const save = debounce(() => lsSet('ndws.recomp.v1', cfg), 200);

export function setSnapshot(canvas, label = '') { snap = canvas; snapLabel = label; rmask = null; strokes = []; }
function fitSnap() {
  if (snap && (snap.width !== E.doc.w || snap.height !== E.doc.h)) snap = resizeCanvas(snap, E.doc.w, E.doc.h);
  if (!rmask || rmask.width !== E.doc.w || rmask.height !== E.doc.h) rmask = makeCanvas(E.doc.w, E.doc.h);
}

function dab(p) {
  const x = rmask.getContext('2d'), r = cfg.size / 2;
  const g = x.createRadialGradient(p.x, p.y, r * (1 - cfg.softness), p.x, p.y, r);
  g.addColorStop(0, `rgba(255,255,255,${cfg.strength})`); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.save();
  x.globalCompositeOperation = cfg.erase ? 'destination-out' : 'source-over';
  x.fillStyle = g; x.beginPath(); x.arc(p.x, p.y, r, 0, Math.PI * 2); x.fill();
  x.restore();
}
function masked() {
  const c = cloneCanvas(snap), x = c.getContext('2d');
  x.globalCompositeOperation = 'destination-in'; x.drawImage(rmask, 0, 0);
  return c;
}
/** The restored parts go onto a new layer on top, so they can be faded, erased or merged later. */
function apply() {
  if (!snap) return;
  fitSnap();
  const L = E.newRasterLayer(E.doc.w, E.doc.h, 'Restored');
  L.canvas.getContext('2d').drawImage(masked(), 0, 0);
  E.layersChange('Recomposite', () => { E.doc.layers.push(L); E.doc.activeId = L.id; });
  rmask = makeCanvas(E.doc.w, E.doc.h); strokes = [];
  E.refreshPanel();
  toast('Restored onto a new layer “Restored”. Ctrl+Z undoes it.', { kind: 'ok' });
}

export const recompTool = {
  id: 'recomp', icon: '♻️', label: 'Recomposite', short: 'Restore', key: 'R', cursor: 'none', allowMouse: true,
  help: 'Paint where the snapshot should come back. X toggles paint / erase, [ ] size, Backspace undoes a stroke, Enter applies.',
  init(e) { E = e; },
  activate() { if (snap) fitSnap(); },
  onDown(p) {
    if (!snap) { toast('Take a snapshot first (or generate once; the previous version becomes the snapshot).'); return; }
    fitSnap();
    strokes.push(cloneCanvas(rmask)); if (strokes.length > 30) strokes.shift();
    painting = { last: p }; dab(p);
  },
  onMove(p) {
    hover = p;
    if (!painting) return;
    const d = Math.hypot(p.x - painting.last.x, p.y - painting.last.y), st = Math.max(1, cfg.size / 6);
    for (let t = st; t <= d; t += st) dab({ x: painting.last.x + ((p.x - painting.last.x) * t) / d, y: painting.last.y + ((p.y - painting.last.y) * t) / d });
    painting.last = p;
  },
  onHover(p) { hover = p; },
  onLeave() { hover = null; },
  onUp() { painting = null; },
  onUndo() { if (strokes.length) { rmask = strokes.pop(); E.requestDraw(); return true; } return false; },
  onKey(e) {
    const k = e.key.toLowerCase();
    if (k === 'x') { cfg.erase = !cfg.erase; save(); E.refreshPanel(); return true; }
    if (e.key === '[' || e.key === ']') { cfg.size = Math.max(2, cfg.size + (e.key === ']' ? 6 : -6)); save(); E.refreshPanel(); return true; }
    if (e.key === 'Backspace') { this.onUndo(); return true; }
    if (e.key === 'Enter') { apply(); return true; }
    return false;
  },
  drawOverlay(ctx) {
    if (!snap || !rmask) return;
    if (cfg.view === 'peek') { ctx.drawImage(snap, 0, 0); return; }
    if (cfg.view === 'result') ctx.drawImage(masked(), 0, 0);
    else { const t = cloneCanvas(rmask), x = t.getContext('2d'); x.globalCompositeOperation = 'source-in'; x.fillStyle = '#ff00ff'; x.fillRect(0, 0, t.width, t.height); ctx.globalAlpha = 0.5; ctx.drawImage(t, 0, 0); ctx.globalAlpha = 1; }
  },
  drawScreen(ctx) {
    if (!hover) return;
    const s = E.toScreen(hover.x, hover.y), r = E.viewRect();
    ctx.save(); ctx.beginPath(); ctx.arc(s.x - r.left, s.y - r.top, (cfg.size * E.view.zoom) / 2, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.lineWidth = 2.5; ctx.stroke(); ctx.strokeStyle = cfg.erase ? '#fff' : '#ff6bff'; ctx.lineWidth = 1.2; ctx.stroke(); ctx.restore();
  },
  options(el) {
    el.append(seg([['paint', '🖌 Restore'], ['erase', '🧽 Erase']], cfg.erase ? 'erase' : 'paint', (v) => { cfg.erase = v === 'erase'; save(); }),
      h('kbd', { title: 'Switch restore / erase' }, 'X'),
      slider('Size', 2, 400, 1, cfg.size, (v) => { cfg.size = v; save(); }),
      slider('Softness', 0, 1, 0.05, cfg.softness, (v) => { cfg.softness = v; save(); }),
      h('span.opt-sep'),
      seg([['result', 'Result'], ['tint', 'Tint'], ['peek', '👁 Peek']], cfg.view, (v) => { cfg.view = v; save(); E.requestDraw(); }),
      h('button.btn.small.primary', { disabled: !snap, on: { click: apply } }, '✓ Apply'));
  },
  panel(el) {
    el.append(h('div.card.col', h('div.label', '1 · Snapshot'),
      snap ? h('div.small', `Snapshot: ${snapLabel || 'taken'} (${snap.width}×${snap.height})`) : h('div.small.muted', 'No snapshot yet.'),
      h('div.row.wrap',
        h('button.btn.small', { on: { click: () => { setSnapshot(E.flatten(), 'Manual snapshot'); fitSnap(); E.refreshPanel(); toast('Snapshot taken.', { kind: 'ok' }); } } }, '📷 Snapshot current'),
        h('button.btn.small', { on: { click: async () => { const [f] = await pickFiles(); if (f) { setSnapshot(await blobToCanvas(f), f.name); fitSnap(); E.refreshPanel(); } } } }, '📂 Load image'),
        snap ? h('button.btn.small', { on: { click: async () => downloadBlob(await canvasToBlob(snap), 'snapshot.png') } }, '💾') : null)),
    h('div.card.col', h('div.label', '2 · Paint what to restore'),
      slider('Strength', 0.05, 1, 0.05, cfg.strength, (v) => { cfg.strength = v; save(); }),
      h('div.row.wrap',
        h('button.btn.small', { on: { click: () => this.onUndo() } }, '↶ Undo'),
        h('button.btn.small', { on: { click: () => { if (!snap) return; fitSnap(); strokes.push(cloneCanvas(rmask)); const x = rmask.getContext('2d'); const inv = makeCanvas(rmask.width, rmask.height), ix = inv.getContext('2d'); ix.fillStyle = '#fff'; ix.fillRect(0, 0, inv.width, inv.height); ix.globalCompositeOperation = 'destination-out'; ix.drawImage(rmask, 0, 0); x.globalCompositeOperation = 'copy'; x.drawImage(inv, 0, 0); x.globalCompositeOperation = 'source-over'; E.requestDraw(); } } }, '⇆ Invert'),
        h('button.btn.small', { on: { click: () => { if (!snap) return; fitSnap(); strokes.push(cloneCanvas(rmask)); const x = rmask.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, rmask.width, rmask.height); E.requestDraw(); } } }, '■ All'),
        h('button.btn.small', { on: { click: () => { if (!rmask) return; strokes.push(cloneCanvas(rmask)); rmask.getContext('2d').clearRect(0, 0, rmask.width, rmask.height); E.requestDraw(); } } }, '✕ Clear')),
      h('p.small.muted', 'After every generation in the canvas, the version before it becomes the snapshot automatically.')),
    h('button.btn.primary', { disabled: !snap, on: { click: apply } }, '✓ Apply as new layer (Enter)'));
  },
};
