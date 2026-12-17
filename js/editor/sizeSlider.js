// Brush size slider that only stops at preset sizes (notches with their numbers underneath). The number
// box still takes any size; [ and ] step in small amounts as before.

import { h, clamp } from '../util.js';

/**
 * presets: sizes for the notches; get(): current size; set(v, final): store it (final = drag ended);
 * max: largest size the number box accepts.
 */
export function notchedSize({ presets, get, set, max = 400, title = 'Brush size ([ and ])', compact = true }) {
  const nearest = (v) => presets.reduce((bi, p, i) => (Math.abs(p - v) < Math.abs(presets[bi] - v) ? i : bi), 0);
  const rng = h('input', { type: 'range', min: 0, max: presets.length - 1, step: 1, value: nearest(get()) });
  const num = h('input.field.num', { type: 'number', min: 1, max, value: get() });
  const marks = h('div.notch-marks', presets.map((p, i) => h('button.notch' + (p === get() ? '.on' : ''), {
    type: 'button', style: { left: `calc(${(i / (presets.length - 1)) * 100}% )` }, title: `Size ${p}`,
    on: { click: () => { rng.value = i; pick(i, true); } },
  }, String(p))));
  const sync = () => marks.querySelectorAll('.notch').forEach((b, i) => b.classList.toggle('on', presets[i] === get()));
  function pick(i, final) {
    const v = presets[clamp(i, 0, presets.length - 1)];
    num.value = v;
    set(v, final);
    sync();
  }
  rng.addEventListener('input', () => pick(+rng.value, false));
  rng.addEventListener('change', () => pick(+rng.value, true));
  num.addEventListener('change', () => { const v = clamp(Math.round(+num.value || 1), 1, max); num.value = v; rng.value = nearest(v); set(v, true); sync(); });
  return h('div.slider.notched' + (compact ? '.compact' : ''), { title },
    h('span.lbl', 'Size'), h('div.notch-track', rng, marks), num);
}
