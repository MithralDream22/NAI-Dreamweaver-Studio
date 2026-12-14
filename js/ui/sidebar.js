// Left sidebar: model, prompt, resolution (directly below the prompt), base image, characters,
// vibes, precise reference, image settings and the Generate button.

import { h, clear, toast, clamp } from '../util.js';
import { state, events, setGen, setUi } from '../state.js';
import { MODELS, visibleModels, modelByKey, RESOLUTIONS, SAMPLERS, NOISE_SCHEDULES, snap64, MAX_PIXELS } from '../api/models.js';
import { createPromptEditor } from './promptEditor.js';
import { slider, switchEl, seg, select, section } from './widgets.js';
import { charactersPanel } from './characters.js';
import { vibesPanel, refsPanel } from './references.js';
import * as gen from '../generate.js';
import { openSettings } from './settings.js';
import { openTagLibrary } from './taglib.js';
import { toggleChunks } from './chunks.js';
import { openEditor } from '../editor/editor.js';

export function buildSidebar(root) {
  const g = state.gen;

  // ---------------------------------------------------------- header
  const head = h('div.sb-head',
    h('div.logo', h('img', { src: 'icons/icon.svg', alt: '' }), h('span', 'NAI Dreamweaver Studio')),
    h('button.icon-btn', { title: 'Chunks (saved prompt pieces)', on: { click: toggleChunks } }, '👥'),
    h('button.icon-btn', { title: 'Tag Library (Danbooru & e621 tag groups)', on: { click: () => openTagLibrary() } }, '🏷️'),
    h('button.icon-btn', { title: 'Settings', on: { click: openSettings } }, '⚙️'),
    h('button.icon-btn.mobile-only', { title: 'Close', on: { click: () => document.body.classList.remove('sb-open') } }, '✕'));

  // ---------------------------------------------------------- model
  const modelSel = h('select.field');
  const effort = seg([['high', 'High'], ['medium', 'Medium']], g.effort, (v) => setGen({ effort: v }));
  effort.title = 'V5 Full effort: Medium is a distilled 14-step model that costs about 42% less';
  const effortRow = h('div.row', h('span.label', 'Effort'), effort);
  const capsHint = h('div.small.muted');
  function fillModels() {
    clear(modelSel);
    for (const m of visibleModels(state.settings.showCurated)) modelSel.append(h('option', { value: m.key, selected: m.key === state.gen.modelKey }, m.label));
    if (!visibleModels(state.settings.showCurated).some((m) => m.key === state.gen.modelKey)) {
      const m = modelByKey(state.gen.modelKey);
      modelSel.append(h('option', { value: m.key, selected: true }, m.label));
    }
  }
  modelSel.addEventListener('change', () => switchModel(modelSel.value));

  // ---------------------------------------------------------- prompt
  const pPrompt = createPromptEditor({ value: g.prompt, placeholder: 'Write your prompt here. Use tags to describe what you want to see…', label: 'Prompt', onChange: (v) => { state.gen.prompt = v; setGen({ prompt: v }, 'self'); } });
  const pUc = createPromptEditor({ value: g.uc, placeholder: 'Undesired content…', label: 'Undesired content', onChange: (v) => { setGen({ uc: v }, 'self'); } });
  const qualitySw = switchEl('Add quality tags', g.quality, (v) => setGen({ quality: v }), 'Appends the model\'s quality tags');
  const ucPresetSel = h('select.field', { style: { width: 'auto' } });
  ucPresetSel.addEventListener('change', () => setGen({ ucPreset: ucPresetSel.value }));
  const tabs = seg([['prompt', 'Prompt'], ['uc', 'Undesired Content']], state.ui.promptTab, (v) => { setUi({ promptTab: v }); showTab(); }, '.block');
  const promptBox = h('div.col', pPrompt.el, h('div.row.wrap', qualitySw, h('span.grow'),
    h('button.btn.small', { title: 'Weight the selection: 1::text::  (Ctrl+B). Then hover it and scroll to change strength.', on: { mousedown: (e) => e.preventDefault(), click: () => pPrompt.wrap() } }, '::'),
    h('button.btn.small', { title: 'Browse tags', on: { click: () => openTagLibrary(pPrompt) } }, '🏷️ Tags')));
  const ucBox = h('div.col.hidden', pUc.el, h('div.row', h('span.label', 'Preset'), ucPresetSel, h('span.grow'),
    h('button.btn.small', { title: 'Weight the selection (Ctrl+B)', on: { mousedown: (e) => e.preventDefault(), click: () => pUc.wrap() } }, '::')));
  const showTab = () => { const uc = state.ui.promptTab === 'uc'; promptBox.classList.toggle('hidden', uc); ucBox.classList.toggle('hidden', !uc); };
  showTab();
  const promptCard = h('div.card.col', tabs, promptBox, ucBox);

  // ---------------------------------------------------------- resolution (relocated directly below the prompt)
  const resSel = h('select.field');
  const wInp = h('input.field.num', { type: 'number', step: 64, min: 64, max: 2048, value: g.width, style: { width: '76px' } });
  const hInp = h('input.field.num', { type: 'number', step: 64, min: 64, max: 2048, value: g.height, style: { width: '76px' } });
  const resInfo = h('span.small.muted');
  resSel.append(h('option', { value: 'custom' }, 'Custom'));
  for (const grp of RESOLUTIONS) {
    const og = h('optgroup', { label: grp.group });
    for (const [lbl, w, hh] of grp.items) og.append(h('option', { value: `${w}x${hh}` }, `${grp.group} ${lbl} (${w}×${hh})`));
    resSel.append(og);
  }
  resSel.addEventListener('change', () => {
    if (resSel.value === 'custom') return;
    const [w, hh] = resSel.value.split('x').map(Number);
    setGen({ width: w, height: hh });
  });
  const applyWH = () => {
    let w = snap64(+wInp.value || 832), hh = snap64(+hInp.value || 1216);
    if (w * hh > MAX_PIXELS) { toast('That is above NovelAI\'s 3.1 MP limit.'); const s = Math.sqrt(MAX_PIXELS / (w * hh)); w = snap64(w * s - 32); hh = snap64(hh * s - 32); }
    setGen({ width: w, height: hh });
  };
  wInp.addEventListener('change', applyWH); hInp.addEventListener('change', applyWH);
  const swap = h('button.icon-btn.sm', { title: 'Swap width and height', on: { click: () => setGen({ width: state.gen.height, height: state.gen.width }) } }, '⇅');
  const resCard = h('div.card.col', h('div.row', h('span.label', 'Image size'), h('span.grow'), resInfo), resSel, h('div.row', wInp, h('span', '×'), hInp, swap));
  function syncRes() {
    const key = `${state.gen.width}x${state.gen.height}`;
    resSel.value = [...resSel.options].some((o) => o.value === key) ? key : 'custom';
    wInp.value = state.gen.width; hInp.value = state.gen.height;
    const mp = (state.gen.width * state.gen.height) / 1e6;
    resInfo.textContent = `${mp.toFixed(2)} MP` + (state.gen.width * state.gen.height <= 1048576 ? ' · free size' : '');
  }

  // ---------------------------------------------------------- base image (img2img / inpaint)
  const baseCard = h('div.card.col.hidden');
  function renderBase() {
    clear(baseCard);
    baseCard.classList.toggle('hidden', !gen.base.canvas);
    if (!gen.base.canvas) return;
    const thumb = h('canvas', { style: { width: '88px', borderRadius: '6px', flex: 'none', background: '#0003' } });
    const tw = 176, th = Math.round(tw * gen.base.canvas.height / gen.base.canvas.width);
    thumb.width = tw; thumb.height = th;
    const tx = thumb.getContext('2d');
    tx.drawImage(gen.base.canvas, 0, 0, tw, th);
    const hasMask = gen.maskHasContent(gen.base.mask);
    if (hasMask) { tx.globalAlpha = 0.5; tx.drawImage(gen.base.mask, 0, 0, tw, th); }
    baseCard.append(
      h('div.row', h('span.label', hasMask ? 'Inpaint' : 'Image2Image'), h('span.grow'),
        h('span.small.muted', `${snap64(gen.base.canvas.width)}×${snap64(gen.base.canvas.height)}`)),
      h('div.row', { style: { alignItems: 'flex-start' } }, thumb, h('div.col.grow',
        slider('Strength', 0.01, 0.99, 0.01, state.gen.i2i.strength, (v) => { state.gen.i2i.strength = v; setGen({ i2i: state.gen.i2i }, 'self'); }),
        hasMask ? switchEl('Color correct', state.gen.i2i.colorCorrect, (v) => { state.gen.i2i.colorCorrect = v; setGen({ i2i: state.gen.i2i }, 'self'); })
          : slider('Noise', 0, 0.99, 0.01, state.gen.i2i.noise, (v) => { state.gen.i2i.noise = v; setGen({ i2i: state.gen.i2i }, 'self'); }))),
      h('div.row', h('button.btn.small', { on: { click: () => openEditor({ canvas: gen.base.canvas, mask: gen.base.mask, sourceId: gen.base.sourceId, meta: gen.base.meta }) } }, '🎨 Edit / paint mask'),
        h('span.grow'), h('button.btn.small.danger', { on: { click: () => gen.clearBase() } }, '✕ Remove')));
  }

  // ---------------------------------------------------------- characters / vibes / refs
  const secChars = section('characters', 'Characters', []);
  secChars.body.append(charactersPanel(secChars));
  const secVibes = section('vibes', 'Vibe Transfer', [], { closed: true });
  secVibes.body.append(vibesPanel(secVibes));
  const secRefs = section('refs', 'Precise Reference', [], { closed: true });
  secRefs.body.append(refsPanel(secRefs));

  // ---------------------------------------------------------- image settings
  const settingsBody = h('div.col');
  const secSettings = section('settings', 'Image Settings', settingsBody);
  function renderSettings() {
    const m = modelByKey(state.gen.modelKey);
    const medium = m.effort && state.gen.effort === 'medium';
    clear(settingsBody);
    const seedInp = h('input.field', { value: state.gen.seed, placeholder: 'Random', inputmode: 'numeric', style: { flex: 1 } });
    seedInp.addEventListener('change', () => setGen({ seed: seedInp.value.replace(/\D/g, '') }, 'self'));
    settingsBody.append(
      medium ? h('div.small.muted', 'Medium effort always uses 14 steps, Euler Ancestral and the Heavy undesired-content preset.') : null,
      medium ? null : slider('Steps', 1, 50, 1, state.gen.steps, (v) => setGen({ steps: v }, 'self'), { title: 'Over 28 steps costs Anlas even on Opus' }),
      slider('Guidance', 0, 10, 0.1, state.gen.scale, (v) => setGen({ scale: v }, 'self')),
      m.caps.cfgRescale && !medium ? slider('Rescale', 0, 1, 0.02, state.gen.cfgRescale, (v) => setGen({ cfgRescale: v }, 'self'), { title: 'Prompt guidance rescale' }) : null,
      h('div.row', h('span.lbl.small.muted', { style: { minWidth: '80px' } }, 'Seed'), seedInp,
        h('button.icon-btn.sm', { title: 'Random seed', on: { click: () => { seedInp.value = ''; setGen({ seed: '' }, 'self'); } } }, '🎲'),
        h('button.icon-btn.sm', { title: 'Use the last image\'s seed', on: { click: () => { const s = window.__lastSeed; if (s != null) { seedInp.value = s; setGen({ seed: String(s) }, 'self'); } } } }, '♻')),
      medium ? null : h('div.row', h('span.lbl.small.muted', { style: { minWidth: '80px' } }, 'Sampler'), select(SAMPLERS, state.gen.sampler, (v) => setGen({ sampler: v }, 'self'))),
      m.caps.noiseSchedule ? h('div.row', h('span.lbl.small.muted', { style: { minWidth: '80px' } }, 'Noise'), select(NOISE_SCHEDULES.map((n) => [n, n]), state.gen.noiseSchedule, (v) => setGen({ noiseSchedule: v }, 'self'))) : null,
      h('div.row.wrap',
        m.caps.varietyPlus ? switchEl('Variety+', state.gen.varietyPlus, (v) => setGen({ varietyPlus: v }, 'self'), 'Skips guidance at high noise for more varied compositions') : null,
        m.caps.transparency ? switchEl('Transparent background', state.gen.transparent, (v) => setGen({ transparent: v }, 'self')) : null),
    );
  }

  // ---------------------------------------------------------- footer: generate
  const costEl = h('span.cost');
  const genBtn = h('button.btn.primary.big.block.gen-btn', { title: 'Generate (Ctrl+Enter)', on: { click: () => runGenerate() } }, h('span', '✨ Generate'), costEl);
  const cancelBtn = h('button.btn.hidden', { on: { click: () => gen.cancel() } }, 'Cancel');
  const progress = h('div.progress.hidden', h('i'));
  const foot = h('div.sb-foot', progress, h('div.row', genBtn, cancelBtn));
  function updateCost() {
    const est = gen.costEstimate();
    const mode = gen.base.canvas ? (gen.maskHasContent(gen.base.mask) ? 'Inpaint' : 'Img2Img') : '';
    genBtn.firstChild.textContent = mode ? `✨ ${mode}` : '✨ Generate';
    costEl.textContent = est.v5Usage ? ' · uses V5 allowance' : est.total === 0 ? ' · free' : ` · ${est.total} Anlas`;
  }
  async function runGenerate() {
    if (gen.isRunning()) return;
    const rec = await gen.generate();
    if (rec) { events.emit('show', rec); if (innerWidth <= 900) document.body.classList.remove('sb-open'); }
  }

  // ---------------------------------------------------------- model switching with per-family memory
  function switchModel(key) {
    const old = modelByKey(state.gen.modelKey), m = modelByKey(key);
    if (old.family !== m.family) {
      state.gen.perFamily[old.family] = { steps: state.gen.steps, scale: state.gen.scale, sampler: state.gen.sampler, cfgRescale: state.gen.cfgRescale, ucPreset: state.gen.ucPreset };
      const mem = state.gen.perFamily[m.family] || { ...m.defaults, ucPreset: 'heavy' };
      setGen({ modelKey: key, ...mem });
    } else setGen({ modelKey: key });
    const max = m.caps.maxCharacters;
    if (state.gen.characters.length > max) toast(`${m.short} uses only the first ${max} characters.`);
  }

  function syncModel() {
    const m = modelByKey(state.gen.modelKey);
    fillModels();
    effortRow.classList.toggle('hidden', !m.effort);
    effort.set(state.gen.effort);
    capsHint.textContent = m.family === 'v5'
      ? 'Precise Reference · free positions · up to 32 characters · transparency · Opus usage allowance'
      : m.family === 'v45' ? 'Vibe Transfer · Precise Reference · 6 characters · free on Opus' : 'Vibe Transfer · 6 characters · free on Opus';
    clear(ucPresetSel);
    for (const u of m.uc) ucPresetSel.append(h('option', { value: u.id, selected: u.id === state.gen.ucPreset }, u.label));
    if (!m.uc.some((u) => u.id === state.gen.ucPreset)) { state.gen.ucPreset = m.uc[0].id; ucPresetSel.value = m.uc[0].id; }
    const medium = m.effort && state.gen.effort === 'medium';
    ucPresetSel.disabled = medium;
    secVibes.classList.toggle('dim', !m.caps.vibeTransfer);
  }

  root.append(head, h('div.sb-body',
    h('div.col', h('div.row', h('span.label', 'Model'), h('span.grow'), effortRow), modelSel, capsHint),
    promptCard, resCard, baseCard, secChars, secVibes, secRefs, secSettings), foot);

  // ---------------------------------------------------------- wiring
  syncModel(); syncRes(); renderSettings(); renderBase(); updateCost();
  events.on('gen', (p, src) => {
    if (p.modelKey || p.effort) { syncModel(); renderSettings(); }
    if (p.width || p.height) syncRes();
    if (p.reload) {
      pPrompt.setValue(state.gen.prompt); pUc.setValue(state.gen.uc); qualitySw.input.checked = state.gen.quality;
      syncModel(); syncRes(); renderSettings();
    }
    if (src !== 'self' && (p.steps != null || p.scale != null || p.seed != null || p.sampler)) renderSettings();
    if (p.quality != null) qualitySw.input.checked = state.gen.quality;
    updateCost();
  });
  events.on('settings', (p) => { if (p.showCurated != null) syncModel(); });
  events.on('base', () => { renderBase(); updateCost(); });
  events.on('subscription', updateCost);
  events.on('running', (on) => {
    genBtn.disabled = on; cancelBtn.classList.toggle('hidden', !on); progress.classList.toggle('hidden', !on);
  });
  events.on('generate', runGenerate);
  return { prompt: pPrompt, uc: pUc };
}
