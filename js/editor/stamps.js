// Stamp Library: reusable image snippets in IndexedDB, with folders, favourites, search and JSON backup.

import { h, clear, toast, uid, promptDialog, confirmDialog, popupMenu, blobToCanvas, canvasToBlob, thumbBlob, downloadBlob, pickFiles, lsGet, lsSet, makeCanvas } from '../util.js';
import * as db from '../db.js';
import { seg } from '../ui/widgets.js';

let E = null;
const ui = Object.assign({ folder: '', sort: 'new', q: '', folders: [], placeAs: 'stamp' }, lsGet('ndws.stamps.ui', {}));
const saveUi = () => lsSet('ndws.stamps.ui', ui);
let cache = null, armed = null;
const urls = new Map();

async function list() { if (!cache) cache = await db.all('stamps'); return cache; }
function url(rec) { if (!urls.has(rec.id)) urls.set(rec.id, URL.createObjectURL(rec.thumb || rec.blob)); return urls.get(rec.id); }

export async function saveStampFromCanvas(canvas, name) {
  const all = await list();
  const rec = { id: uid(), name: name || `Stamp ${all.length + 1}`, folder: ui.folder && ui.folder !== '★' ? ui.folder : '', fav: false, created: Date.now(), blob: await canvasToBlob(canvas), thumb: await thumbBlob(canvas, 160), w: canvas.width, h: canvas.height };
  await db.put('stamps', rec);
  cache.push(rec);
  toast(`Saved stamp “${rec.name}”.`, { kind: 'ok' });
  if (E?.tool?.id === 'stamps') E.refreshPanel();
}

/** Place a stamp as its own object layer (armed: stay in the stamp tool to place more copies). */
async function place(rec, at, as = ui.placeAs) {
  const c = await blobToCanvas(rec.blob);
  if (as === 'inset') {
    // a Reference Inset: a stamp named so, with an optional thin black border; "reference inset" joins the prompt
    const o = E.addObjectLayer(c, { name: 'Reference Inset', sub: 'inset', cx: at?.x, cy: at?.y, tool: at ? false : 'move', label: 'Add Reference Inset' });
    o.insetBorder = true; o.insetBorderWidth = 3;
    E.changed(); E.requestDraw(); E.refreshPanel?.();
    return;
  }
  E.addObjectLayer(c, { name: rec.name, sub: 'stamp', cx: at?.x, cy: at?.y, tool: at ? false : 'move', label: 'Place stamp' });
}
/** Image files → new stamps (in the open folder). */
async function addImageFiles(files) {
  let n = 0;
  for (const f of files) {
    if (!f.type.startsWith('image/')) continue;
    try { await saveStampFromCanvas(await blobToCanvas(f), f.name.replace(/\.[^.]+$/, '').slice(0, 40)); n++; }
    catch { toast('Could not read ' + f.name, { kind: 'error' }); }
  }
  if (n > 1) toast(`Added ${n} stamps.`, { kind: 'ok' });
  E.refreshPanel();
}

async function update(rec, patch) { Object.assign(rec, patch); await db.put('stamps', rec); E.refreshPanel(); }

export const stampsTool = {
  id: 'stamps', icon: '⭐', label: 'Stamp Library', short: 'Stamps', key: 'S', cursor: 'copy', allowMouse: true, sepAfter: true,
  help: 'Click a stamp to place it as a new layer (or as a Reference Inset), or arm it (pink border) and click the canvas to place copies. Save stamps from a selection (Select tool), from a layer (Layers ⋯ menu) or from an image file.',
  init(e) { E = e; },
  onDown(p) { if (armed) place(armed, p); else toast('Pick a stamp in the panel first.'); },
  panel(el) {
    const wrap = h('div.col');
    el.append(wrap);
    (async () => {
      const all = await list();
      const folders = [...new Set([...ui.folders, ...all.map((s) => s.folder).filter(Boolean)])];
      const chip = (id, label) => {
        const c = h('button.chip' + (ui.folder === id ? '.on' : ''), { on: { click: () => { ui.folder = id; saveUi(); E.refreshPanel(); } } }, label);
        if (id && id !== '★') {
          c.addEventListener('dragover', (e) => e.preventDefault());
          c.addEventListener('drop', (e) => { const sid = e.dataTransfer.getData('text/x-stamp'); const s = all.find((x) => x.id === sid); if (s) update(s, { folder: id }); });
          c.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            popupMenu({ x: e.clientX, y: e.clientY }, [
              { label: 'Rename folder', fn: async () => { const n = await promptDialog('Folder name', id); if (!n) return; for (const s of all.filter((x) => x.folder === id)) { s.folder = n; await db.put('stamps', s); } ui.folders = ui.folders.map((f) => (f === id ? n : f)); ui.folder = n; saveUi(); E.refreshPanel(); } },
              { label: 'Delete folder (stamps move to All)', danger: true, fn: async () => { for (const s of all.filter((x) => x.folder === id)) { s.folder = ''; await db.put('stamps', s); } ui.folders = ui.folders.filter((f) => f !== id); ui.folder = ''; saveUi(); E.refreshPanel(); } },
            ]);
          });
        }
        return c;
      };
      const search = h('input.field', { placeholder: 'Search stamps…', value: ui.q });
      search.addEventListener('input', () => { ui.q = search.value; saveUi(); drawGrid(); });
      const grid = h('div.stamp-grid');
      function drawGrid() {
        clear(grid);
        let items = all.filter((s) => (ui.folder === '★' ? s.fav : !ui.folder || s.folder === ui.folder) && (!ui.q || s.name.toLowerCase().includes(ui.q.toLowerCase())));
        items.sort(ui.sort === 'name' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => b.created - a.created);
        if (!items.length) grid.append(h('p.small.muted', { style: { gridColumn: '1/-1' } }, all.length ? 'Nothing here.' : 'No stamps yet. Select something and press 💾 Stamp.'));
        for (const s of items) {
          const el = h('div.stamp', { draggable: true, title: `${s.name} (${s.w}×${s.h})`, style: armed === s ? { outline: '2px solid var(--accent)' } : null },
            h('img', { src: url(s), alt: '' }), h('span.nm', s.name), s.fav ? h('span.star', '★') : null);
          el.addEventListener('click', () => { armed = s; place(s); });
          el.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/x-stamp', s.id));
          el.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(s, { x: e.clientX, y: e.clientY }); });
          grid.append(el);
        }
      }
      function menu(s, at) {
        popupMenu(at, [
          { label: 'Rename', fn: async () => { const n = await promptDialog('Stamp name', s.name); if (n) update(s, { name: n }); } },
          { label: s.fav ? '☆ Unfavourite' : '★ Favourite', fn: () => update(s, { fav: !s.fav }) },
          ...folders.filter((f) => f !== s.folder).map((f) => ({ label: '→ ' + f, fn: () => update(s, { folder: f }) })),
          s.folder ? { label: '→ (no folder)', fn: () => update(s, { folder: '' }) } : null,
          { label: '⭐ Place as stamp', fn: () => place(s, null, 'stamp') },
          { label: '🔲 Add as Reference Inset', fn: () => place(s, null, 'inset') },
          { label: 'Arm for clicking on the canvas', fn: () => { armed = s; drawGrid(); } },
          { sep: true },
          { label: 'Delete', danger: true, fn: async () => { if (await confirmDialog(`Delete stamp “${s.name}”?`, 'Delete', true)) { await db.del('stamps', s.id); cache = cache.filter((x) => x !== s); E.refreshPanel(); } } },
        ].filter(Boolean));
      }
      wrap.append(
        h('div.row.wrap', chip('', 'All'), chip('★', '★ Favourites'), ...folders.map((f) => chip(f, '📁 ' + f)),
          h('button.chip', { on: { click: async () => { const n = await promptDialog('New folder'); if (n) { ui.folders.push(n); ui.folder = n; saveUi(); E.refreshPanel(); } } } }, '＋ Folder')),
        h('div.row', search, h('button.btn.small', { title: 'Sort', on: { click: () => { ui.sort = ui.sort === 'new' ? 'name' : 'new'; saveUi(); drawGrid(); } } }, ui.sort === 'new' ? 'Newest' : 'A–Z')),
        h('div.row', h('span.small.muted', 'Place as'), seg([['stamp', '⭐ Stamp'], ['inset', '🔲 Reference Inset']], ui.placeAs, (v) => { ui.placeAs = v; saveUi(); })),
        grid,
        h('button.btn.small', { title: 'Add PNG, JPEG or WebP files as stamps (or drop them on the stamps)', on: { click: async () => addImageFiles(await pickFiles('image/*', true)) } }, '🖼️ Add image file as stamp…'),
        h('div.row.wrap',
          h('button.btn.small', { on: { click: () => exportStamps(all) } }, '⤓ Export'),
          h('button.btn.small', { on: { click: importStamps } }, '⤒ Import'),
          armed ? h('button.btn.small', { on: { click: () => { armed = null; drawGrid(); E.refreshPanel(); } } }, 'Disarm') : null),
        h('p.small.muted', 'Drag a stamp onto a folder chip to file it. Right-click for more.'));
      grid.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
      grid.addEventListener('drop', (e) => { const fs = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/')); if (fs.length) { e.preventDefault(); addImageFiles(fs); } });
      drawGrid();
    })();
  },
};

async function exportStamps(all) {
  const items = all.filter((s) => (ui.folder === '★' ? s.fav : !ui.folder || s.folder === ui.folder));
  const out = [];
  for (const s of items) {
    const dataUrl = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(s.blob); });
    out.push({ name: s.name, folder: s.folder, fav: s.fav, created: s.created, w: s.w, h: s.h, dataUrl });
  }
  downloadBlob(new Blob([JSON.stringify({ app: 'nai-dreamweaver-studio', kind: 'stamps', stamps: out })], { type: 'application/json' }), `stamps${ui.folder && ui.folder !== '★' ? '-' + ui.folder : ''}.json`);
}
async function importStamps() {
  const files = await pickFiles('.json,application/json,image/*', true);
  let n = 0;
  for (const f of files) {
    if (f.type.startsWith('image/')) { await saveStampFromCanvas(await blobToCanvas(f), f.name.replace(/\.[^.]+$/, '')); n++; continue; }
    try {
      const d = JSON.parse(await f.text());
      for (const s of d.stamps || d) {
        const blob = await (await fetch(s.dataUrl || s.src)).blob();
        const c = await blobToCanvas(blob);
        const rec = { id: uid(), name: s.name || 'Stamp', folder: s.folder || '', fav: !!s.fav, created: s.created || Date.now(), blob, thumb: await thumbBlob(c, 160), w: c.width, h: c.height };
        await db.put('stamps', rec); (await list()).push(rec); n++;
      }
    } catch (e) { toast('Could not read ' + f.name, { kind: 'error' }); }
  }
  toast(`Imported ${n} stamp(s).`, { kind: 'ok' });
  E.refreshPanel();
}
