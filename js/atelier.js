// AI Atelier link: give downloaded images a status and projects in AI Atelier (the image library).
//
// Two ways, both used:
//  * The tags go into the PNG itself (text chunk "AI Atelier"). AI Atelier applies them when it first
//    indexes the file — also if it wasn't running when you downloaded. Works in the browser too.
//  * Desktop app with AI Atelier running: Dreamweaver also tells AI Atelier directly (projects list,
//    immediate tagging, a hint when the download folder isn't in AI Atelier's library).
// The contract is described in AI Atelier's docs/LINK.md.

import { h, clear, toast, popover, lsGet, lsSet, downloadBlob, modal } from './util.js';
import { state, setSettings } from './state.js';
import { writePngText } from './png.js';
import { seg, switchEl } from './ui/widgets.js';

export const CHUNK_KEY = 'AI Atelier';
export const STATUSES = [
  { key: 'none', label: 'Unsorted', short: 'Unsorted', color: '#6b7280' },
  { key: 'candidate', label: 'Candidate', short: 'Candidate', color: '#f5a524' },
  { key: 'pre', label: 'Final · pre-upscale', short: 'Final · pre', color: '#4f8ef7' },
  { key: 'upscaled', label: 'Final · upscaled', short: 'Final · upscaled', color: '#22c55e' },
  { key: 'rejected', label: 'Rejected', short: 'Rejected', color: '#ef4444' },
];
/** The statuses a download can get: Rejected is left out (nobody downloads an image they have no use for). */
export const DOWNLOAD_STATUSES = STATUSES.filter((s) => s.key !== 'rejected');
const TAGS_KEY = 'ndws.atelierTags.v1';        // last used {status, fav, projects:[{uuid, name, color}]}
const PROJECTS_KEY = 'ndws.atelierProjects.v1'; // last known project list (for when Atelier isn't running)

export const canLink = () => !!window.desktop?.atelier;

let info = null, infoAt = 0;
/** AI Atelier's projects etc. when it runs (desktop app), else null. Cached for a few seconds. */
export async function linkInfo(force = false) {
  if (!canLink()) return null;
  if (!force && Date.now() - infoAt < 5000) return info;
  infoAt = Date.now();
  try {
    const r = await window.desktop.atelier('GET', 'info');
    info = r.running && r.status === 200 ? r : null;
  } catch { info = null; }
  if (info) lsSet(PROJECTS_KEY, info.projects.map(({ id, uuid, name, color, archived }) => ({ id, uuid, name, color, archived })));
  return info;
}
export const knownProjects = () => (info?.projects || lsGet(PROJECTS_KEY, []));

export function lastTags() {
  const t = lsGet(TAGS_KEY, null);
  const out = { status: 'none', fav: false, projects: [], ...(t || {}) };
  if (!DOWNLOAD_STATUSES.some((x) => x.key === out.status)) out.status = 'none';
  return out;
}
export const saveTags = (t) => lsSet(TAGS_KEY, { status: t.status, fav: !!t.fav, projects: t.projects });
export const hasTags = (t) => !!t && ((t.status && t.status !== 'none') || t.fav || t.projects?.length > 0);

/** The PNG with the tags written in (other formats unchanged). */
export async function tagBlob(blob, t) {
  if (!hasTags(t) || blob.type !== 'image/png') return blob;
  const chunk = JSON.stringify({ v: 1, app: 'NAI Dreamweaver Studio', status: t.status || 'none', fav: !!t.fav, projects: (t.projects || []).map((p) => ({ uuid: p.uuid || undefined, name: p.name })) });
  return writePngText(blob, { [CHUNK_KEY]: chunk }, { early: true });
}

/** After saving: tell a running AI Atelier (desktop). Offers to add the folder if it's outside the library. */
export async function afterSave(path, t) {
  if (!canLink() || !path || !hasTags(t)) return;
  const r = await window.desktop.atelier('POST', 'tag', { path, status: t.status, fav: !!t.fav, projects: t.projects.map((p) => ({ uuid: p.uuid, name: p.name })), create: true }).catch(() => null);
  if (!r?.running || r.status !== 200) return;
  infoAt = 0;   // new projects may exist now
  if (r.outside?.length) {
    const dir = path.replace(/[\\/][^\\/]*$/, '');
    toast(`This folder isn’t in AI Atelier’s library yet, so the tags wait in the file: ${dir}`, {
      ms: 9000, action: { label: 'Add to AI Atelier', fn: async () => {
        const a = await window.desktop.atelier('POST', 'folders/add', { path: dir });
        if (a?.status === 200) { toast('Folder added to AI Atelier — the image gets its tags as soon as it’s indexed.', { kind: 'ok' }); }
        else toast('AI Atelier: ' + (a?.error || 'could not add the folder'), { kind: 'error' });
      } },
    });
  }
}

/** What a download with these tags does, in words: "Final · upscaled ★ → Moonlit Harbour". */
export function tagSummary(t) {
  const st = DOWNLOAD_STATUSES.find((x) => x.key === t.status) || DOWNLOAD_STATUSES[0];
  const n = t.projects.length;
  return `${st.label}${t.fav ? ' ★' : ''}${n ? ' → ' + (n === 1 ? t.projects[0].name : n + ' projects') : ''}`;
}

/** ★ toggle button for t.fav. */
export function favButton(t, onChange = () => {}) {
  const b = h('button.at-favbtn' + (t.fav ? '.on' : ''), { type: 'button', title: 'Favourite', 'aria-label': 'Favourite', 'aria-pressed': String(!!t.fav),
    on: { click: () => { t.fav = !t.fav; b.classList.toggle('on', t.fav); b.setAttribute('aria-pressed', String(t.fav)); onChange(); } } }, '★');
  return b;
}

/** Small "● AI Atelier" connection mark; also loads the project list. onInfo(info) when known. */
export function linkMark(onInfo = () => {}) {
  const el = h('span.at-link.small.muted', { title: 'Checking AI Atelier…' }, h('i'), 'AI Atelier');
  if (!canLink()) { el.title = 'The tags go into the PNG; AI Atelier applies them when it indexes the file.'; el.classList.add('off'); return el; }
  linkInfo().then((i) => {
    el.classList.toggle('ok', !!i); el.classList.toggle('off', !i);
    el.title = i ? `AI Atelier ${i.version} is running: the image is sorted right away.` : 'AI Atelier isn’t running: the tags go into the PNG and are applied when it next sees the file.';
    onInfo(i);
  });
  return el;
}

/**
 * Status tiles and project search / chips. t is changed in place; onChange() after every change.
 * Returns {el, refresh} — refresh() redraws the projects (after the project list has loaded).
 */
export function tagPicker(t, onChange = () => {}) {
  const tiles = h('div.at-tiles');
  const drawTiles = () => {
    clear(tiles);
    for (const st of DOWNLOAD_STATUSES) {
      const on = (t.status || 'none') === st.key;
      tiles.append(h('button.at-tile' + (on ? '.on' : ''), { type: 'button', title: st.label, 'aria-pressed': String(on), style: { '--pc': st.color },
        on: { click: () => { t.status = st.key; drawTiles(); onChange(); } } }, h('i'), h('span', st.label)));
    }
  };
  const chips = h('div.at-projects');
  const find = h('input.field.at-find', { type: 'search', placeholder: 'Find or create a project…', spellcheck: false, 'aria-label': 'Find or create a project' });
  const same = (p, q) => (p.uuid && q.uuid === p.uuid) || q.name.toLowerCase() === p.name.toLowerCase();
  const sel = (p) => t.projects.some((q) => same(p, q));
  function drawChips() {
    const needle = find.value.trim().toLowerCase();
    const list = knownProjects().filter((p) => !p.archived);
    // projects picked earlier that AI Atelier doesn't know (yet) stay visible
    for (const p of t.projects) if (!list.some((q) => same(p, q))) list.push({ ...p, pending: true });
    const shown = list.filter((p) => sel(p) || !needle || p.name.toLowerCase().includes(needle));
    clear(chips);
    for (const p of shown) {
      const on = sel(p);
      chips.append(h('button.at-chip' + (on ? '.on' : ''), {
        type: 'button', 'aria-pressed': String(on), style: { '--pc': p.color || 'var(--accent)' }, title: p.pending ? 'New: AI Atelier creates it with the first image' : p.name,
        on: { click: () => {
          if (on) t.projects = t.projects.filter((q) => !same(p, q));
          else t.projects.push({ uuid: p.uuid, name: p.name, color: p.color });
          drawChips(); onChange();
        } },
      }, on ? '✓ ' : '+ ', p.name + (p.pending ? ' ✦' : '')));
    }
    const exact = needle && list.some((p) => p.name.toLowerCase() === needle);
    if (needle && !exact) chips.append(h('button.at-chip.at-create', { type: 'button', on: { click: create } }, `＋ Create “${find.value.trim()}”`));
    if (!chips.childElementCount) chips.append(h('span.small.muted', 'No projects yet: type a name above to create one.'));
  }
  function create() {
    const n = find.value.trim();
    if (!n) return;
    if (!sel({ name: n })) { const k = knownProjects().find((p) => p.name.toLowerCase() === n.toLowerCase()); t.projects.push(k ? { uuid: k.uuid, name: k.name, color: k.color } : { name: n }); }
    find.value = ''; drawChips(); onChange();
  }
  find.addEventListener('input', drawChips);
  find.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const needle = find.value.trim().toLowerCase();
    const hit = needle && knownProjects().filter((p) => !p.archived && !sel(p) && p.name.toLowerCase().includes(needle));
    if (hit?.length === 1 && hit[0].name.toLowerCase() !== needle) { t.projects.push({ uuid: hit[0].uuid, name: hit[0].name, color: hit[0].color }); find.value = ''; drawChips(); onChange(); }
    else create();
  });
  drawTiles(); drawChips();
  const el = h('div.at-pick', tiles, h('div.col.at-projbox', h('span.small.muted', 'Projects'), find, chips));
  return { el, refresh: drawChips };
}

/**
 * User-initiated download with AI Atelier tags. Shows the tag popover at the button (unless turned off
 * in Settings — then the last used tags apply silently). Resolves to the saved path, or null.
 */
export function downloadTagged(blob, name, { anchor = null, ask = false, fav = false } = {}) {
  const go = async (t, askWhere) => {
    saveTags(t);
    const tagged = await tagBlob(await blob, t);   // blob may be a promise (settings being written in)
    const path = await downloadBlob(tagged, name, { ask: askWhere || ask });
    if (path) afterSave(path, t);
    return path;
  };
  const start = () => { const t = lastTags(); if (fav) t.fav = true; return t; };   // a ★ image starts as favourite
  if (state.settings.askDownloadTags === false || !anchor) return go(start(), false);
  return new Promise((resolve) => {
    const t = start();
    let done = false;
    const finish = async (askWhere) => {
      done = true;
      if (skip.checked) setSettings({ askDownloadTags: false });
      pop.close(); resolve(await go(t, askWhere));
    };
    const mainBtn = h('button.btn.primary.at-go', { on: { click: () => finish(false) } });
    const sync = () => { mainBtn.textContent = '⬇ Download as ' + tagSummary(t); };
    const picker = tagPicker(t, sync);
    const skip = h('input', { type: 'checkbox', id: 'at-skip' });
    const body = h('div.col.at-pop',
      h('div.row.at-top', h('span.at-title.grow', 'Download'), linkMark(() => picker.refresh()), favButton(t, sync)),
      picker.el,
      h('div.col.at-foot', mainBtn,
        h('div.row.small.muted', skip, h('label.grow', { htmlFor: 'at-skip', title: 'Downloads then use this choice without asking. Switch it back on in Settings → Downloads.' }, 'Use this next time without asking'),
          h('button.linkbtn', { type: 'button', title: 'Choose the folder and file name', on: { click: () => finish(true) } }, 'Save as…'))));
    sync();
    const pop = popover(anchor, body, { cls: '.at-popover', onClose: () => { if (!done) resolve(null); } });
    pop.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.target.matches('input')) { e.preventDefault(); finish(false); } });
    setTimeout(() => { pop.place(); mainBtn.focus(); }, 30);
  });
}

// ------------------------------------------------------------------ importing from AI Atelier
// The same search window as Comix Assembly's: project, status, ★ and prompt search over AI Atelier's
// library, a thumbnail grid, and the picked images go into the history (desktop app, AI Atelier running).

export const canBrowse = () => !!window.desktop?.atelierBytes;

/** Images matching the filter: {project (uuid|'none'|''), status: [...keys], fav, q, offset, limit}. */
export async function images({ project = '', status = [], fav = false, q = '', offset = 0, limit = 120 } = {}) {
  if (!canBrowse()) return null;
  const qs = new URLSearchParams();
  if (project) qs.set('project', project);
  if (status.length) qs.set('status', status.join(','));
  if (fav) qs.set('fav', '1');
  if (q.trim()) qs.set('q', q.trim());
  qs.set('offset', offset); qs.set('limit', limit);
  const r = await window.desktop.atelier('GET', 'images?' + qs.toString().replace(/\+/g, '%20'));
  return r.running && r.status === 200 ? r : null;
}
const thumbs = new Map();
/** Blob URL of an image's thumbnail (cached for the session). */
export function thumbUrl(id) {
  if (!thumbs.has(id)) {
    thumbs.set(id, window.desktop.atelierBytes('thumb/' + id).then((r) => (r?.data ? URL.createObjectURL(new Blob([r.data], { type: r.type || 'image/webp' })) : '')).catch(() => ''));
  }
  return thumbs.get(id);
}
/** The original image file, as a File (keeps its name, so the import keeps it too). */
export async function file(img) {
  const r = await window.desktop.atelierBytes('file/' + img.id);
  if (!r?.data) throw new Error(r?.running === false ? 'AI Atelier isn’t running.' : `AI Atelier couldn’t read ${img.name}.`);
  const type = (r.type || '').split(';')[0] || (/\.webp$/i.test(img.name) ? 'image/webp' : /\.jpe?g$/i.test(img.name) ? 'image/jpeg' : 'image/png');
  return new File([r.data], img.name, { type });
}

const FILTER_KEY = 'ndws.atelierBrowse.v1';
const PICK_SIZE_KEY = 'ndws.atelierThumb.v1';

/**
 * The AI Atelier image window. onImport(files, imgs) gets the picked images as Files; it resolves
 * when they are in. multi: clicks select, the Import button takes them all; double-click imports one.
 */
export function openAtelierPicker({ title = '🗂️ Import from AI Atelier', onImport, multi = true, actionLabel = 'Import' } = {}) {
  const af = { project: '', status: ['pre', 'upscaled'], fav: false, q: '', ...lsGet(FILTER_KEY, {}) };
  const saveAf = () => lsSet(FILTER_KEY, af);
  let size = lsGet(PICK_SIZE_KEY, 170);
  let info = null, list = [], total = 0, seq = 0, qTimer = 0, busy = false;
  const picks = new Map();   // id -> img
  const head = h('div.atp-head'), body = h('div.atp-grid'), foot = h('div.atp-foot');
  const importBtn = h('button.btn.primary', { disabled: true, on: { click: () => run([...picks.values()]) } }, actionLabel);
  const sync = () => { importBtn.disabled = !picks.size || busy; importBtn.textContent = picks.size > 1 ? `${actionLabel} ${picks.size} images` : actionLabel; };

  async function run(imgs) {
    if (!imgs.length || busy) return;
    busy = true; sync();
    importBtn.textContent = 'Importing…';
    try {
      const files = [];
      for (const img of imgs) files.push(await file(img));
      await onImport(files, imgs);
      m.close();
    } catch (e) { toast(e.message || String(e), { kind: 'error' }); }
    finally { busy = false; sync(); }
  }
  function redraw() {
    clear(body);
    for (const img of list) {
      const el = h('img', { alt: img.name, loading: 'lazy' });
      thumbUrl(img.id).then((u) => { el.src = u; });
      const st = STATUSES.find((x) => x.key === img.status);
      const item = h('div.atp-item' + (picks.has(img.id) ? '.on' : ''), {
        title: `${img.name}\n${img.width} × ${img.height} · ${st?.label || ''}${img.fav ? ' · ★' : ''}\n${multi ? 'Click to pick · double-click to import just this one' : 'Click to import'}`,
        style: { '--st': st?.color || 'transparent' },
        on: {
          click: () => {
            if (!multi) { run([img]); return; }
            if (picks.has(img.id)) picks.delete(img.id); else picks.set(img.id, img);
            item.classList.toggle('on', picks.has(img.id)); sync();
          },
          dblclick: () => { picks.clear(); run([img]); },
        },
      }, el, img.fav ? h('span.atp-fav', '★') : null);
      body.append(item);
    }
    if (!list.length) body.append(h('div.small.muted.atp-empty', info ? 'No images match this filter.' : ''));
  }
  async function load(more = false) {
    const my = ++seq;
    const r = await images({ project: af.project, status: af.status, fav: af.fav, q: af.q, offset: more ? list.length : 0, limit: 120 });
    if (my !== seq) return;
    if (!r) { list = []; total = 0; } else { list = more ? list.concat(r.images) : r.images; total = r.total; }
    redraw();
    clear(foot);
    foot.append(h('span.small.muted.grow', r ? `${list.length} of ${total}` : ''), list.length < total ? h('button.btn.small', { on: { click: () => load(true) } }, 'More') : '');
  }
  async function build() {
    clear(head); clear(body); clear(foot);
    head.append(h('div.small.muted', 'Connecting to AI Atelier…'));
    info = await linkInfo(true);
    clear(head);
    if (!info) {
      head.append(h('div.atp-off', h('b', 'AI Atelier isn’t running.'), h('div.small.muted', 'Start AI Atelier to pick images from its library by project and status.'), h('button.btn.small', { on: { click: build } }, '↻ Try again')));
      return;
    }
    const projects = info.projects.filter((p) => !p.archived || p.uuid === af.project);
    if (af.project && af.project !== 'none' && !projects.some((p) => p.uuid === af.project)) af.project = '';
    const proj = h('select.field.atp-proj', { title: 'AI Atelier project', on: { change: (e) => { af.project = e.target.value; saveAf(); load(); } } },
      [['', 'All projects'], ['none', 'No project'], ...projects.map((p) => [p.uuid, `${p.name}${p.count != null ? ' · ' + p.count : ''}`])].map(([v, l]) => h('option', { value: v, selected: v === af.project }, l)));
    const q = h('input.field.atp-q', { type: 'search', placeholder: 'Search prompts…', value: af.q, spellcheck: false });
    q.addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => { af.q = q.value; saveAf(); load(); }, 300); });
    q.addEventListener('keydown', (e) => e.stopPropagation());
    const chips = h('div.atp-chips',
      h('button.at-chip.atp-favchip' + (af.fav ? '.on' : ''), { type: 'button', title: 'Only favourites', style: { '--pc': '#fbbf24' }, on: { click: (e) => { af.fav = !af.fav; e.currentTarget.classList.toggle('on'); saveAf(); load(); } } }, '★'),
      ...STATUSES.map((st) => h('button.at-chip' + (af.status.includes(st.key) ? '.on' : ''), {
        type: 'button', style: { '--pc': st.color }, title: 'Show images with this status (none picked: all)',
        on: { click: (e) => { af.status = af.status.includes(st.key) ? af.status.filter((k) => k !== st.key) : [...af.status, st.key]; e.currentTarget.classList.toggle('on'); saveAf(); load(); } },
      }, h('i'), st.label)));
    head.append(h('div.row', proj, q), chips);
    load();
  }
  const sizeIn = h('input', { type: 'range', min: 100, max: 320, step: 10, value: size, title: 'Thumbnail size' });
  const card = h('div.col.atp', { style: { '--thumb': size + 'px' } }, head, body, foot);
  sizeIn.addEventListener('input', () => { size = +sizeIn.value; card.style.setProperty('--thumb', size + 'px'); lsSet(PICK_SIZE_KEY, size); });
  const m = modal(title, card, {
    cls: 'atp-modal',
    footer: [h('label.row.small.muted', '▫', sizeIn, '◻'), h('span.grow'), h('button.btn', { on: { click: () => m.close() } }, 'Cancel'), multi ? importBtn : null],
  });
  build();
  return m;
}
