// AI Atelier link: give downloaded images a status and projects in AI Atelier (the image library).
//
// Two ways, both used:
//  * The tags go into the PNG itself (text chunk "AI Atelier"). AI Atelier applies them when it first
//    indexes the file — also if it wasn't running when you downloaded. Works in the browser too.
//  * Desktop app with AI Atelier running: Dreamweaver also tells AI Atelier directly (projects list,
//    immediate tagging, a hint when the download folder isn't in AI Atelier's library).
// The contract is described in AI Atelier's docs/LINK.md.

import { h, clear, toast, popover, lsGet, lsSet, downloadBlob } from './util.js';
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
  return { status: 'none', fav: false, projects: [], ...(t || {}) };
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

/** Status / favourite / project picker. t is changed in place; onChange() after every change. */
export function tagPicker(t, onChange = () => {}) {
  const el = h('div.at-pick');
  const conn = h('div.small.muted.at-conn');
  const chips = h('div.at-projects');
  const newName = h('input.field.at-new', { placeholder: '＋ New project…', spellcheck: false });
  const statusSeg = seg(STATUSES.map((s) => [s.key, s.short, s.label]), t.status || 'none', (v) => { t.status = v; onChange(); }, '.at-status');
  const fav = switchEl('★ Favourite', !!t.fav, (v) => { t.fav = v; onChange(); });
  const sel = (p) => t.projects.some((q) => (p.uuid && q.uuid === p.uuid) || q.name.toLowerCase() === p.name.toLowerCase());
  function drawChips() {
    const list = knownProjects().filter((p) => !p.archived);
    // projects picked earlier that Atelier doesn't know (yet) stay visible
    for (const p of t.projects) if (!list.some((q) => (p.uuid && q.uuid === p.uuid) || q.name.toLowerCase() === p.name.toLowerCase())) list.push({ ...p, pending: true });
    clear(chips);
    if (!list.length) chips.append(h('span.small.muted', 'No projects yet — type a name below.'));
    for (const p of list) {
      const on = sel(p);
      chips.append(h('button.at-chip' + (on ? '.on' : ''), {
        type: 'button', style: { '--pc': p.color || 'var(--accent)' }, title: p.pending ? 'New — AI Atelier creates it with the first image' : p.name,
        on: { click: () => {
          if (on) t.projects = t.projects.filter((q) => !((p.uuid && q.uuid === p.uuid) || q.name.toLowerCase() === p.name.toLowerCase()));
          else t.projects.push({ uuid: p.uuid, name: p.name, color: p.color });
          drawChips(); onChange();
        } },
      }, h('i'), p.name + (p.pending ? ' ✦' : '')));
    }
  }
  newName.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); e.stopPropagation();
    const n = newName.value.trim();
    if (!n) return;
    if (!sel({ name: n })) { const k = knownProjects().find((p) => p.name.toLowerCase() === n.toLowerCase()); t.projects.push(k ? { uuid: k.uuid, name: k.name, color: k.color } : { name: n }); }
    newName.value = ''; drawChips(); onChange();
  });
  drawChips();
  conn.textContent = canLink() ? 'AI Atelier: checking…' : 'Tags are written into the PNG; AI Atelier applies them when it indexes the file.';
  if (canLink()) linkInfo().then((i) => {
    conn.textContent = i ? `AI Atelier ${i.version} is running.` : 'AI Atelier isn’t running — the tags are written into the PNG and applied when it next sees the file.';
    conn.classList.toggle('ok', !!i);
    drawChips();
  });
  el.append(h('div.at-row', h('span.small.muted', 'Status'), statusSeg), h('div.at-row', h('span.small.muted', 'Projects'), h('div.col.grow', chips, newName)), h('div.at-row', fav), conn);
  return el;
}

/**
 * User-initiated download with AI Atelier tags. Shows the tag popover at the button (unless turned off
 * in Settings — then the last used tags apply silently). Resolves to the saved path, or null.
 */
export function downloadTagged(blob, name, { anchor = null, ask = false, fav = false } = {}) {
  const go = async (t, askWhere) => {
    saveTags(t);
    const tagged = await tagBlob(blob, t);
    const path = await downloadBlob(tagged, name, { ask: askWhere || ask });
    if (path) afterSave(path, t);
    return path;
  };
  const start = () => { const t = lastTags(); if (fav) t.fav = true; return t; };   // a ★ image starts as favourite
  if (state.settings.askDownloadTags === false || !anchor) return go(start(), false);
  return new Promise((resolve) => {
    const t = start();
    let done = false;
    const finish = async (askWhere) => { done = true; pop.close(); resolve(await go(t, askWhere)); };
    const body = h('div.col.at-pop',
      h('div.at-title', '⬇️ Download to AI Atelier'),
      tagPicker(t),
      h('div.row',
        switchEl('Ask every time', state.settings.askDownloadTags !== false, (v) => setSettings({ askDownloadTags: v }), 'Off: downloads use the status and projects chosen last time, without this box (Settings → Downloads)'),
        h('span.grow'),
        h('button.btn', { title: 'Choose where to save', on: { click: () => finish(true) } }, 'Save as…'),
        h('button.btn.primary', { on: { click: () => finish(false) } }, '⬇️ Download')));
    const pop = popover(anchor, body, { cls: '.at-popover', onClose: () => { if (!done) resolve(null); } });
    pop.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.target.matches('input')) { e.preventDefault(); finish(false); } });
    setTimeout(() => pop.el.querySelector('.btn.primary')?.focus(), 30);
  });
}
