// Vibe Transfer (two-column grid with ± buttons, from the "Vibe Transfer two-column grid" userscript)
// and Precise Reference.

import { h, clear, clamp, pickFiles, toast, promptDialog, uid, modal, popupMenu, confirmDialog, base64ToBlob } from '../util.js';
import { state, events, touchGen } from '../state.js';
import { modelByKey } from '../api/models.js';
import { addAsset, getAsset, inpaintingNow } from '../generate.js';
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

// ------------------------------------------------------------------ saved presets (library)
// Saved vibes keep their cached encodings, so loading one again costs no Anlas.

const libKey = (kind) => 'library:' + kind;
export async function libList(kind) { return (await db.kvGet(libKey(kind), [])) || []; }
async function libSave(kind, arr) { await db.kvSet(libKey(kind), arr); events.emit('library', kind); }
const VIBE_FIELDS = ['strength', 'info'], REF_FIELDS = ['type', 'strength', 'fidelity', 'preferOutfit'];

async function savePreset(kind, item, suggested) {
  const name = await promptDialog(kind === 'vibe' ? 'Save vibe as preset' : 'Save reference as preset', suggested || '');
  if (name == null) return;
  const arr = await libList(kind);
  const fields = kind === 'vibe' ? VIBE_FIELDS : REF_FIELDS;
  arr.unshift({ id: uid(), name: name.trim() || 'Preset', assetId: item.assetId, labels: [], created: Date.now(), ...Object.fromEntries(fields.map((f) => [f, item[f]])) });
  await libSave(kind, arr);
  toast('Saved to the library.', { kind: 'ok' });
}

/** Library dialog: pick saved presets to add. */
export async function openLibrary(kind) {
  const isVibe = kind === 'vibe';
  const search = h('input.field', { placeholder: 'Search by name or label…' });
  const grid = h('div.lib-grid');
  const draw = async () => {
    const arr = await libList(kind);
    const q = search.value.trim().toLowerCase();
    clear(grid);
    const items = arr.filter((p) => !q || p.name.toLowerCase().includes(q) || p.labels?.some((l) => l.toLowerCase().includes(q)));
    if (!items.length) grid.append(h('p.muted', { style: { gridColumn: '1 / -1' } }, arr.length ? 'No matches.' : `No saved ${isVibe ? 'vibes' : 'references'} yet. Use ☆ on a ${isVibe ? 'vibe' : 'reference'} to save it here.`));
    for (const p of items) {
      const img = h('img', { alt: '' });
      thumbUrl(p.assetId).then((u) => { img.src = u; });
      const meta = isVibe ? `Info ${(+p.info).toFixed(2)} · Str ${(+p.strength).toFixed(2)}` : `${({ character: 'Character', style: 'Style', 'character&style': 'Character & Style', costume: 'Outfit' })[p.type] || p.type} · ${(+p.strength).toFixed(2)}`;
      const card = h('div.lib-card', img,
        h('div.lib-name', p.name), h('div.small.muted', meta),
        p.labels?.length ? h('div.lib-labels', p.labels.map((l) => h('span.chip', l))) : null,
        h('div.row', h('button.btn.small.primary', { on: { click: () => { addFromPreset(kind, p); toast(`Added “${p.name}”.`, { kind: 'ok', ms: 1400 }); } } }, '＋ Add'),
          h('span.grow'),
          h('button.icon-btn.sm', {
            title: 'More', on: {
              click: (e) => popupMenu(e.currentTarget, [
                { label: 'Rename', fn: async () => { const n = await promptDialog('Name', p.name); if (n) { p.name = n; await libSave(kind, arr); draw(); } } },
                { label: 'Labels…', fn: async () => { const n = await promptDialog('Labels (comma separated)', (p.labels || []).join(', ')); if (n != null) { p.labels = n.split(',').map((x) => x.trim()).filter(Boolean); await libSave(kind, arr); draw(); } } },
                { label: 'Delete', danger: true, fn: async () => { if (await confirmDialog(`Delete preset “${p.name}”?`, 'Delete', true)) { await libSave(kind, arr.filter((x) => x !== p)); draw(); } } },
              ]),
            },
          }, '⋯')));
      grid.append(card);
    }
  };
  search.addEventListener('input', draw);
  modal(isVibe ? 'Vibe library' : 'Precise Reference library', [h('div.row', search,
    h('button.btn.small', { title: 'Save every current item that is not saved yet', on: { click: async () => {
      const arr = await libList(kind);
      const cur = isVibe ? state.gen.vibes : state.gen.refs;
      let n = 0;
      for (const it of cur) if (!arr.some((p) => p.assetId === it.assetId)) { arr.unshift({ id: uid(), name: it.name || (isVibe ? 'Vibe' : 'Reference'), assetId: it.assetId, labels: [], created: Date.now(), ...Object.fromEntries((isVibe ? VIBE_FIELDS : REF_FIELDS).map((f) => [f, it[f]])) }); n++; }
      await libSave(kind, arr); draw(); toast(`Saved ${n} item(s).`);
    } } }, '☆ Save all current')), grid], { wide: true });
  draw();
}

function addFromPreset(kind, p) {
  if (kind === 'vibe') state.gen.vibes.push({ id: uid(), assetId: p.assetId, name: p.name, strength: p.strength ?? 0.6, info: p.info ?? 1, enabled: true });
  else state.gen.refs.push({ id: uid(), assetId: p.assetId, name: p.name, type: p.type || 'character', strength: p.strength ?? 0.6, fidelity: p.fidelity ?? 1, preferOutfit: p.preferOutfit ?? null, enabled: true });
  touchGen(kind === 'vibe' ? 'vibes' : 'refs');
  events.emit('gen', { reload: true });
}

async function filesFromDrop(files, historyId) {
  if (historyId) { const r = await db.get('images', historyId); return r ? [r.blob] : []; }
  return files || [];
}

// ------------------------------------------------------------------ NovelAI vibe files (.naiv4vibe / .naiv4vibebundle)
// Exported from NovelAI's site. Each vibe carries its image plus the encodings NovelAI already made
// (per model and Information Extracted value), which are kept so using them costs no Anlas.

export const isVibeFile = (f) => /\.naiv4vibe(bundle)?$/i.test(f?.name || '');
// NovelAI's encoding keys → model ids
const ENC_MODEL = {
  'v4full': 'nai-diffusion-4-full', 'v4curated': 'nai-diffusion-4-curated-preview',
  'v4-5full': 'nai-diffusion-4-5-full', 'v4-5curated': 'nai-diffusion-4-5-curated',
  'v5full': 'nai-diffusion-5-full', 'v5curated': 'nai-diffusion-5-curated',
};
const encModel = (k) => ENC_MODEL[k] || (/^v[\d-]+(full|curated)$/.test(k) ? `nai-diffusion-${k.replace(/(full|curated)$/, '').slice(1)}-${k.endsWith('curated') ? 'curated' : 'full'}` : null);

async function parseVibeFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { throw new Error(`${file.name} is not a NovelAI vibe file.`); }
  const list = data.identifier === 'novelai-vibe-transfer-bundle' ? data.vibes || [] : data.identifier === 'novelai-vibe-transfer' ? [data] : null;
  if (!list) throw new Error(`${file.name} is not a NovelAI vibe file.`);
  return list.map((v) => {
    const encodings = {}, infos = new Set();
    for (const [k, byHash] of Object.entries(v.encodings || {})) {
      const mid = encModel(k);
      if (!mid) continue;
      for (const e of Object.values(byHash || {})) {
        const ie = +(e?.params?.information_extracted ?? 1);
        if (e?.encoding) { encodings[`${mid}:${ie.toFixed(2)}`] = e.encoding; infos.add(ie); }
      }
    }
    const imp = v.importInfo || {};
    let info = imp.information_extracted != null ? +imp.information_extracted : infos.size ? [...infos][0] : 1;
    // Prefer an Information Extracted value NovelAI already encoded for the selected model (free to use)
    const mid = modelByKey(state.gen.modelKey).id;
    const ready = Object.keys(encodings).filter((k) => k.startsWith(mid + ':')).map((k) => +k.split(':').pop());
    if (ready.length && !ready.some((x) => Math.abs(x - info) < 0.005)) info = ready.reduce((a, b) => (Math.abs(b - info) < Math.abs(a - info) ? b : a));
    const image = v.image ? (String(v.image).startsWith('data:') ? v.image : 'data:image/png;base64,' + v.image) : v.thumbnail || null;
    return { name: (v.name || file.name.replace(/\.[^.]+$/, '')).slice(0, 60), image, thumb: v.thumbnail || image, encodings,
      strength: clamp(imp.strength != null ? +imp.strength : 0.6, -1, 1), info: clamp(info, 0.01, 1), source: file.name, nEnc: Object.keys(encodings).length };
  }).filter((v) => v.image);
}

const dataUrlBlob = (u) => { const [head, b64] = u.split(','); return base64ToBlob(b64, (head.match(/data:([^;]+)/) || [])[1] || 'image/png'); };

/** Show the vibes in NovelAI vibe files and let the user pick which to import. */
export async function importVibeFiles(files) {
  const vibes = [];
  for (const f of files) {
    try { vibes.push(...await parseVibeFile(f)); } catch (e) { toast(e.message, { kind: 'error' }); }
  }
  if (!vibes.length) { toast('No vibes found in that file.'); return; }
  const picks = vibes.map(() => true);
  let toCurrent = true, toLibrary = true;
  const count = h('span.small.muted');
  const importBtn = h('button.btn.primary');
  const sync = () => {
    const n = picks.filter(Boolean).length;
    count.textContent = `${n} of ${vibes.length} selected`;
    importBtn.textContent = n ? `Import ${n}` : 'Import';
    importBtn.disabled = !n || (!toCurrent && !toLibrary);
  };
  const boxes = [];
  const grid = h('div.lib-grid', vibes.map((v, i) => {
    const cb = h('input', { type: 'checkbox', checked: true });
    boxes.push(cb);
    cb.addEventListener('change', () => { picks[i] = cb.checked; card.classList.toggle('off', !cb.checked); sync(); });
    const card = h('label.lib-card.vibe-pick', h('img', { src: v.thumb, alt: '' }),
      h('div.row', cb, h('div.lib-name', v.name)),
      h('div.small.muted', `Info ${v.info.toFixed(2)} · Str ${v.strength.toFixed(2)}`),
      h('div.small.muted', { title: 'Encodings made by NovelAI come along, so using them costs nothing. Another Info value or model is encoded once for 2 Anlas.' },
        v.nEnc ? `${v.nEnc} ready encoding${v.nEnc > 1 ? 's' : ''} · free to use` : 'Not encoded yet · 2 Anlas on first use'));
    return card;
  }));
  const all = (on) => boxes.forEach((cb, i) => { cb.checked = on; picks[i] = on; cb.closest('.lib-card').classList.toggle('off', !on); sync(); });
  const m = modal(`Import vibes (${vibes.length})`, [
    h('div.row.wrap',
      h('button.btn.small', { on: { click: () => all(true) } }, 'Select all'),
      h('button.btn.small', { on: { click: () => all(false) } }, 'Select none'), h('span.grow'), count),
    grid,
    h('div.row.wrap',
      switchEl('Add to current vibes', toCurrent, (v) => { toCurrent = v; sync(); }),
      switchEl('Save to the vibe library', toLibrary, (v) => { toLibrary = v; sync(); })),
  ], { wide: true, footer: [h('button.btn', { on: { click: () => m.close() } }, 'Cancel'), importBtn] });
  importBtn.addEventListener('click', async () => {
    importBtn.disabled = true;
    const lib = toLibrary ? await libList('vibe') : null;
    let n = 0;
    for (let i = 0; i < vibes.length; i++) {
      if (!picks[i]) continue;
      const v = vibes[i];
      try {
        const a = await addAsset(dataUrlBlob(v.image), 'vibe');
        Object.assign(a.encodings, v.encodings);
        await db.put('assets', a);
        const item = { assetId: a.id, name: v.name, strength: +v.strength.toFixed(2), info: +v.info.toFixed(2) };
        if (toCurrent) state.gen.vibes.push({ id: uid(), ...item, enabled: true });
        if (lib) lib.unshift({ id: uid(), labels: [v.source.replace(/\.[^.]+$/, '')], created: Date.now(), ...item });
        n++;
      } catch (e) { toast(`${v.name}: ${e.message || e}`, { kind: 'error' }); }
    }
    if (lib) await libSave('vibe', lib);
    if (toCurrent) { touchGen('vibes'); events.emit('gen', { reload: true }); }
    m.close();
    toast(`Imported ${n} vibe${n === 1 ? '' : 's'}${toLibrary ? ' (saved to the library)' : ''}.`, { kind: 'ok' });
  });
  sync();
}

// ------------------------------------------------------------------ vibe transfer

export function vibesPanel(sectionEl) {
  const root = h('div.col');
  const note = h('div.small.muted');
  const grid = h('div.vgrid');
  const drop = h('div.drop-hint', { title: 'Images, or NovelAI vibe files (.naiv4vibe / .naiv4vibebundle)', on: { click: async () => add(await pickFiles('image/*,.naiv4vibe,.naiv4vibebundle', true)) } }, 'Drop images or .naiv4vibe files here, or click to add vibes');
  dropZone(drop, async (files, hid) => add(await filesFromDrop(files, hid)));
  const libBtn = h('button.btn.small', { on: { click: () => openLibrary('vibe') } }, '📚 Library');
  root.append(note, grid, h('div.row', h('div.grow', drop), libBtn));
  let saved = new Set();
  const refreshSaved = async () => { saved = new Set((await libList('vibe')).map((p) => p.assetId)); libBtn.textContent = `📚 Library (${saved.size})`; render(); };
  events.on('library', (k) => { if (k === 'vibe') refreshSaved(); });

  async function add(blobs) {
    const vf = blobs.filter(isVibeFile);
    if (vf.length) importVibeFiles(vf);
    blobs = blobs.filter((b) => !isVibeFile(b));
    if (!blobs.length) return;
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
      : refsOn ? 'Precise Reference is active, so vibes are not sent (NovelAI does not allow both).'
      : inpaintingNow() ? 'Inpainting: vibes are not sent (NovelAI’s inpainting takes no Vibe Transfer). They are used again for normal generations.' : '';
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
        h('div.vtop', h('button.icon-btn.sm', { title: 'Remove', on: { click: () => { state.gen.vibes = state.gen.vibes.filter((x) => x !== v); touchGen('vibes'); render(); } } }, '✕'),
          h('button.icon-btn.sm', { title: saved.has(v.assetId) ? 'Saved in the library' : 'Save as preset', on: { click: () => savePreset('vibe', v, v.name) } }, saved.has(v.assetId) ? '★' : '☆'), toggle)));
    }
    sectionEl.setCount?.(state.gen.vibes.filter((v) => v.enabled).length || '');
  }
  events.on('gen', (p) => { if (p.modelKey || p.refs || p.reload) render(); });
  events.on('inpaintContext', () => render());
  events.on('addVibeBlob', (b) => { add([b]); sectionEl.classList.remove('closed'); });
  refreshSaved();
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
  const libBtn = h('button.btn.small', { on: { click: () => openLibrary('ref') } }, '📚 Library');
  root.append(note, list, h('div.row', h('div.grow', drop), libBtn));
  let saved = new Set();
  const refreshSaved = async () => { saved = new Set((await libList('ref')).map((p) => p.assetId)); libBtn.textContent = `📚 Library (${saved.size})`; render(); };
  events.on('library', (k) => { if (k === 'ref') refreshSaved(); });

  async function add(blobs) {
    const vf = blobs.filter(isVibeFile);
    if (vf.length) importVibeFiles(vf);
    blobs = blobs.filter((b) => !isVibeFile(b));
    if (!blobs.length) return;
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
          h('button.icon-btn.sm', { title: saved.has(r.assetId) ? 'Saved in the library' : 'Save as preset', on: { click: () => savePreset('ref', r, r.name) } }, saved.has(r.assetId) ? '★' : '☆'),
          h('button.icon-btn.sm', { title: 'Remove', on: { click: () => { state.gen.refs = state.gen.refs.filter((x) => x !== r); touchGen('refs'); render(); } } }, '✕')),
        strength, fid, outfit))));
    }
    sectionEl.setCount?.(state.gen.refs.filter((x) => x.enabled).length || '');
  }
  events.on('gen', (p) => { if (p.modelKey || p.reload) render(); });
  events.on('addRefBlob', (b) => { add([b]); sectionEl.classList.remove('closed'); });
  refreshSaved();
  return root;
}
