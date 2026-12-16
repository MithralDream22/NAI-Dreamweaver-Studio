// Left sidebar: model, prompt, resolution (directly below the prompt), base image, characters,
// vibes, precise reference, image settings and the Generate button.

import { h, clear, toast, clamp } from '../util.js';
import { state, events, setGen, setUi, saveChunkList } from '../state.js';
import { MODELS, visibleModels, modelByKey, RESOLUTIONS, SAMPLERS, NOISE_SCHEDULES, snap64, MAX_PIXELS } from '../api/models.js';
import { createPromptEditor } from './promptEditor.js';
import { slider, switchEl, seg, select, section, strengthSlider } from './widgets.js';
import { charactersPanel } from './characters.js';
import { vibesPanel, refsPanel } from './references.js';
import * as gen from '../generate.js';
import { openSettings } from './settings.js';
import { openTagLibrary } from './taglib.js';
import { toggleChunks } from './chunks.js';
import { openEditor } from '../editor/editor.js';
import { needsStitch, shrunkSize } from '../regions.js';

/** Canvas mode: while the canvas editor is open it borrows this sidebar (see enterCanvasMode). */
export const sidebarCanvas = { enter() {}, exit() {}, setTab() {}, refresh() {}, active: false, tab: 'prompt' };

export function buildSidebar(root) {
  const g = state.gen;

  // ---------------------------------------------------------- header
  // canvas mode: the prompt ⇄ tool options switch takes the place of the app name
  const tabOpts = [['prompt', '✎ Prompt', 'Prompt, characters, references and generation settings'], ['tool', '🛠 Tool options', 'Options of the selected canvas tool']];
  const canvasTabs = seg(tabOpts, 'prompt', (v) => setTab(v), '.sb-canvas-tabs');
  canvasTabs.title = 'Swap the sidebar between the prompt and the options of the selected tool';
  const head = h('div.sb-head',
    h('div.logo', h('img', { src: 'icons/icon.svg', alt: '' }), h('span', 'NAI Dreamweaver Studio')),
    canvasTabs,
    h('button.icon-btn', { title: 'Chunks (saved prompt pieces)', on: { click: toggleChunks } }, '👥'),
    h('button.icon-btn', { title: 'Tag Library (Danbooru & e621 tag groups)', on: { click: () => openTagLibrary() } }, '🏷️'),
    h('button.icon-btn', { title: 'Settings', on: { click: openSettings } }, '⚙️'),
    h('button.icon-btn.mobile-only', { title: 'Close', on: { click: () => document.body.classList.remove('sb-open') } }, '✕'));

  // ---------------------------------------------------------- model
  const modelSel = h('select.field');
  const effort = seg([['medium', 'Medium'], ['high', 'High']], g.effort, (v) => setGen({ effort: v }));
  effort.title = 'V5 Full effort: Medium is a distilled 14-step model that costs about 42% less';
  const effortNote = h('span.small.warn-text.hidden', { title: 'Precise Reference is on: Medium effort cannot be combined with it, so generations run at High effort' }, '→ High');
  const effortRow = h('div.row', h('span.label', 'Effort'), effort, effortNote);
  const syncEffortNote = () => effortNote.classList.toggle('hidden', !gen.effortForcedHigh());
  const capsHint = h('div.small.muted');
  // Opus V5 usage allowance: a small depleting ring next to the effort toggle
  const ringArc = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  const ringSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  ringSvg.setAttribute('viewBox', '0 0 24 24'); ringSvg.setAttribute('width', '20'); ringSvg.setAttribute('height', '20');
  ringSvg.innerHTML = '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-opacity=".2" stroke-width="3"/>';
  for (const [k, v] of Object.entries({ cx: 12, cy: 12, r: 9, fill: 'none', stroke: 'currentColor', 'stroke-width': 3, 'stroke-linecap': 'round', transform: 'rotate(-90 12 12)', 'stroke-dasharray': '56.55 56.55' })) ringArc.setAttribute(k, v);
  ringSvg.append(ringArc);
  const ringPct = h('span.usage-pct');
  const usageRing = h('span.usage-ring.hidden', ringSvg, ringPct);
  function syncUsage() {
    const m = modelByKey(state.gen.modelKey);
    const u = gen.lastSubscription?.usage;
    usageRing.classList.toggle('hidden', !(m.family === 'v5' && u));
    if (!u) return;
    const pct = u.isNegative ? 0 : Math.max(0, Math.min(100, u.percent));
    const C = 2 * Math.PI * 9;
    ringArc.setAttribute('stroke-dasharray', `${(C * pct) / 100} ${C}`);
    ringPct.textContent = Math.round(pct) + '%';
    usageRing.classList.toggle('low', u.isNegative || pct < 5);
    const perDay = u.secondsPerPercent > 0 ? Math.round((86400 / u.secondsPerPercent) * 10) / 10 : 0;
    usageRing.title = `Opus V5 allowance: ${pct.toFixed(1)}% left (~${Math.round(17.3 * pct)} images)` +
      (perDay ? `, refills ~${perDay}%/day (~${Math.round(17.3 * perDay)} images)` : '') +
      '. When it is empty, V5 images cost Anlas; V4.5 and V4 stay free on Opus.';
  }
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
  const pPrompt = createPromptEditor({ kind: 'main', value: g.prompt, placeholder: 'Write your prompt here. Use tags to describe what you want to see…', label: 'Prompt', onChange: (v) => { state.gen.prompt = v; setGen({ prompt: v }, 'self'); } });
  const pUc = createPromptEditor({ kind: 'uc', value: g.uc, placeholder: 'Undesired content…', label: 'Undesired content', onChange: (v) => { setGen({ uc: v }, 'self'); } });
  const qualitySw = switchEl('Quality tags', g.quality, (v) => setGen({ quality: v }), 'Appends the model\'s quality tags');
  const furrySw = switchEl('🐾 Furry mode', g.furry, (v) => setGen({ furry: v }), 'Starts the prompt with “fur dataset” to use NovelAI\'s furry data');
  furrySw.classList.add('furry-sw');
  const textNote = h('div.small.muted.hidden', '✎ Text requested: text-related quality and undesired-content tags (no text, logo, signature…) are left out.');
  const syncTextNote = () => textNote.classList.toggle('hidden', !gen.wantsText(state.gen.prompt));
  const styleRow = h('div.style-row.hidden');
  function syncStyles() {
    const m = modelByKey(state.gen.modelKey);
    const active = state.chunks.list.filter((c) => c.type === 'style' && c.active);
    styleRow.classList.toggle('hidden', !active.length);
    styleRow.replaceChildren(h('span.small.muted', '🎨 Styles'), ...active.map((st) => {
      const applies = !st.models?.length || st.models.includes(m.family);
      return h('span.chip.on' + (applies ? '' : '.off'), { title: applies ? [st.prefix, '…', st.suffix].filter(Boolean).join(' ') : `Not used with ${m.short}` },
        st.name, h('button', { title: 'Switch off', on: { click: () => { st.active = false; saveChunkList(); syncStyles(); updateCost(); } } }, '✕'));
    }));
  }
  const ucPresetSel = h('select.field', { style: { width: 'auto' } });
  ucPresetSel.addEventListener('change', () => setGen({ ucPreset: ucPresetSel.value }));
  const tabs = seg([['prompt', 'Prompt'], ['uc', 'Undesired Content']], state.ui.promptTab, (v) => { setUi({ promptTab: v }); showTab(); }, '.block');
  const promptBox = h('div.col', pPrompt.el, styleRow, textNote, h('div.row.wrap', qualitySw, furrySw, h('span.grow'),
    h('button.btn.small', { title: 'Weight the selection: 1::text::  (Ctrl+B). Then hover it and scroll to change strength.', on: { mousedown: (e) => e.preventDefault(), click: () => pPrompt.wrap() } }, '::'),
    h('button.btn.small', { title: 'Browse tags', on: { click: () => openTagLibrary(pPrompt) } }, '🏷️ Tags')));
  const ucBox = h('div.col.hidden', pUc.el, h('div.row', h('span.label', 'Preset'), ucPresetSel, h('span.grow'),
    h('button.btn.small', { title: 'Weight the selection (Ctrl+B)', on: { mousedown: (e) => e.preventDefault(), click: () => pUc.wrap() } }, '::')));
  const showTab = () => { const uc = state.ui.promptTab === 'uc'; promptBox.classList.toggle('hidden', uc); ucBox.classList.toggle('hidden', !uc); };
  showTab();
  const promptCard = h('div.card.col', tabs, promptBox, ucBox);

  // ---------------------------------------------------------- resolution (directly below the prompt, laid out like NovelAI's)
  const SHAPE_ICON = {
    Landscape: '<svg viewBox="0 0 24 24" width="22" height="22"><rect x="3" y="7" width="18" height="10" rx="3" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    Portrait: '<svg viewBox="0 0 24 24" width="22" height="22"><rect x="7" y="3" width="10" height="18" rx="3" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    Square: '<svg viewBox="0 0 24 24" width="22" height="22"><rect x="4" y="4" width="16" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  };
  const groupSel = h('select.field.res-group', ...RESOLUTIONS.map((gr) => h('option', { value: gr.group }, gr.group)), h('option', { value: 'Custom' }, 'Custom'));
  const wInp = h('input.res-num', { type: 'number', step: 64, min: 64, max: 2048, value: g.width, 'aria-label': 'Width' });
  const hInp = h('input.res-num', { type: 'number', step: 64, min: 64, max: 2048, value: g.height, 'aria-label': 'Height' });
  const pill = h('div.res-pill', wInp, h('span.muted', '×'), hInp);
  const shapeBtns = ['Landscape', 'Portrait', 'Square'].map((shape) => {
    const b = h('button.res-shape', { type: 'button', title: shape, html: SHAPE_ICON[shape] });
    b.addEventListener('click', () => pickShape(shape));
    b.dataset.shape = shape;
    return b;
  });
  const shapeSeg = h('div.res-shapes', ...shapeBtns);
  const resCard = h('div.res-card',
    h('div.row', h('b.res-title', 'Resolution'), h('span.grow'), pill),
    h('div.row', groupSel, shapeSeg));
  const shapeOf = (w, hh) => (w > hh ? 'Landscape' : w < hh ? 'Portrait' : 'Square');
  function findPreset(w, hh) {
    for (const gr of RESOLUTIONS) for (const [lbl, pw, ph] of gr.items) if (pw === w && ph === hh) return { group: gr.group, shape: lbl };
    return null;
  }
  function pickShape(shape) {
    const grp = RESOLUTIONS.find((x) => x.group === groupSel.value);
    if (grp) {
      const it = grp.items.find(([lbl]) => lbl === shape);
      if (it) setGen({ width: it[1], height: it[2], resGroup: grp.group });
      return;
    }
    // custom: flip orientation of the current size
    const { width: w, height: hh } = state.gen;
    if ((shape === 'Landscape' && w < hh) || (shape === 'Portrait' && w > hh)) setGen({ width: hh, height: w });
  }
  groupSel.addEventListener('change', () => {
    const grp = RESOLUTIONS.find((x) => x.group === groupSel.value);
    if (!grp) { setGen({ resGroup: 'Custom' }); syncRes(); wInp.focus(); return; }
    const want = shapeOf(state.gen.width, state.gen.height);
    const it = grp.items.find(([lbl]) => lbl === want) || grp.items.find(([lbl]) => lbl === 'Portrait');
    setGen({ width: it[1], height: it[2], resGroup: grp.group });
  });
  const applyWH = () => {
    let w = snap64(+wInp.value || 832), hh = snap64(+hInp.value || 1216);
    if (w * hh > MAX_PIXELS) { toast('That is above NovelAI\'s 3.1 MP limit.'); const k = Math.sqrt(MAX_PIXELS / (w * hh)); w = snap64(w * k - 32); hh = snap64(hh * k - 32); }
    const p = findPreset(w, hh);
    setGen({ width: w, height: hh, resGroup: p ? p.group : 'Custom' });
  };
  for (const inp of [wInp, hInp]) {
    inp.addEventListener('change', applyWH);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
  }
  function syncRes() {
    const { width: w, height: hh } = state.gen;
    const p = findPreset(w, hh);
    const group = state.gen.resGroup === 'Custom' || !p ? 'Custom' : p.group;
    groupSel.value = group;
    wInp.value = w; hInp.value = hh;
    const cur = shapeOf(w, hh);
    const grp = RESOLUTIONS.find((x) => x.group === group);
    for (const b of shapeBtns) {
      b.classList.toggle('on', b.dataset.shape === cur);
      b.disabled = grp ? !grp.items.some(([lbl]) => lbl === b.dataset.shape) : b.dataset.shape === 'Square';
    }
    const free = w * hh <= 1048576;
    pill.title = `${(w * hh / 1e6).toFixed(2)} MP${free ? ' · free size on Opus' : ' · above the free size'}`;
    pill.classList.toggle('paid', !free);
  }

  // ---------------------------------------------------------- base image (img2img / inpaint)
  const baseCard = h('div.card.col.hidden');
  function renderBase() {
    clear(baseCard);
    baseCard.classList.toggle('hidden', !gen.base.canvas || !!canvas);
    if (!gen.base.canvas) return;
    const thumb = h('canvas', { style: { width: '88px', borderRadius: '6px', flex: 'none', background: '#0003' } });
    const tw = 176, th = Math.round(tw * gen.base.canvas.height / gen.base.canvas.width);
    thumb.width = tw; thumb.height = th;
    const tx = thumb.getContext('2d');
    tx.drawImage(gen.base.canvas, 0, 0, tw, th);
    const hasMask = gen.maskHasContent(gen.base.mask);
    if (hasMask) { tx.globalAlpha = 0.5; tx.drawImage(gen.base.mask, 0, 0, tw, th); }
    const bw = gen.base.canvas.width, bh = gen.base.canvas.height;
    const big = needsStitch(bw, bh);
    let stitchBox = null;
    if (big) {
      const plan = gen.sidebarPlan();
      const sh = shrunkSize(bw, bh);
      stitchBox = h('div.col.stitch-note',
        switchEl('🧵 Re-Stitcher', !!state.gen.i2i.restitch, (v) => { state.gen.i2i.restitch = v; setGen({ i2i: state.gen.i2i }, 'self'); renderBase(); updateCost(); },
          'Keep the full size: send the biggest full-resolution part NovelAI accepts and stitch the result back into the rest'),
        h('p.small' + (plan ? '.muted' : '.warn-text'), plan
          ? (plan.fallback ? `The mask is too big for one full-size window: the area around it goes as ${plan.gw}×${plan.gh}, the rest stays sharp.`
            : `Sends a ${plan.gw}×${plan.gh} window at full resolution${hasMask ? ' over the mask' : ' from the middle'}; the result is stitched back into the full ${bw}×${bh} image. Open 🎨 Edit to move the window.`)
          : `⚠ ${bw}×${bh} is too big for NovelAI: it gets a shrunken ${sh.w}×${sh.h} copy and the result comes back that small.`));
    }
    baseCard.append(
      h('div.row', h('span.label', hasMask ? 'Inpaint' : 'Image2Image'), h('span.grow'),
        h('span.small.muted', big ? `${bw}×${bh}` : `${snap64(bw)}×${snap64(bh)}`)),
      h('div.row', { style: { alignItems: 'flex-start' } }, thumb, h('div.col.grow',
        strengthSlider(hasMask, state.gen.i2i, () => { setGen({ i2i: state.gen.i2i }, 'self'); updateCost(); }),
        hasMask ? switchEl('Color correct', state.gen.i2i.colorCorrect, (v) => { state.gen.i2i.colorCorrect = v; setGen({ i2i: state.gen.i2i }, 'self'); })
          : slider('Noise', 0, 0.99, 0.01, state.gen.i2i.noise, (v) => { state.gen.i2i.noise = v; setGen({ i2i: state.gen.i2i }, 'self'); }))),
      stitchBox,
      h('div.row', h('button.btn.small', { on: { click: () => openEditor({ canvas: gen.base.canvas, mask: gen.base.mask, sourceId: gen.base.sourceId, meta: gen.base.meta, area: big && state.gen.i2i.restitch ? { mode: 'stitch', rect: null } : null }) } }, '🎨 Edit / paint mask'),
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
    const medium = m.effort && state.gen.effort === 'medium' && !gen.effortForcedHigh();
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
    if (canvas) { const c = canvas.costInfo(); genBtn.firstChild.textContent = c.label; costEl.textContent = c.cost; return; }
    const est = gen.costEstimate();
    const mode = gen.base.canvas ? (gen.maskHasContent(gen.base.mask) ? 'Inpaint' : 'Img2Img') : '';
    genBtn.firstChild.textContent = mode ? `✨ ${mode}` : '✨ Generate';
    costEl.textContent = gen.costLabel(est, 'uses V5 allowance');
  }
  async function runGenerate() {
    if (gen.isRunning()) return;
    if (canvas) { if (innerWidth <= 900) document.body.classList.remove('sb-open'); canvas.generate(); return; }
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
    const medium = m.effort && state.gen.effort === 'medium' && !gen.effortForcedHigh();
    ucPresetSel.disabled = medium;
    syncEffortNote();
    secVibes.classList.toggle('dim', !m.caps.vibeTransfer);
  }

  const canvasSlot = h('div.col.hidden');
  const body = h('div.sb-body',
    h('div.col', h('div.row', h('span.label', 'Model'), h('span.grow'), usageRing, effortRow), modelSel, capsHint),
    promptCard, resCard, baseCard, canvasSlot, secChars, secVibes, secRefs, secSettings);
  const toolBody = h('div.sb-body.sb-tool.hidden');
  // phones: the canvas top bar is covered by the sidebar, so the prompt ⇄ tool switch is repeated here
  root.append(head, body, toolBody, foot);

  // ---------------------------------------------------------- canvas mode
  // The canvas editor shows this sidebar instead of a panel of its own: the prompt tab is the usual
  // sidebar with the canvas card (strength, area) in place of resolution / base image; the tool tab
  // holds the options of the selected canvas tool.
  let canvas = null;
  function setTab(t) {
    sidebarCanvas.tab = t;
    body.classList.toggle('hidden', !!canvas && t === 'tool');
    toolBody.classList.toggle('hidden', !canvas || t !== 'tool');
    canvasTabs.set(t);
    events.emit('sidebarTab', t);
  }
  Object.assign(sidebarCanvas, {
    enter(hooks) {
      canvas = hooks; sidebarCanvas.active = true;
      document.body.classList.add('canvas-mode');
      clear(canvasSlot); canvasSlot.append(hooks.card); canvasSlot.classList.remove('hidden');
      clear(toolBody); toolBody.append(hooks.toolPanel);
      resCard.classList.add('hidden'); baseCard.classList.add('hidden');
      setTab(sidebarCanvas.tab || 'prompt');
      updateCost();
    },
    exit() {
      canvas = null; sidebarCanvas.active = false;
      document.body.classList.remove('canvas-mode');
      canvasSlot.classList.add('hidden'); clear(canvasSlot);
      resCard.classList.remove('hidden'); renderBase();
      setTab('prompt');
      updateCost();
    },
    setTab,
    /** Name the tool tab after the selected tool ("🖌️ Brush options"). */
    setToolLabel(label) { tabOpts[1][1] = label; canvasTabs.set(sidebarCanvas.tab); },
    refresh: () => updateCost(),
  });

  // ---------------------------------------------------------- wiring
  syncModel(); syncRes(); renderSettings(); renderBase(); updateCost(); syncUsage(); syncTextNote(); syncStyles();
  events.on('chunks', syncStyles);
  events.on('gen', (p, src) => {
    if (p.modelKey || p.effort) { syncModel(); renderSettings(); syncUsage(); syncStyles(); }
    if (p.refs) { const was = !effortNote.classList.contains('hidden'); syncEffortNote(); if (was !== gen.effortForcedHigh()) { syncModel(); renderSettings(); } }
    if (p.styles) syncStyles();
    if (p.width || p.height || p.resGroup) syncRes();
    if (p.reload) {
      pPrompt.setValue(state.gen.prompt); pUc.setValue(state.gen.uc); qualitySw.input.checked = state.gen.quality;
      syncModel(); syncRes(); renderSettings();
    }
    if (src !== 'self' && (p.steps != null || p.scale != null || p.seed != null || p.sampler)) renderSettings();
    if (p.quality != null) qualitySw.input.checked = state.gen.quality;
    if (p.furry != null || p.reload) furrySw.input.checked = !!state.gen.furry;
    if (p.prompt != null || p.reload) syncTextNote();
    updateCost();
  });
  events.on('settings', (p) => { if (p.showCurated != null) syncModel(); if (p.v5InpaintIgnoreRefs != null) { syncEffortNote(); syncModel(); updateCost(); } });
  events.on('base', () => { renderBase(); syncEffortNote(); updateCost(); });
  events.on('subscription', () => { updateCost(); syncUsage(); });
  events.on('inpaintContext', () => { syncEffortNote(); syncModel(); renderSettings(); updateCost(); });
  events.on('running', (on) => {
    genBtn.disabled = on; cancelBtn.classList.toggle('hidden', !on); progress.classList.toggle('hidden', !on);
  });
  events.on('generate', runGenerate);
  return { prompt: pPrompt, uc: pUc };
}
