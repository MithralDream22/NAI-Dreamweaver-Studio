// Canvas card shown in the main sidebar while the canvas editor is open: Img2Img / Inpaint strength
// (each remembered on its own), noise or colour correction, the generation area and the Generate label.
// Prompt, characters, vibes, references and image settings are the sidebar's own sections.

import { h, clear } from '../util.js';
import { state, setGen, setSettings, events } from '../state.js';
import { slider, switchEl, strengthSlider } from '../ui/widgets.js';
import * as gen from '../generate.js';
import { areaControls } from './area.js';

// Every card on screen shows the same settings: a change in one redraws the others ("linked copies").
const live = new Set();
let seq = 0;
events.on('gen', (p, src) => { if (p.i2i) for (const c of [...live]) { if (!c.el.isConnected && c.el.dataset.keep !== '1') { live.delete(c); continue; } if (src !== c.id) c.render(); } });
events.on('settings', (p) => { if ('keepMaskAfterInpaint' in p) for (const c of live) if (c.el.isConnected) c.render(); });

export function buildCanvasCard({ getDoc, getPlan, keep = false }) {
  const el = h('div.card.col.canvas-card', { dataset: { keep: keep ? '1' : '' } });
  const id = 'card:' + ++seq;
  let maskState = null;
  live.add({ id, el, render: () => render() });
  function render() {
    clear(el);
    const doc = getDoc?.();
    const hasMask = doc ? gen.maskHasContent(doc.mask) : false;
    const i2i = state.gen.i2i;
    const put = () => setGen({ i2i }, id);
    el.append(
      h('div.row', h('span.label.grow', hasMask ? '🎭 Inpaint' : '🖼️ Img2Img'), h('span.small.muted', doc ? `Canvas ${doc.w}×${doc.h}` : '')),
      strengthSlider(hasMask, i2i, put),
      hasMask
        ? switchEl('Colour correct', i2i.colorCorrect, (v) => { i2i.colorCorrect = v; put(); }, 'Match the colours of the redrawn area to the rest of the image')
        : slider('Noise', 0, 0.99, 0.01, i2i.noise, (v) => { i2i.noise = v; put(); }),
      ...(doc ? areaControls() : []),
      hasMask ? switchEl('Keep mask after inpaint', state.settings.keepMaskAfterInpaint, (v) => setSettings({ keepMaskAfterInpaint: v })) : h('p.small.muted', 'Paint a mask (🎭 Mask tool, Q) to inpaint only part of the image.'));
  }
  return {
    el,
    render,
    /** Label and cost for the sidebar's Generate button. */
    costInfo() {
      const doc = getDoc?.();
      const hasMask = doc ? gen.maskHasContent(doc.mask) : false;
      const plan = getPlan?.();
      const est = gen.costEstimate(plan ? { genSize: { w: plan.gw, h: plan.gh }, inpaint: hasMask } : { canvas: doc ? { width: doc.w, height: doc.h } : null, inpaint: hasMask });
      return { label: (hasMask ? '✨ Inpaint' : '✨ Img2Img') + (plan ? (plan.mode === 'focus' ? ' 🎯' : ' 🧵') : ''), cost: gen.costLabel(est, 'uses V5 allowance'), inpaint: hasMask };
    },
    open() { maskState = null; this.update(); },
    refreshArea() { render(); },
    /** Call when the mask or document changes. */
    update() {
      const doc = getDoc?.();
      const has = doc ? gen.maskHasContent(doc.mask) : false;
      const areaOn = doc?.area && doc.area.mode !== 'whole';
      if (has !== maskState || areaOn) { maskState = has; render(); }
    },
  };
}
