// Compact prompt panel on the left of the canvas editor: prompt / undesired content, quality and furry
// switches, characters (positions are set on the canvas instead), Img2Img / Inpaint strength and Generate.
// No resolution controls: the canvas size is the image size (use ⤡ Extend to change it).

import { h, clear } from '../util.js';
import { state, events, setGen, setSettings } from '../state.js';
import { visibleModels, modelByKey } from '../api/models.js';
import { createPromptEditor } from '../ui/promptEditor.js';
import { slider, switchEl, seg, section } from '../ui/widgets.js';
import { charactersPanel } from '../ui/characters.js';
import { openTagLibrary } from '../ui/taglib.js';
import * as gen from '../generate.js';
import { areaControls } from './area.js';

export function buildPromptPanel({ onGenerate, onPositions, getDoc, getPlan }) {
  const g = state.gen;
  const modelSel = h('select.field.small-field', { title: 'Model' });
  modelSel.addEventListener('change', () => setGen({ modelKey: modelSel.value }, 'editor'));
  const effort = seg([['high', 'High'], ['medium', 'Med']], g.effort, (v) => setGen({ effort: v }, 'editor'));
  effort.title = 'V5 Full effort';
  const fillModels = () => {
    clear(modelSel);
    const list = visibleModels(state.settings.showCurated);
    const cur = modelByKey(state.gen.modelKey);
    for (const m of list) modelSel.append(h('option', { value: m.key, selected: m.key === cur.key }, m.label));
    if (!list.some((m) => m.key === cur.key)) modelSel.append(h('option', { value: cur.key, selected: true }, cur.label));
    effort.classList.toggle('hidden', !cur.effort);
    effort.set(state.gen.effort);
  };

  const pPrompt = createPromptEditor({ kind: 'main', value: g.prompt, placeholder: 'Prompt…', onChange: (v) => setGen({ prompt: v }, 'editor') });
  const pUc = createPromptEditor({ kind: 'uc', value: g.uc, placeholder: 'Undesired content…', onChange: (v) => setGen({ uc: v }, 'editor') });
  const qualitySw = switchEl('Quality', g.quality, (v) => setGen({ quality: v }, 'editor'), 'Append the model\'s quality tags');
  const furrySw = switchEl('🐾 Furry', g.furry, (v) => setGen({ furry: v }, 'editor'), 'Start the prompt with “fur dataset”');
  let tab = 'prompt';
  const tabs = seg([['prompt', 'Prompt'], ['uc', 'Undesired']], tab, (v) => { tab = v; showTab(); }, '.block');
  const promptBox = h('div.col', pPrompt.el, h('div.row.wrap', qualitySw, furrySw, h('span.grow'),
    h('button.btn.small', { title: 'Weight the selection (Ctrl+B)', on: { mousedown: (e) => e.preventDefault(), click: () => pPrompt.wrap() } }, '::'),
    h('button.btn.small', { title: 'Browse tags', on: { click: () => openTagLibrary(pPrompt) } }, '🏷️')));
  const ucBox = h('div.col.hidden', pUc.el);
  const showTab = () => { promptBox.classList.toggle('hidden', tab !== 'prompt'); ucBox.classList.toggle('hidden', tab !== 'uc'); };

  const secChars = section('ed-characters', 'Characters', []);
  const posBtn = h('button.btn.small', { title: 'Place all characters on the canvas (positions)', on: { click: () => onPositions?.() } }, '📍');
  secChars.body.append(charactersPanel(secChars, { positions: false, extra: posBtn }));

  const i2iBox = h('div.card.col');
  function renderI2i() {
    clear(i2iBox);
    const doc = getDoc?.();
    const hasMask = doc ? gen.maskHasContent(doc.mask) : false;
    const i2i = state.gen.i2i;
    const put = () => setGen({ i2i }, 'editor');
    i2iBox.append(
      h('div.row', h('span.label.grow', hasMask ? '🎭 Inpaint' : '🖼️ Img2Img'), h('span.small.muted', doc ? `${doc.w}×${doc.h}` : '')),
      slider('Strength', 0.01, 0.99, 0.01, i2i.strength, (v) => { i2i.strength = v; put(); }, { title: hasMask ? 'How strongly the masked area is redrawn' : 'How much the whole image may change' }),
      hasMask
        ? switchEl('Colour correct', i2i.colorCorrect, (v) => { i2i.colorCorrect = v; put(); }, 'Match the colours of the redrawn area to the rest of the image')
        : slider('Noise', 0, 0.99, 0.01, i2i.noise, (v) => { i2i.noise = v; put(); }),
      ...(doc ? areaControls() : []),
      hasMask ? switchEl('Keep mask after inpaint', state.settings.keepMaskAfterInpaint, (v) => setSettings({ keepMaskAfterInpaint: v })) : h('p.small.muted', 'Paint a mask (🎭 Mask tool, Q) to inpaint only part of the image.'));
  }

  const costEl = h('span.cost');
  const genLabel = h('span', '✨ Generate');
  const genBtn = h('button.btn.primary.big.block.gen-btn', { title: 'Generate (Ctrl+Enter)', on: { click: () => onGenerate() } }, genLabel, costEl);
  const cancelBtn = h('button.btn.hidden', { on: { click: () => gen.cancel() } }, 'Cancel');
  const progress = h('div.progress.hidden', h('i'));
  function updateCost() {
    const doc = getDoc?.();
    const hasMask = doc ? gen.maskHasContent(doc.mask) : false;
    const plan = getPlan?.();
    genLabel.textContent = (hasMask ? '✨ Inpaint' : '✨ Img2Img') + (plan ? (plan.mode === 'focus' ? ' 🎯' : ' 🧵') : '');
    const est = gen.costEstimate(plan ? { genSize: { w: plan.gw, h: plan.gh } } : { canvas: doc ? { width: doc.w, height: doc.h } : null });
    costEl.textContent = est.v5Usage ? ' · V5 allowance' : est.total === 0 ? ' · free' : ` · ${est.total} Anlas`;
  }

  const el = h('div.ed-prompt',
    h('div.ed-prompt-body',
      h('div.ed-model-row', modelSel, effort, h('button.icon-btn.mobile-only', { title: 'Close', on: { click: (e) => e.currentTarget.closest('#editor')?.classList.remove('prompt-open') } }, '✕')),
      h('div.card.col', tabs, promptBox, ucBox),
      secChars, i2iBox),
    h('div.ed-prompt-foot', progress, h('div.row', genBtn, cancelBtn)));

  events.on('gen', (p, src) => {
    if (src === 'editor') { if (p.prompt != null || p.modelKey || p.effort || p.i2i) updateCost(); return; }
    if (p.modelKey || p.effort || p.reload) fillModels();
    if (p.reload || p.prompt != null) pPrompt.setValue(state.gen.prompt);
    if (p.reload || p.uc != null) pUc.setValue(state.gen.uc);
    if (p.quality != null || p.reload) qualitySw.input.checked = state.gen.quality;
    if (p.furry != null || p.reload) furrySw.input.checked = !!state.gen.furry;
    updateCost();
  });
  events.on('settings', (p) => { if (p.showCurated != null) fillModels(); });
  events.on('subscription', updateCost);
  events.on('running', (on) => { genBtn.disabled = on; cancelBtn.classList.toggle('hidden', !on); progress.classList.toggle('hidden', !on); });

  let maskState = null;
  return {
    el,
    open() {
      fillModels();
      pPrompt.setValue(state.gen.prompt); pUc.setValue(state.gen.uc);
      qualitySw.input.checked = state.gen.quality; furrySw.input.checked = !!state.gen.furry;
      events.emit('gen', { characters: 'reload' });
      maskState = null;
      this.update();
    },
    refreshArea() { renderI2i(); updateCost(); },
    /** Call when the mask or document changes. */
    update() {
      const doc = getDoc?.();
      const has = doc ? gen.maskHasContent(doc.mask) : false;
      const areaOn = doc?.area && doc.area.mode !== 'whole';
      if (has !== maskState || areaOn) { maskState = has; renderI2i(); }
      updateCost();
    },
  };
}
