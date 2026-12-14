// Vibe Transfer (two-column grid with ± buttons, from the "Vibe Transfer two-column grid" userscript)
// and Precise Reference.

import { h, clear, clamp, pickFiles, toast, promptDialog, uid } from '../util.js';
import { state, events, touchGen } from '../state.js';
import { modelByKey } from '../api/models.js';
import { addAsset, getAsset } from '../generate.js';
import * as db from '../db.js';
import { dropZone, slider, select, switchEl } from './widgets.js';

const urlCache = new Map();
async function thumbUrl(assetId) {
  if (urlCache.has(assetId)) return urlCache.get(assetId);
  const a = await getAsset(assetId);
  const u = a ? URL.createObjectURL(a.thumb || a.blob) : '';
  urlCache.set(assetId, u);
  return u;
}

async function filesFromDrop(files, historyId) {
  if (historyId) { const r = await db.get('images', historyId); return r ? [r.blob] : []; }
  return files || [];
}

// ------------------------------------------------------------------ vibe transfer

export function vibesPanel(sectionEl) {
  const root = h('div.col');
  const note = h('div.small.muted');
  const grid = h('div.vgrid');
  const drop = h('div.drop-hint', { on: { click: async () => add(await pickFiles('image/*', true)) } }, 'Drop images here or click to add vibes');
  dropZone(drop, async (files, hid) => add(await filesFromDrop(files, hid)));
  root.append(note, grid, drop);

  async function add(blobs) {
    for (const b of blobs) {
      const a = await addAsset(b, 'vibe');
      state.gen.vibes.push({ id: uid(), assetId: a.id, name: (b.name || 'Vibe').replace(/\.[^.]+$/, '').slice(0, 40), strength: 0.6, info: 1, enabled: true });
    }
    touchGen('vibes'); render();
  }

  function stepRow(label, v, key, min, max) {
    const inp = h('input.field', { type: 'number', step: 0.01, min, max, value: v[key].toFixed(2) });
    const set = (val) => { v[key] = +clamp(val, min, max).toFixed(2); inp.value = v[key].toFixed(2); touchGen('vibes'); };
    inp.addEventListener('change', () => set(+inp.value));
    const btn = (sym, d) => h('button', { type: 'button', title: `${d > 0 ? '+' : '−'}0.05 (Shift: 0.01)`, on: { click: (e) => set(v[key] + d * (e.shiftKey ? 0.01 : 0.05)) } }, sym);
    return h('div.vrow', h('span.muted', label), btn('−', -1), inp, btn('+', 1));
  }

  function render() {
    const model = modelByKey(state.gen.modelKey);
    const refsOn = state.gen.refs.some((r) => r.enabled) && model.caps.characterReference;
    note.textContent = !model.caps.vibeTransfer
      ? `${model.short} has no Vibe Transfer. Your vibes are kept and used again on V4.5 / V4.`
      : refsOn ? 'Precise Reference is active, so vibes are not sent (NovelAI does not allow both).' : '';
    note.classList.toggle('hidden', !note.textContent);
    clear(grid);
    for (const v of state.gen.vibes) {
      const img = h('img', { alt: '' });
      thumbUrl(v.assetId).then((u) => { img.src = u; });
      const toggle = h('button.vtoggle' + (v.enabled ? '.on' : ''), { title: v.enabled ? 'Active' : 'Inactive', on: { click: () => { v.enabled = !v.enabled; touchGen('vibes'); render(); } } });
      const name = h('div.vname', { title: 'Double-click to rename' }, v.name || 'Vibe');
      name.addEventListener('dblclick', async () => { const n = await promptDialog('Vibe name', v.name); if (n != null) { v.name = n; touchGen('vibes'); render(); } });
      grid.append(h('div.vcard' + (v.enabled ? '' : '.off'),
        name, img,
        stepRow('Info', v, 'info', 0.01, 1),
        stepRow('Str', v, 'strength', -1, 1),
        h('div.vtop', h('button.icon-btn.sm', { title: 'Remove', on: { click: () => { state.gen.vibes = state.gen.vibes.filter((x) => x !== v); touchGen('vibes'); render(); } } }, '✕'), toggle)));
    }
    sectionEl.setCount?.(state.gen.vibes.filter((v) => v.enabled).length || '');
  }
  events.on('gen', (p) => { if (p.modelKey || p.refs || p.reload) render(); });
  events.on('addVibeBlob', (b) => { add([b]); sectionEl.classList.remove('closed'); });
  render();
  return root;
}

// ------------------------------------------------------------------ precise reference

const TYPES = [['character', 'Character'], ['style', 'Style'], ['character&style', 'Character & Style'], ['costume', 'Outfit (V5)']];

export function refsPanel(sectionEl) {
  const root = h('div.col');
  const note = h('div.small.muted');
  const list = h('div.col');
  const drop = h('div.drop-hint', { on: { click: async () => add(await pickFiles('image/*', true)) } }, 'Drop an image here or click to add a Precise Reference');
  dropZone(drop, async (files, hid) => add(await filesFromDrop(files, hid)));
  root.append(note, list, drop);

  async function add(blobs) {
    for (const b of blobs) {
      const a = await addAsset(b, 'ref');
      state.gen.refs.push({ id: uid(), assetId: a.id, type: 'character', strength: 0.6, fidelity: 1, preferOutfit: null, enabled: true });
    }
    touchGen('refs'); render();
  }

  function render() {
    const model = modelByKey(state.gen.modelKey);
    const v5 = model.caps.preciseReferenceV5;
    note.textContent = !model.caps.characterReference
      ? `${model.short} has no Precise Reference. Your references are kept for V4.5 / V5.`
      : 'Each Precise Reference costs 5 Anlas per image.';
    clear(list);
    for (const r of state.gen.refs) {
      const img = h('img', { alt: '', style: { width: '72px', height: '72px', objectFit: 'cover', borderRadius: '6px', flex: 'none' } });
      thumbUrl(r.assetId).then((u) => { img.src = u; });
      const types = TYPES.filter(([t]) => v5 || t !== 'costume');
      const typeSel = select(types, r.type, (t) => { r.type = t; r.preferOutfit = null; touchGen('refs'); render(); }, '.field');
      const strength = slider('Strength', 0, v5 ? 5 : 1, 0.05, r.strength, (val) => { r.strength = val; touchGen('refs'); });
      const fid = !v5 ? slider('Fidelity', 0, 1, 0.05, r.fidelity ?? 1, (val) => { r.fidelity = val; touchGen('refs'); }) : null;
      const outfit = v5 && (r.type === 'character' || r.type === 'character&style')
        ? switchEl('Prefer same outfit', r.preferOutfit ?? (r.type === 'character&style'), (on) => { r.preferOutfit = on; touchGen('refs'); }) : null;
      list.append(h('div.char' + (r.enabled ? '' : '.off'),
        h('div.char-head', img, h('div.col.grow', h('div.row', typeSel,
          h('button.vtoggle' + (r.enabled ? '.on' : ''), { title: 'Active', on: { click: () => { r.enabled = !r.enabled; touchGen('refs'); render(); events.emit('gen', { refs: true }); } } }),
          h('button.icon-btn.sm', { title: 'Remove', on: { click: () => { state.gen.refs = state.gen.refs.filter((x) => x !== r); touchGen('refs'); render(); } } }, '✕')),
        strength, fid, outfit))));
    }
    sectionEl.setCount?.(state.gen.refs.filter((x) => x.enabled).length || '');
  }
  events.on('gen', (p) => { if (p.modelKey || p.reload) render(); });
  events.on('addRefBlob', (b) => { add([b]); sectionEl.classList.remove('closed'); });
  render();
  return root;
}
