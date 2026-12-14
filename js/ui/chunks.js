// Chunks: saved prompt pieces (one per character works well). Port of the "Character Chunks" userscript:
// 👤+ adds a chunk as a new character, ⤵ inserts it at the caret, or drag a row into any prompt field.

import { h, clear, modal, uid, toast, confirmDialog, downloadBlob, pickFiles, lsGet, lsSet, clamp } from '../util.js';
import { state, saveChunkList, events } from '../state.js';
import { lastEditor, createPromptEditor } from './promptEditor.js';

const COLORS = ['#ff8fb1', '#ffb86b', '#ffe066', '#8ce99a', '#66d9e8', '#91a7ff', '#d0a2ff', '#ced4da'];
let panel = null;
const ui = lsGet('ndws.chunks.ui', { x: 440, y: 80, open: false, cat: '' });

export function toggleChunks() {
  if (panel) { panel.remove(); panel = null; ui.open = false; lsSet('ndws.chunks.ui', ui); return; }
  ui.open = true; lsSet('ndws.chunks.ui', ui);
  build();
}
export function restoreChunks() { if (ui.open && !panel) build(); }
events.on('editor', (open) => { if (panel) panel.style.display = open ? 'none' : ''; });

function categories() { return [...new Set(state.chunks.list.map((c) => c.category || '').filter(Boolean))]; }
function colorOf(cat) { const cats = categories(); return COLORS[Math.max(0, cats.indexOf(cat)) % COLORS.length]; }

function build() {
  const search = h('input.field', { placeholder: 'Search chunks…' });
  const chips = h('div.row.wrap');
  const list = h('div.col.scroll', { style: { maxHeight: '52vh', gap: '5px' } });
  const grip = h('span', { style: { cursor: 'move', padding: '0 4px', color: 'var(--muted)' }, title: 'Drag to move' }, '⋮⋮');
  panel = h('div.card', {
    style: { position: 'fixed', zIndex: 40, width: '330px', left: ui.x + 'px', top: ui.y + 'px', background: 'var(--sheet)', boxShadow: 'var(--shadow)', display: 'flex', flexDirection: 'column', gap: '8px' },
  },
  h('div.row', grip, h('b.grow', '👥 Chunks'),
    h('button.btn.small', { on: { click: () => editChunk(null) } }, '＋ New'),
    h('button.icon-btn.sm', { title: 'Import / export', on: { click: ioMenu } }, '⇅'),
    h('button.icon-btn.sm', { title: 'Close', on: { click: toggleChunks } }, '✕')),
  search, chips, list,
  h('div.small.muted', '👤+ new character · ⤵ insert at caret · or drag a row into any prompt'));
  document.body.append(panel);

  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const ox = e.clientX - panel.offsetLeft, oy = e.clientY - panel.offsetTop;
    const move = (ev) => {
      ui.x = clamp(ev.clientX - ox, 0, innerWidth - 120); ui.y = clamp(ev.clientY - oy, 0, innerHeight - 60);
      panel.style.left = ui.x + 'px'; panel.style.top = ui.y + 'px';
    };
    const up = () => { removeEventListener('pointermove', move); lsSet('ndws.chunks.ui', ui); };
    addEventListener('pointermove', move); addEventListener('pointerup', up, { once: true });
  });

  function render() {
    const q = search.value.trim().toLowerCase();
    clear(chips);
    const cats = categories();
    if (cats.length) {
      chips.append(h('button.chip' + (!ui.cat ? '.on' : ''), { on: { click: () => { ui.cat = ''; render(); } } }, 'All'));
      for (const c of cats) chips.append(h('button.chip' + (ui.cat === c ? '.on' : ''), { on: { click: () => { ui.cat = c; lsSet('ndws.chunks.ui', ui); render(); } } }, h('span.dot', { style: { background: colorOf(c), width: '8px', height: '8px', borderRadius: '50%', display: 'inline-block' } }), c));
    }
    clear(list);
    const items = state.chunks.list.filter((c) => (!ui.cat || c.category === ui.cat) && (!q || c.name.toLowerCase().includes(q) || c.text.toLowerCase().includes(q)));
    if (!items.length) list.append(h('div.small.muted', state.chunks.list.length ? 'No matches.' : 'No chunks yet. Click ＋ New, or use “Save as chunk” in a character’s ⋯ menu.'));
    for (const c of items) {
      const row = h('div.chunk', { draggable: true, title: c.text },
        h('span.dot', { style: { background: colorOf(c.category) } }),
        h('div.grow', { style: { minWidth: 0 } }, h('div.cname', c.name), h('div.ctext', c.text)),
        h('button.icon-btn.sm', { title: 'Add as a new character', on: { click: () => events.emit('chunk:addCharacter', c) } }, '👤+'),
        h('button.icon-btn.sm', { title: 'Insert at the caret of the last prompt field', on: { mousedown: (e) => e.preventDefault(), click: () => insert(c) } }, '⤵'),
        h('button.icon-btn.sm', { title: 'Edit', on: { click: () => editChunk(c) } }, '✎'));
      row.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', c.text); e.dataTransfer.effectAllowed = 'copy'; });
      list.append(row);
    }
  }
  search.addEventListener('input', render);
  events.on('chunks', () => panel && render());
  render();
}

function insert(c) {
  if (!lastEditor) { toast('Click into a prompt field first.'); return; }
  lastEditor.insertAtCursor(c.text);
}

function editChunk(c) {
  const isNew = !c;
  const item = c ? { ...c } : { id: uid(), name: '', text: '', uc: '', category: '' };
  const name = h('input.field', { value: item.name, placeholder: 'Name (used as the character name)' });
  const cat = h('input.field', { value: item.category || '', placeholder: 'Category (optional)', list: 'chunk-cats' });
  const dl = h('datalist#chunk-cats', categories().map((x) => h('option', { value: x })));
  const text = createPromptEditor({ value: item.text, small: true, placeholder: 'Prompt', onChange: (v) => { item.text = v; } });
  const uc = createPromptEditor({ value: item.uc || '', small: true, placeholder: 'Undesired content (optional, used for characters)', onChange: (v) => { item.uc = v; } });
  const m = modal(isNew ? 'New chunk' : 'Edit chunk', [name, cat, dl, text.el, uc.el], {
    footer: [
      !isNew ? h('button.btn.danger', { on: { click: async () => { if (await confirmDialog(`Delete “${item.name}”?`, 'Delete', true)) { state.chunks.list = state.chunks.list.filter((x) => x.id !== item.id); saveChunkList(); m.close(); } } } }, 'Delete') : null,
      h('span.grow'),
      h('button.btn', { on: { click: () => m.close() } }, 'Cancel'),
      h('button.btn.primary', {
        on: {
          click: () => {
            item.name = name.value.trim() || 'Chunk'; item.category = cat.value.trim();
            const i = state.chunks.list.findIndex((x) => x.id === item.id);
            if (i >= 0) state.chunks.list[i] = item; else state.chunks.list.push(item);
            saveChunkList(); m.close();
          },
        },
      }, 'Save'),
    ],
  });
  setTimeout(() => name.focus(), 40);
}

function ioMenu() {
  modal('Import / export chunks', [
    h('p.small.muted', 'Export saves your chunks as JSON. Import accepts that JSON, or plain text with one chunk per line written as “Name: prompt”.'),
    h('div.row',
      h('button.btn', { on: { click: () => downloadBlob(new Blob([JSON.stringify(state.chunks.list, null, 2)], { type: 'application/json' }), 'dreamweaver-chunks.json') } }, '⤓ Export'),
      h('button.btn', {
        on: {
          click: async () => {
            const [f] = await pickFiles('.json,.txt,application/json,text/plain');
            if (!f) return;
            const txt = await f.text();
            let added = 0;
            try {
              const arr = JSON.parse(txt);
              for (const c of (Array.isArray(arr) ? arr : arr.chunks || [])) {
                state.chunks.list.push({ id: uid(), name: c.name || c.title || 'Chunk', text: c.text || c.prompt || c.content || '', uc: c.uc || '', category: c.category || '' });
                added++;
              }
            } catch {
              for (const line of txt.split('\n')) {
                const m = line.match(/^\s*([^:]{1,60}):\s*(.+)$/);
                if (m) { state.chunks.list.push({ id: uid(), name: m[1].trim(), text: m[2].trim(), uc: '', category: '' }); added++; }
              }
            }
            saveChunkList();
            toast(`Imported ${added} chunk(s).`, { kind: 'ok' });
          },
        },
      }, '⤒ Import')),
  ]);
}
