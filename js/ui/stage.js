// Centre stage (image viewer + actions) and the history column.

import { downloadTagged, canBrowse as canBrowseAtelier, openAtelierPicker } from '../atelier.js';
import { h, clear, toast, popupMenu, modal, downloadBlob, blobToCanvas, canvasToBlob, confirmDialog, pickFiles, bus, clamp, isTyping } from '../util.js';
import { state, events, setGen, setSettings } from '../state.js';
import * as db from '../db.js';
import * as gen from '../generate.js';
import { modelByKey, visibleModels, estimateAnlas, estimateToolAnlas } from '../api/models.js';
import { openEditor, openProjectFile } from '../editor/editor.js';
import { openExtend } from '../editor/extend.js';
import { slider, seg, select } from './widgets.js';
import { openSettings } from './settings.js';
import { setThumbSource } from './chunks.js';
import { importVibeFiles, isVibeFile } from './references.js';
import { buildPositionsView } from './positions.js';

let current = null;          // history record being shown
let records = [];            // history list (newest first, without full blobs revoked)
const urls = new Map();      // id -> thumb object URL
let favOnly = false;

const kindLabel = (k) => ({ generate: 'Text2Image', img2img: 'Img2Img', infill: 'Inpaint', enhance: 'Enhance', import: 'Imported', edit: 'Canvas edit' }[k] || (k?.startsWith('director:') ? 'Director: ' + k.slice(9) : k || ''));

// Small badges on history thumbnails telling how the image was made (plain text-to-image has none).
const ICON_PATHS = {
  // two arrows around a picture frame
  img2img: '<path d="M4 12a8 8 0 0 1 13.7-5.6M20 12a8 8 0 0 1-13.7 5.6"/><path d="M18 3v3.5h-3.5M6 21v-3.5h3.5"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
  // brush over a dashed (masked) square
  infill: '<path d="M3.5 9V5.5a2 2 0 0 1 2-2H9M15 3.5h3.5a2 2 0 0 1 2 2V9M3.5 15v3.5a2 2 0 0 0 2 2H9" stroke-dasharray="2.2 2.2"/><path d="M20.5 13.5 14 20l-2.5.5.5-2.5 6.5-6.5a1.4 1.4 0 0 1 2 2z"/>',
  // sparkles
  enhance: '<path d="M10 3.5l1.6 4.4 4.4 1.6-4.4 1.6L10 15.5l-1.6-4.4L4 9.5l4.4-1.6z"/><path d="M17.5 13.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z"/>',
  // arrow into a tray
  import: '<path d="M12 3.5v11M7.5 10l4.5 4.5 4.5-4.5"/><path d="M4 14.5v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  // magic wand
  director: '<path d="M4 20 15 9M13 7l4 4"/><path d="M18 3v3M16.5 4.5h3M7 4v2M6 5h2M19 15v2M18 16h2"/>',
  // pencil
  edit: '<path d="M15.5 4.5l4 4L9 19l-5 1 1-5z"/><path d="M13.5 6.5l4 4"/>',
};
function kindIcon(kind) {
  const k = kind?.startsWith('director:') ? 'director' : kind;
  if (!ICON_PATHS[k]) return null;
  const el = h('span.hist-kind', { title: kindLabel(kind) });
  el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[k]}</svg>`;
  return el;
}

export function buildStage(stageEl, historyEl) {
  // ---------------------------------------------------------- top bar
  const posTopBtn = h('button.btn.small', { title: 'Character positions: show every character on the image and drag them into place', on: { click: () => events.emit('positions', !positions?.open) } }, '📍 Positions');
  const anlas = h('span.anlas', { title: 'Anlas balance · click to refresh', on: { click: () => gen.refreshSubscription() } }, '…');
  const top = h('div.top-bar',
    h('button.btn.small.mobile-only', { on: { click: () => document.body.classList.add('sb-open') } }, '☰ Prompt'),
    h('button.btn.small.mobile-only', { on: { click: () => document.body.classList.toggle('hist-open') } }, '🕘 History'),
    anlas, h('span.grow'), posTopBtn);
  events.on('subscription', (s) => {
    if (!s) { anlas.textContent = state.settings.apiKey ? 'Anlas: ?' : 'No API key'; return; }
    if (s.error) { anlas.textContent = 'API key rejected'; return; }
    const battery = '';
    anlas.textContent = `${s.anlas.toLocaleString()} Anlas${s.isOpus ? ' · Opus' : ''}${battery}`;
  });

  // ---------------------------------------------------------- viewer
  const img = h('img', { alt: '', draggable: true });
  const info = h('div.info.hidden');
  const busy = h('div.busy.hidden');
  const empty = h('div.empty',
    h('h1', 'NAI Dreamweaver Studio'),
    h('p', 'Write a prompt on the left and press Generate (Ctrl+Enter).'),
    h('p.small', 'Drop a PNG here to import it with its settings, or into Vibe Transfer / Precise Reference to use it as a reference.'),
    h('p', h('button.btn.primary', { on: { click: openSettings } }, '🔑 Set your NovelAI API key')));
  const viewer = h('div.viewer', empty, img, info, busy);
  const positions = buildPositionsView(viewer, { getImage: () => current });
  const editorOpen = () => !document.getElementById('editor').hidden;
  events.on('positions', (on) => { if (!editorOpen()) positions.toggle(on); });
  events.on('positionsView', (on) => posTopBtn.classList.toggle('on', on));
  const syncPosBtn = () => posTopBtn.classList.toggle('hidden', !state.gen.characters.length);
  events.on('gen', (p) => { if (p.characters || p.reload) syncPosBtn(); });
  syncPosBtn();
  let zoom = 1, panX = 0, panY = 0;
  const applyZoom = () => { img.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`; };
  viewer.addEventListener('wheel', (e) => {
    if (!current) return;
    e.preventDefault();
    const r = img.getBoundingClientRect();
    const f = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nz = clamp(zoom * f, 0.2, 12);
    const cx = e.clientX - (r.left + r.width / 2), cy = e.clientY - (r.top + r.height / 2);
    panX -= cx * (nz / zoom - 1); panY -= cy * (nz / zoom - 1);
    zoom = nz; applyZoom();
  }, { passive: false });
  let drag = null;
  viewer.addEventListener('pointerdown', (e) => { if (zoom !== 1 && e.button !== 2) { drag = { x: e.clientX - panX, y: e.clientY - panY }; viewer.setPointerCapture(e.pointerId); } });
  viewer.addEventListener('pointermove', (e) => { if (drag) { panX = e.clientX - drag.x; panY = e.clientY - drag.y; applyZoom(); } });
  viewer.addEventListener('pointerup', () => { drag = null; });
  viewer.addEventListener('dblclick', () => { zoom = 1; panX = panY = 0; applyZoom(); });
  img.addEventListener('dragstart', (e) => { if (current) e.dataTransfer.setData('application/x-ndws-history', current.id); if (zoom !== 1) e.preventDefault(); });
  // NovelAI vibe files dropped anywhere in the app open the import picker
  document.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (e.defaultPrevented) return;
    e.preventDefault();   // never navigate away to a dropped file
    const vf = [...(e.dataTransfer?.files || [])].filter(isVibeFile);
    if (vf.length) importVibeFiles(vf);
  });
  // import by drop
  viewer.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  viewer.addEventListener('drop', async (e) => {
    const all = [...e.dataTransfer.files];
    const xcf = all.find((f) => /\.xcf$/i.test(f.name));
    if (xcf) { e.preventDefault(); openProjectFile(xcf); return; }   // a saved canvas project
    const vf = all.filter(isVibeFile);
    if (vf.length) { e.preventDefault(); importVibeFiles(vf); return; }   // NovelAI vibe files
    const files = all.filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    for (const f of files) { const r = await gen.importImage(f); show(r); }
  });

  // ---------------------------------------------------------- action bar
  const enhanceCost = h('span.btn-cost');
  const enhanceBtn = h('button.btn.primary', { title: 'Enhance (upscale)', on: { click: () => doEnhance() } }, '✨ Enhance', enhanceCost);
  const enhanceMore = h('button.btn', { title: 'Enhance settings', on: { click: () => openEnhanceSettings() } }, '▾');
  const favBtn = h('button.icon-btn', { title: 'Favourite (kept when history is trimmed)', on: { click: () => toggleFav() } }, '☆');
  const bar = h('div.stage-bar',
    h('div.group', enhanceBtn, enhanceMore),
    h('div.group',
      h('button.btn', { title: 'Use this image as the Image2Image base', on: { click: () => useAsBase() } }, '🖼️ Img2Img'),
      h('button.btn', { title: 'Open the canvas: paint, mask and inpaint together', on: { click: () => editCurrent() } }, '🎨 Canvas'),
      h('button.btn', { title: 'Extend or crop to a NovelAI size', on: { click: () => extendCurrent() } }, '⤢ Extend / crop'),
      h('button.btn', { title: 'Director Tools', on: { click: (e) => directorMenu(e.currentTarget) } }, '🎭 ▾')),
    h('div.group',
      h('button.icon-btn', { title: 'Reuse these settings (prompt, characters, sampler…; not the seed — use 🌱 for that)', on: { click: () => reuse(true) } }, '♻️'),
      h('button.icon-btn', { title: 'Copy seed into the seed field', on: { click: () => { if (current?.meta?.seed != null) { setGen({ seed: String(current.meta.seed) }); toast('Seed ' + current.meta.seed); } } } }, '🌱'),
      h('button.icon-btn', { title: 'More', on: { click: (e) => moreMenu(e.currentTarget) } }, '⋯')),
    h('div.group',
      favBtn,
      h('button.icon-btn', { title: 'Download PNG — with a status and projects for AI Atelier', on: { click: (e) => { const rec = current; if (rec) downloadTagged(gen.withSettings(rec.blob, rec.meta), gen.fileName(rec), { anchor: e.currentTarget, fav: rec.fav }).then((p) => { if (p) gen.markDownloaded(rec); }); } } }, '⬇️'),
      h('button.icon-btn', { title: 'Copy image to clipboard', on: { click: () => copyImage() } }, '⧉'),
      h('button.icon-btn', { title: 'Delete', on: { click: () => removeCurrent() } }, '🗑️')));
  stageEl.append(top, viewer, bar);

  function show(rec) {
    current = rec;
    if (img.src) URL.revokeObjectURL(img.src);
    zoom = 1; panX = panY = 0; applyZoom();
    empty.classList.toggle('hidden', !!rec);
    img.classList.toggle('hidden', !rec);
    info.classList.toggle('hidden', !rec);
    bar.classList.toggle('hidden', !rec);
    if (!rec) return;
    img.src = URL.createObjectURL(rec.blob);
    const m = rec.meta || {};
    info.textContent = [kindLabel(m.kind), `${rec.w}×${rec.h}`, m.modelKey ? modelByKey(m.modelKey).short + (m.effort === 'medium' ? ' Medium' : '') : ''].filter(Boolean).join(' · ');
    favBtn.textContent = rec.fav ? '★' : '☆';
    if (m.seed != null) window.__lastSeed = m.seed;
    historyList.querySelectorAll('.hist-item').forEach((n) => n.classList.toggle('sel', n.dataset.id === rec.id));
    historyList.querySelector(`[data-id="${rec.id}"]`)?.scrollIntoView({ block: 'nearest' });
    updateEnhanceTitle();
  }
  show(null);

  function updateEnhanceTitle() {
    if (!current) { enhanceCost.textContent = ''; return; }
    const plan = gen.enhancePlan(current.w, current.h);
    const medium = plan.model.effort && state.settings.enhance.effort === 'medium';
    const est = estimateAnlas({ width: plan.outW, height: plan.outH, steps: medium ? 14 : state.gen.steps || 23, medium, isOpus: !!gen.lastSubscription?.isOpus, strength: state.settings.enhance.strength, upscaledEnhance: plan.max, v5: plan.model.family === 'v5' });
    const v5Usage = plan.model.caps.opusUsageLimit && gen.lastSubscription?.isOpus && est.free;
    enhanceCost.textContent = v5Usage ? ' · V5 allowance' : est.total ? ` · ${est.total} Anlas` : ' · free';
    enhanceBtn.title = `Enhance with ${plan.model.short} ${medium ? 'Medium' : 'High'} · strength ${state.settings.enhance.strength} · noise ${state.settings.enhance.noise} · ${plan.max ? 'Max (always costs Anlas)' : state.settings.enhance.scale + '×'} → ${plan.outW}×${plan.outH} · ≈${est.total} Anlas (estimate)`;
  }

  async function doEnhance() {
    if (!current) return;
    const rec = await gen.enhance({ blob: current.blob }, current.meta?.imported || current.meta);
    if (rec) show(rec);
  }

  function openEnhanceSettings() {
    const e = state.settings.enhance;
    const body = h('div.col');
    const draw = () => {
      clear(body);
      const m = modelByKey(e.modelKey);
      body.append(
        h('p.small.muted', 'Defaults: V5 Full, High effort, strength 0.2, noise 0, Max upscale. These apply to every Enhance, whatever model made the image.'),
        h('div.row', h('span.label', 'Model'), select(visibleModels(state.settings.showCurated).map((x) => [x.key, x.label]), e.modelKey, (v) => { e.modelKey = v; if (!modelByKey(v).caps.maxEnhance && e.scale === 'max') e.scale = '1.5'; save(); draw(); })),
        m.effort ? h('div.row', h('span.label', 'Effort'), seg([['medium', 'Medium'], ['high', 'High']], e.effort, (v) => { e.effort = v; save(); })) : null,
        slider('Strength', 0.01, 0.99, 0.01, e.strength, (v) => { e.strength = v; save(); }),
        slider('Noise', 0, 0.99, 0.01, e.noise, (v) => { e.noise = v; save(); }),
        h('div.row', h('span.label', 'Upscale'), seg([...(m.caps.maxEnhance ? [['max', 'Max ✨']] : []), ['2', '2×'], ['1.5', '1.5×'], ['1', '1×']], String(e.scale), (v) => { e.scale = v; save(); })),
        h('div.row', h('button.btn.small', { on: { click: () => { Object.assign(e, { modelKey: 'v5', effort: 'high', strength: 0.2, noise: 0, scale: 'max' }); save(); draw(); } } }, 'Reset to defaults')));
    };
    const save = () => { setSettings({ enhance: e }); updateEnhanceTitle(); };
    draw();
    modal('Enhance settings', body);
  }

  async function currentCanvas() { return current ? blobToCanvas(current.blob) : null; }
  async function useAsBase() {
    if (!current) return;
    gen.setBase(await currentCanvas(), { sourceId: current.id, meta: current.meta });
    document.body.classList.add('sb-open');
    toast('Set as Image2Image base. Adjust strength in the sidebar, or paint a mask in the canvas.');
  }
  async function editCurrent() {
    if (!current) return;
    openEditor({ canvas: await currentCanvas(), sourceId: current.id, meta: current.meta });
  }
  async function extendCurrent() {
    if (!current) return;
    openExtend(await currentCanvas(), { sourceId: current.id, meta: current.meta });
  }

  function reuse(all) {
    if (!current) return;
    const m = current.meta?.kind === 'import' ? current.meta.imported : current.meta;
    if (!m || m.prompt == null) { toast('No settings stored with this image.'); return; }
    const patch = { prompt: m.prompt ?? '', uc: m.uc ?? '' };
    if (m.quality != null) patch.quality = m.quality;
    if (m.ucPreset) patch.ucPreset = m.ucPreset;
    if (m.furry != null) patch.furry = !!m.furry;
    if (m.qualityId) patch.qualityId = m.qualityId;
    if (all) {
      for (const k of ['steps', 'scale', 'sampler', 'noiseSchedule', 'cfgRescale', 'varietyPlus', 'modelKey', 'effort']) if (m[k] != null) patch[k] = m[k];
      // Medium effort runs at a fixed 14 steps: never carry that over as the Steps setting
      if (patch.effort === 'medium' || (m.steps === 14 && !m.effort && /v5|diffusion-5/i.test(String(m.model || '')))) delete patch.steps;
      // older upscales copied 14 steps from a Medium source although they ran on High: don't take that over
      if (current.meta?.kind === 'enhance' && m.steps === 14) delete patch.steps;
      if (m.width && m.height && current.meta.kind !== 'enhance') { patch.width = m.width; patch.height = m.height; }
      if (m.characters) patch.characters = m.characters.map((c) => ({ ...c }));
      if (m.characters && typeof m.useCoords === 'boolean') patch.useCoords = m.useCoords;   // AI's choice or manual, as it was made
      if (m.interactions) patch.interactions = m.interactions.map((i) => ({ ...i, sources: [...i.sources], targets: [...i.targets] }));
    }
    // quality tags / UC preset written out in the prompt → switch the preset on instead
    const found = gen.matchPresets(modelByKey(patch.modelKey || state.gen.modelKey), patch.prompt, patch.uc);
    const note = [];
    if (found.quality) { patch.prompt = found.prompt; patch.quality = true; patch.qualityId = found.qualityId; note.push('quality tags'); }
    if (found.furry) { patch.prompt = found.prompt; patch.furry = true; note.push('furry mode'); }
    if (found.ucPreset) { patch.uc = found.uc; patch.ucPreset = found.ucPreset; note.push('UC preset'); }
    else if (patch.ucPreset == null && m.ucPreset === undefined) patch.ucPreset = 'none';
    setGen(patch);
    events.emit('gen', { reload: true, characters: 'reload' });
    toast(note.length ? `Settings loaded · switched on: ${note.join(', ')}.` : 'Settings loaded.', { kind: 'ok' });
  }

  function directorMenu(anchor) {
    if (!current) return;
    const run = async (type, extra) => { const r = await gen.directorTool(current.blob, type, extra); if (r) show(r); };
    // price per tool (NovelAI's web-client formula; free on Opus up to 1 MP except background removal)
    const opus = !!gen.lastSubscription?.isOpus;
    const cost = (t) => { const a = estimateToolAnlas(t, current.w, current.h, opus); return a ? `  ·  ${a} Anlas` : '  ·  free'; };
    popupMenu(anchor, [
      { label: 'Remove background' + cost('bg-removal'), fn: () => run('bg-removal') },
      { label: 'Line art' + cost('lineart'), fn: () => run('lineart') },
      { label: 'Sketch' + cost('sketch'), fn: () => run('sketch') },
      { label: 'Colorize…' + cost('colorize'), fn: () => askPrompt('Colorize', true).then((r) => r && run('colorize', r)) },
      { label: 'Emotion…' + cost('emotion'), fn: () => askEmotion().then((r) => r && run('emotion', r)) },
      { label: 'Declutter' + cost('declutter'), fn: () => run('declutter') },
    ]);
  }
  function askPrompt(title, defry) {
    return new Promise((res) => {
      const inp = h('input.field', { placeholder: 'Optional prompt' });
      let d = 0;
      const m = modal(title, [inp, defry ? slider('Defry', 0, 5, 1, 0, (v) => { d = v; }) : null], {
        footer: [h('button.btn', { on: { click: () => { m.close(); res(null); } } }, 'Cancel'), h('button.btn.primary', { on: { click: () => { m.close(); res({ prompt: inp.value, defry: d }); } } }, 'Run')],
      });
    });
  }
  function askEmotion() {
    const E = ['neutral', 'happy', 'sad', 'angry', 'scared', 'surprised', 'tired', 'excited', 'nervous', 'thinking', 'confused', 'shy', 'disgusted', 'smug', 'bored', 'laughing', 'irritated', 'aroused', 'embarrassed', 'worried', 'love', 'determined', 'hurt', 'playful'];
    return new Promise((res) => {
      let em = 'happy', lvl = 0;
      const m = modal('Emotion', [h('div.row.wrap', E.map((x) => h('button.chip', { on: { click: (e) => { em = x; e.currentTarget.parentElement.querySelectorAll('.chip').forEach((c) => c.classList.remove('on')); e.currentTarget.classList.add('on'); } } }, x))),
        slider('Strength', 0, 5, 1, 0, (v) => { lvl = v; }, { title: 'Defry: 0 = strongest change' })], {
        footer: [h('button.btn', { on: { click: () => { m.close(); res(null); } } }, 'Cancel'), h('button.btn.primary', { on: { click: () => { m.close(); res({ prompt: `${em};;`, defry: lvl }); } } }, 'Run')],
      });
    });
  }

  function moreMenu(anchor) {
    if (!current) return;
    popupMenu(anchor, [
      { label: '♻️ Reuse prompt only', fn: () => reuse(false) },
      { label: '🧲 Add as Vibe Transfer', fn: () => events.emit('addVibeBlob', current.blob) },
      { label: '📌 Add as Precise Reference', fn: () => events.emit('addRefBlob', current.blob) },
      { label: '🔍 Show prompt / metadata', fn: () => showMeta() },
    ]);
  }
  function showMeta() {
    const m = current.meta || {};
    modal('Image details', h('pre.wiki-text', JSON.stringify({ ...m, characters: m.characters?.map(({ id, ...c }) => c) }, null, 2)), { wide: false });
  }
  async function copyImage() {
    if (!current) return;
    try {
      const png = current.blob.type === 'image/png' ? current.blob : await canvasToBlob(await blobToCanvas(current.blob));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      toast('Copied.', { kind: 'ok' });
    } catch { toast('Copying images is not allowed in this browser.'); }
  }
  async function toggleFav() {
    if (!current) return;
    current.fav = !current.fav;
    await db.put('images', current);
    favBtn.textContent = current.fav ? '★' : '☆';
    renderHistory();
  }
  async function removeCurrent() {
    if (!current) return;
    if (current.fav && !(await confirmDialog('Delete this favourite?', 'Delete', true))) return;
    const i = records.findIndex((r) => r.id === current.id);
    await db.del('images', current.id);
    records.splice(i, 1);
    URL.revokeObjectURL(urls.get(current.id)); urls.delete(current.id);
    renderHistory();
    show(records[Math.min(i, records.length - 1)] || null);
  }

  // ---------------------------------------------------------- history column
  const historyList = h('div.hist-list');
  const favFilter = h('button.icon-btn.sm', { title: 'Favourites only', on: { click: () => { favOnly = !favOnly; favFilter.classList.toggle('on', favOnly); renderHistory(); } } }, '★');
  historyEl.append(h('div.hist-head',
    h('span.label.grow', 'History'),
    favFilter,
    h('button.icon-btn.sm', { title: 'Import images (keeps NovelAI metadata), NovelAI vibe files (.naiv4vibe / .naiv4vibebundle) or a canvas project (.xcf)' + (canBrowseAtelier() ? ' — or pick them in AI Atelier' : ''), on: { click: (e) => {
      if (!canBrowseAtelier()) { importFiles(); return; }
      popupMenu(e.currentTarget, [
        { label: '📁 From files…', fn: importFiles },
        { label: '🗂️ From AI Atelier…', fn: importFromAtelier },
      ]);
    } } }, '⬆')), historyList);

  // AI Atelier's "Send to Dreamweaver": images waiting in its outbox arrive here as imports
  if (window.desktop?.atelier) {
    let busy = false;
    setInterval(async () => {
      if (busy) return; busy = true;
      try {
        const r = await window.desktop.atelier('GET', 'outbox?app=dreamweaver');
        if (r?.running && r.images?.length) {
          const { file } = await import('../atelier.js');
          let last = null, n = 0;
          for (const img of r.images) { try { last = await gen.importImage(await file(img)); n++; } catch (e) { toast(e.message); } }
          if (last) { show(last); toast(n === 1 ? `Received ${r.images[0].name} from AI Atelier.` : `Received ${n} images from AI Atelier.`); }
        }
      } catch { /* AI Atelier not running */ }
      busy = false;
    }, 2000);
  }
  async function importFiles() {
    const fs = await pickFiles('image/*,.xcf,.naiv4vibe,.naiv4vibebundle', true);
    const vf = fs.filter(isVibeFile);
    if (vf.length) importVibeFiles(vf);
    for (const f of fs) { if (/\.xcf$/i.test(f.name)) openProjectFile(f); else if (!isVibeFile(f)) show(await gen.importImage(f)); }
  }
  function importFromAtelier() {
    openAtelierPicker({
      onImport: async (files, imgs) => {
        let last = null;
        for (const [i, f] of files.entries()) {
          last = await gen.importImage(f);
          if (last) { last.meta.atelier = { id: imgs[i].id, path: imgs[i].path }; await gen.markDownloaded(last); }   // it's a file on disk already: 💾
        }
        if (last) show(last);
        toast(files.length > 1 ? `${files.length} images imported from AI Atelier.` : `Imported ${files[0].name}.`, { kind: 'ok' });
      },
    });
  }

  function thumb(rec) {
    if (!urls.has(rec.id)) urls.set(rec.id, URL.createObjectURL(rec.thumb || rec.blob));
    const el = h('div.hist-item' + (current?.id === rec.id ? '.sel' : ''), { dataset: { id: rec.id }, draggable: true, title: kindLabel(rec.meta?.kind) },
      h('img', { src: urls.get(rec.id), alt: '', loading: 'lazy', style: { aspectRatio: `${rec.w}/${rec.h}` } }), kindIcon(rec.meta?.kind), rec.fav ? h('span.fav', '★') : null,
      rec.downloaded ? h('span.hist-saved', { title: 'Downloaded ' + new Date(rec.downloaded).toLocaleString() }, '💾') : null);
    el.addEventListener('click', () => { show(rec); document.body.classList.remove('hist-open'); });
    el.addEventListener('dragstart', (e) => e.dataTransfer.setData('application/x-ndws-history', rec.id));
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault(); show(rec);
      popupMenu({ x: e.clientX, y: e.clientY }, [
        { label: '✨ Enhance', fn: doEnhance },
        { label: '🖼️ Use as Img2Img', fn: useAsBase },
        { label: '🎨 Open in canvas', fn: editCurrent },
        { label: '⤢ Extend / crop canvas', fn: extendCurrent },
        { label: '♻️ Reuse settings', fn: () => reuse(true) },
        { label: '⬇️ Download…', fn: () => downloadTagged(gen.withSettings(rec.blob, rec.meta), gen.fileName(rec), { anchor: el, fav: rec.fav }).then((p) => { if (p) gen.markDownloaded(rec); }) },
        { sep: true },
        { label: '🗑️ Delete', danger: true, fn: removeCurrent },
      ]);
    });
    return el;
  }
  function renderHistory() {
    clear(historyList);
    const list = favOnly ? records.filter((r) => r.fav) : records;
    for (const r of list) historyList.append(thumb(r));
    if (!list.length) historyList.append(h('div.small.muted', { style: { padding: '8px', textAlign: 'center' } }, favOnly ? 'No favourites yet.' : 'Your images appear here.'));
  }
  db.listByCreated('images', state.settings.historyLimit || 1500).then((list) => { records = list; renderHistory(); if (list[0]) show(list[0]); });
  // a new image only adds its own thumbnail (rebuilding the whole column each time costs a lot with a long history)
  bus.on('history:add', (rec) => {
    records.unshift(rec);
    if (favOnly && !rec.fav) return;
    historyList.querySelector(':scope > .small.muted')?.remove();
    historyList.prepend(thumb(rec));
  });
  bus.on('history:changed', (rec) => {
    const el = historyList.querySelector(`[data-id="${rec.id}"]`);
    if (el) el.replaceWith(thumb(rec));
  });
  bus.on('history:removed', (ids) => {
    const gone = new Set(ids);
    records = records.filter((r) => !gone.has(r.id));
    for (const id of gone) {
      historyList.querySelector(`[data-id="${id}"]`)?.remove();
      if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); }
    }
    if (current && gone.has(current.id)) show(records[0] || null);
    if (!historyList.children.length) renderHistory();
  });
  events.on('show', (rec) => show(rec));
  events.on('running', (on) => busy.classList.toggle('hidden', !on));
  events.on('settings', (p) => { if (p.enhance) updateEnhanceTitle(); });
  events.on('subscription', () => updateEnhanceTitle());
  events.on('subscription', updateEnhanceTitle);

  // keyboard: ←/→ browse history
  document.addEventListener('keydown', (e) => {
    if (isTyping() || !document.getElementById('editor').hidden || document.querySelector('.modal-wrap')) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const list = favOnly ? records.filter((r) => r.fav) : records;
      const i = list.findIndex((r) => r.id === current?.id);
      const n = list[clamp(i + (e.key === 'ArrowRight' ? 1 : -1), 0, list.length - 1)];
      if (n) show(n);
    }
  });

  setThumbSource(async () => current?.blob || null);
  return { show, get current() { return current; } };
}
