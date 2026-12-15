// Character positions in the main view: every enabled character as a pin on the image (or an empty
// frame of the generation size), AI's choice / manual, 5×5 grid on V4 / V4.5, free on V5.

import { h, clear, clamp } from '../util.js';
import { state, events, setGen, touchGen } from '../state.js';
import { modelByKey } from '../api/models.js';
import { seg } from './widgets.js';
import * as gen from '../generate.js';

const COLORS = ['#ff8fb1', '#66d9e8', '#ffd479', '#8ce99a', '#d0a2ff', '#ff9f80', '#91a7ff', '#ffb0d8'];
const snapCell = (v) => +Math.min(0.9, Math.max(0.1, Math.round((v - 0.1) / 0.2) * 0.2 + 0.1)).toFixed(1);

/** viewer: the stage element to cover; getImage(): the current history record (or null). */
export function buildPositionsView(viewer, { getImage }) {
  const frame = h('div.pv-frame');
  const bg = h('img.pv-bg', { alt: '', draggable: false });
  const grid = h('div.pv-grid');
  const pins = h('div.pv-pins');
  frame.append(bg, h('div.pv-dim'), grid, pins);
  const panel = h('div.pv-panel');
  const el = h('div.pv.hidden', frame, panel);
  viewer.append(el);
  let open = false, bgUrl = null;

  /** The size the characters are placed on: the Img2Img base, else the generation size. */
  const target = () => (gen.base.canvas ? { w: gen.base.canvas.width, h: gen.base.canvas.height } : { w: state.gen.width, h: state.gen.height });

  function layout() {
    if (!open) return;
    const { w, h: hh } = target();
    const r = viewer.getBoundingClientRect();
    const k = Math.min((r.width - 48) / w, (r.height - 120) / hh);
    frame.style.width = Math.max(40, w * k) + 'px';
    frame.style.height = Math.max(40, hh * k) + 'px';
  }
  new ResizeObserver(layout).observe(viewer);

  function setBackground() {
    if (bgUrl) { URL.revokeObjectURL(bgUrl); bgUrl = null; }
    const { w, h: hh } = target();
    if (gen.base.canvas) { bg.src = gen.base.canvas.toDataURL('image/jpeg', 0.8); bg.classList.remove('hidden'); return; }
    const rec = getImage();
    // the current image only when it has the same shape as the generation size
    if (rec?.blob && Math.abs(rec.w / rec.h - w / hh) < 0.02) { bgUrl = URL.createObjectURL(rec.blob); bg.src = bgUrl; bg.classList.remove('hidden'); }
    else { bg.removeAttribute('src'); bg.classList.add('hidden'); }
  }

  function render() {
    if (!open) return;
    const g = state.gen, free = modelByKey(g.modelKey).caps.freeformPosition, auto = !g.useCoords;
    const { w, h: hh } = target();
    grid.classList.toggle('hidden', free);
    el.classList.toggle('auto', auto);
    clear(pins);
    g.characters.forEach((c, i) => {
      if (!c.enabled) return;
      const col = COLORS[i % COLORS.length];
      const pin = h('div.pv-pin', { style: { left: c.x * 100 + '%', top: c.y * 100 + '%', '--c': col }, title: 'Drag to place' },
        h('span.pv-dot', String(i + 1)), h('span.pv-name', (c.name || `Character ${i + 1}`).slice(0, 24)));
      pin.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        pin.setPointerCapture(e.pointerId);
        el.classList.remove('auto');
        const move = (ev) => {
          const r = frame.getBoundingClientRect();
          let x = clamp((ev.clientX - r.left) / r.width, 0, 1), y = clamp((ev.clientY - r.top) / r.height, 0, 1);
          if (!modelByKey(state.gen.modelKey).caps.freeformPosition) { x = snapCell(x); y = snapCell(y); } else { x = +x.toFixed(3); y = +y.toFixed(3); }
          c.x = x; c.y = y;
          pin.style.left = x * 100 + '%'; pin.style.top = y * 100 + '%';
        };
        // moving a pin means placing the characters by hand
        const up = () => { pin.removeEventListener('pointermove', move); if (!state.gen.useCoords) setGen({ useCoords: true }); else touchGen('characters'); };
        pin.addEventListener('pointermove', move);
        pin.addEventListener('pointerup', up, { once: true });
        pin.addEventListener('pointercancel', up, { once: true });
      });
      pins.append(pin);
    });
    clear(panel);
    const n = g.characters.filter((c) => c.enabled).length;
    panel.append(
      h('b', '👥 Character positions'),
      h('span.small.muted', `${w}×${hh}`),
      seg([['ai', "AI's choice"], ['manual', 'Manual']], auto ? 'ai' : 'manual', (v) => setGen({ useCoords: v === 'manual' })),
      h('span.small.muted', !n ? 'No enabled characters yet — add them under Characters.'
        : free ? 'Drag the pins anywhere (V5 free positioning).' : 'Drag the pins; they snap to the 5×5 grid of V4 / V4.5.'),
      h('span.grow'),
      h('button.btn.small.primary', { on: { click: () => toggle(false) } }, 'Done (Esc)'));
  }

  function toggle(on = !open) {
    open = on;
    el.classList.toggle('hidden', !on);
    viewer.classList.toggle('positions-open', on);
    events.emit('positionsView', on);
    if (on) { setBackground(); layout(); render(); }
    else if (bgUrl) { URL.revokeObjectURL(bgUrl); bgUrl = null; }
  }
  events.on('gen', (p) => { if (open && (p.characters || p.modelKey || p.useCoords != null || p.width || p.height || p.reload)) { if (p.width || p.height) { setBackground(); layout(); } render(); } });
  events.on('base', () => { if (open) { setBackground(); layout(); render(); } });
  document.addEventListener('keydown', (e) => { if (open && e.key === 'Escape' && !document.querySelector('.modal-wrap, .popup-menu')) { e.preventDefault(); toggle(false); } });
  return { toggle, get open() { return open; }, refresh: () => { if (open) { setBackground(); render(); } } };
}
