// Chunks: reusable prompt pieces in a drawer (grown out of the "Character Chunks" userscript, extended
// after NAIWeaver's character presets, prompt styles and wildcards).
//   👤 Characters  prompt + undesired content + outfits, optional thumbnail; add as a character in one click
//   ✂️ Snippets    any text to insert or drag into a prompt
//   🎨 Styles      prefix / suffix / negative wrapped around every generation while active
//   🎲 Wildcards   __name__ in any prompt is replaced by one of its lines when you generate

import { h, clear, modal, uid, toast, confirmDialog, downloadBlob, pickFiles, lsGet, lsSet, popupMenu, blobToBase64 } from '../util.js';
import { state, saveChunkList, events } from '../state.js';
import { lastEditor, createPromptEditor, setExtraSuggest } from './promptEditor.js';
import { switchEl, seg, select } from './widgets.js';
import { migrateChunks, expandWildcards } from '../chunkEngine.js';
import { classifyTag, BUCKETS, bucketsReady } from '../tags/tags.js';

const TABS = [
  ['character', '👤', 'Characters'],
  ['snippet', '✂️', 'Snippets'],
  ['style', '🎨', 'Styles'],
  ['wildcard', '🎲', 'Wildcards'],
];
const COLORS = ['#ff8fb1', '#ffb86b', '#ffe066', '#8ce99a', '#66d9e8', '#91a7ff', '#d0a2ff', '#ced4da'];
const ui = Object.assign({ open: false, tab: 'character', q: '', cat: '' }, lsGet('ndws.chunks.ui', {}));
const saveUi = () => lsSet('ndws.chunks.ui', { ...ui });
let drawer = null;
let currentImageThumb = null; // set by the stage: () => Promise<Blob|null>
export function setThumbSource(fn) { currentImageThumb = fn; }

migrateChunks();

export function toggleChunks() {
  ui.open = !ui.open; saveUi();
  if (ui.open) build(); else { drawer?.remove(); drawer = null; }
}
export function restoreChunks() { if (ui.open && !drawer) build(); }
// the canvas uses the main sidebar too, so the drawer stays available there (it sits above the canvas)

const list = () => state.chunks.list;
const ofType = (t) => list().filter((c) => c.type === t);
const textOf = (c) => (c.type === 'character' ? c.prompt : c.type === 'snippet' ? c.text : c.type === 'wildcard' ? `__${c.name}__` : [c.prefix, c.suffix].filter(Boolean).join(' … '));
function colorFor(c) { if (c.color) return c.color; const cats = [...new Set(list().map((x) => x.category).filter(Boolean))]; return COLORS[Math.max(0, cats.indexOf(c.category)) % COLORS.length]; }

// ------------------------------------------------------------------ drawer

function build() {
  drawer = h('aside.chunks-drawer', { 'aria-label': 'Chunks' });
  document.body.append(drawer);
  render();
}
events.on('chunks', () => { if (drawer) render(); });

function render() {
  if (!drawer) return;
  const q = ui.q.trim().toLowerCase();
  const search = h('input.field', { placeholder: 'Search…', value: ui.q });
  search.addEventListener('input', () => { ui.q = search.value; saveUi(); renderList(); });
  const cats = [...new Set(ofType(ui.tab).map((c) => c.category).filter(Boolean))];
  const body = h('div.cd-list');
  function renderList() {
    clear(body);
    const qq = ui.q.trim().toLowerCase();
    const items = ofType(ui.tab)
      .filter((c) => (!ui.cat || c.category === ui.cat) && (!qq || c.name.toLowerCase().includes(qq) || String(textOf(c)).toLowerCase().includes(qq)))
      .sort((a, b) => (b.fav ? 1 : 0) - (a.fav ? 1 : 0));
    if (!items.length) body.append(emptyState());
    for (const c of items) body.append(card(c));
  }
  drawer.replaceChildren(
    h('header.cd-head', h('h2', 'Chunks'), h('span.grow'),
      h('button.icon-btn.sm', { title: 'Import / export', on: { click: ioMenu } }, '⇅'),
      h('button.icon-btn.sm', { title: 'Close', on: { click: toggleChunks } }, '✕')),
    h('nav.cd-tabs', TABS.map(([id, ic, label]) => h('button' + (ui.tab === id ? '.on' : ''), {
      on: { click: () => { ui.tab = id; ui.cat = ''; saveUi(); render(); } },
    }, h('span.ic', ic), h('span', label), h('span.n', ofType(id).length || '')))),
    h('div.cd-tools', search, h('button.btn.primary.small', { on: { click: () => edit(null, ui.tab) } }, '＋ New')),
    cats.length ? h('div.cd-cats', h('button.chip' + (!ui.cat ? '.on' : ''), { on: { click: () => { ui.cat = ''; saveUi(); render(); } } }, 'All'),
      cats.map((c) => h('button.chip' + (ui.cat === c ? '.on' : ''), { on: { click: () => { ui.cat = c; saveUi(); render(); } } }, h('i.dot', { style: { background: COLORS[cats.indexOf(c) % COLORS.length] } }), c))) : null,
    body,
    h('footer.cd-foot', footHint()));
  renderList();
}

function footHint() {
  return {
    character: 'Drag a card into any prompt, or use 👤+ to add it as a character. Click an outfit to add the character wearing it.',
    snippet: 'Drag into a prompt or press ⤵ to insert at the caret. Typing a chunk’s name in a prompt suggests it too.',
    style: 'Active styles wrap every generation: prefix, your prompt, suffix; their negative joins the undesired content.',
    wildcard: 'Write __name__ in any prompt. Each generation picks one line (random, in order, or shuffled without repeats).',
  }[ui.tab];
}
function emptyState() {
  return h('div.cd-empty', {
    character: ['No characters yet.', 'Save one from a character’s ⋯ menu, or create one here.'],
    snippet: ['No snippets yet.', 'Snippets hold any prompt text you reuse: lighting setups, quality blocks, poses…'],
    style: ['No styles yet.', 'A style is a prefix, suffix and negative applied while it is switched on.'],
    wildcard: ['No wildcards yet.', 'Make one called “hair” with a colour per line, then write __hair__ in a prompt.'],
  }[ui.tab].map((t, i) => h(i ? 'p.small.muted' : 'p', t)));
}

function tagChips(text, max = 10) {
  const tags = String(text || '').split(',').map((t) => t.trim()).filter(Boolean);
  const out = tags.slice(0, max).map((t) => {
    const cls = bucketsReady() && state.settings.tagAssist ? classifyTag(t) : null;
    return h('span.cd-tag', { style: cls ? { '--bc': BUCKETS[cls.bucket].color } : null, title: cls ? BUCKETS[cls.bucket].label : '' }, t);
  });
  if (tags.length > max) out.push(h('span.cd-more', `+${tags.length - max}`));
  return h('div.cd-tags', out);
}

function card(c) {
  const el = h('article.cd-card' + (c.type === 'style' && c.active ? '.active' : ''), { draggable: true, style: { '--cc': colorFor(c) } });
  el.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/plain', c.type === 'wildcard' ? `__${c.name}__` : c.type === 'character' ? c.prompt : c.type === 'snippet' ? c.text : '');
    e.dataTransfer.setData('text/x-chunk', c.id);
    e.dataTransfer.effectAllowed = 'copyMove';
  });
  el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-chunk')) { e.preventDefault(); el.classList.add('drop'); } });
  el.addEventListener('dragleave', () => el.classList.remove('drop'));
  el.addEventListener('drop', (e) => {
    el.classList.remove('drop');
    const id = e.dataTransfer.getData('text/x-chunk');
    if (!id || id === c.id) return;
    e.preventDefault();
    const arr = state.chunks.list, from = arr.findIndex((x) => x.id === id);
    const [m] = arr.splice(from, 1);
    arr.splice(arr.findIndex((x) => x.id === c.id), 0, m);
    saveChunkList();
  });
  const star = h('button.cd-star' + (c.fav ? '.on' : ''), { title: c.fav ? 'Unpin' : 'Pin to the top', on: { click: () => { c.fav = !c.fav; saveChunkList(); } } }, c.fav ? '★' : '☆');
  const more = h('button.icon-btn.sm', { title: 'More', on: { click: (e) => cardMenu(e.currentTarget, c) } }, '⋯');
  const head = h('div.cd-card-head',
    c.type === 'character' ? avatar(c) : null,
    h('div.grow', { style: { minWidth: 0 } },
      h('div.cd-name', c.type === 'wildcard' ? h('code', `__${c.name}__`) : c.name, c.category ? h('span.cd-cat', c.category) : null),
      c.type === 'wildcard' ? h('div.small.muted', `${lines(c).length} lines · ${({ random: 'random', sequential: 'in order', shuffle: 'shuffled' })[c.mode || 'random']}`) : null,
      c.type === 'style' ? h('div.small.muted', (c.models?.length ? c.models.map((m) => ({ v5: 'V5', v45: 'V4.5', v4: 'V4' })[m]).join(' · ') : 'All models')) : null),
    c.type === 'style' ? switchEl('', !!c.active, (v) => { c.active = v; saveChunkList(); events.emit('gen', { styles: true }); }, c.active ? 'Active' : 'Inactive') : star,
    more);
  el.append(head);
  if (c.type === 'character') {
    el.append(tagChips(c.prompt));
    if (c.outfits?.length) el.append(h('div.cd-outfits', h('span.small.muted', 'Outfits'), c.outfits.map((o) => h('button.chip', { title: o.tags, on: { click: () => events.emit('chunk:addCharacter', c, o) } }, '👗 ' + o.name))));
    el.append(h('div.cd-actions',
      h('button.btn.small.primary', { title: 'Add as a new character', on: { click: () => events.emit('chunk:addCharacter', c) } }, '👤+ Add'),
      h('button.btn.small', { title: 'Insert at the caret', on: { mousedown: (e) => e.preventDefault(), click: () => insert(c.prompt) } }, '⤵ Insert'),
      h('button.btn.small', { on: { click: () => edit(c) } }, '✎ Edit')));
  } else if (c.type === 'snippet') {
    el.append(tagChips(c.text, 14), h('div.cd-actions',
      h('button.btn.small.primary', { on: { mousedown: (e) => e.preventDefault(), click: () => insert(c.text) } }, '⤵ Insert'),
      h('button.btn.small', { on: { click: () => edit(c) } }, '✎ Edit')));
  } else if (c.type === 'style') {
    el.append(h('div.cd-style',
      c.prefix ? h('div', h('span.muted', 'before '), c.prefix) : null,
      c.suffix ? h('div', h('span.muted', 'after '), c.suffix) : null,
      c.negative ? h('div', h('span.muted', 'negative '), c.negative) : null),
    h('div.cd-actions', h('button.btn.small', { on: { click: () => edit(c) } }, '✎ Edit')));
  } else if (c.type === 'wildcard') {
    const prev = h('div.cd-wild', lines(c).slice(0, 4).map((l) => h('div', l)), lines(c).length > 4 ? h('div.muted', '…') : null);
    el.append(prev, h('div.cd-actions',
      h('button.btn.small.primary', { on: { mousedown: (e) => e.preventDefault(), click: () => insert(`__${c.name}__`) } }, '⤵ Insert'),
      h('button.btn.small', { title: 'Show a few picks', on: { click: () => toast(Array.from({ length: 3 }, () => expandWildcards(`__${c.name}__`, true)).join('  ·  '), { ms: 5000 }) } }, '🎲 Try'),
      h('button.btn.small', { on: { click: () => edit(c) } }, '✎ Edit')));
  }
  return el;
}
const lines = (c) => String(c.lines || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

function avatar(c) {
  if (c.thumb) return h('img.cd-avatar', { src: c.thumb, alt: '' });
  return h('div.cd-avatar', { style: { background: colorFor(c) } }, (c.name || '?').trim().slice(0, 1).toUpperCase());
}

function insert(text) {
  if (!lastEditor) { toast('Click into a prompt field first.'); return; }
  lastEditor.insertAtCursor(text);
}

function cardMenu(anchor, c) {
  popupMenu(anchor, [
    { label: '✎ Edit', fn: () => edit(c) },
    { label: '⧉ Duplicate', fn: () => { const d = JSON.parse(JSON.stringify(c)); d.id = uid(); d.name += ' copy'; d.fav = false; state.chunks.list.splice(state.chunks.list.indexOf(c) + 1, 0, d); saveChunkList(); } },
    c.type === 'character' ? { label: '🖼️ Use the current image as thumbnail', fn: () => setThumb(c) } : null,
    c.type === 'character' && c.thumb ? { label: 'Remove thumbnail', fn: () => { c.thumb = null; saveChunkList(); } } : null,
    { sep: true },
    { label: '🗑 Delete', danger: true, fn: async () => { if (await confirmDialog(`Delete “${c.name}”?`, 'Delete', true)) { state.chunks.list = state.chunks.list.filter((x) => x !== c); saveChunkList(); } } },
  ].filter(Boolean));
}

async function setThumb(c) {
  const blob = await currentImageThumb?.();
  if (!blob) { toast('Open an image in the viewer first.'); return; }
  const bmp = await createImageBitmap(blob);
  const s = 96, k = Math.max(s / bmp.width, s / bmp.height);
  const cv = document.createElement('canvas'); cv.width = cv.height = s;
  // portrait crop from the top third, where faces usually are
  cv.getContext('2d').drawImage(bmp, (s - bmp.width * k) / 2, -Math.max(0, (bmp.height * k - s) * 0.15), bmp.width * k, bmp.height * k);
  c.thumb = cv.toDataURL('image/webp', 0.8);
  saveChunkList();
}

// ------------------------------------------------------------------ editor

export function edit(c, type = c?.type) {
  const isNew = !c;
  const it = c ? JSON.parse(JSON.stringify(c)) : { id: uid(), type, name: '', category: '', fav: false, created: Date.now(), ...(type === 'character' ? { prompt: '', uc: '', outfits: [] } : type === 'snippet' ? { text: '' } : type === 'style' ? { prefix: '', suffix: '', negative: '', active: true, models: [] } : { lines: '', mode: 'random' }) };
  const name = h('input.field', { value: it.name, placeholder: type === 'wildcard' ? 'Name (used as __name__)' : 'Name' });
  const cats = [...new Set(list().map((x) => x.category).filter(Boolean))];
  const cat = h('input.field', { value: it.category || '', placeholder: 'Category (optional)', list: 'cd-cats' });
  const fields = [h('div.row', name, cat), h('datalist#cd-cats', cats.map((x) => h('option', { value: x })))];
  const pe = (val, kind, ph, on) => createPromptEditor({ value: val || '', small: true, kind, placeholder: ph, onChange: on });
  if (type === 'character') {
    fields.push(h('div.label', 'Prompt'), pe(it.prompt, 'character', 'girl, character name, appearance…', (v) => { it.prompt = v; }).el,
      h('div.label', 'Undesired content'), pe(it.uc, 'uc', 'optional', (v) => { it.uc = v; }).el);
    const ob = h('div.col');
    const drawOutfits = () => {
      clear(ob);
      it.outfits.forEach((o, i) => {
        const nm = h('input.field', { value: o.name, placeholder: 'Outfit name', style: { maxWidth: '160px' } });
        nm.addEventListener('input', () => { o.name = nm.value; });
        ob.append(h('div.row', { style: { alignItems: 'flex-start' } }, nm, h('div.grow', pe(o.tags, 'character', 'clothing tags', (v) => { o.tags = v; }).el),
          h('button.icon-btn.sm', { title: 'Remove outfit', on: { click: () => { it.outfits.splice(i, 1); drawOutfits(); } } }, '✕')));
      });
      ob.append(h('button.btn.small', { on: { click: () => { it.outfits.push({ id: uid(), name: '', tags: '' }); drawOutfits(); } } }, '＋ Outfit'));
    };
    drawOutfits();
    fields.push(h('div.label', 'Outfits'), h('p.small.muted', 'Optional clothing sets. Clicking one on the card adds the character wearing it.'), ob);
  } else if (type === 'snippet') {
    fields.push(h('div.label', 'Text'), pe(it.text, 'other', 'Prompt text', (v) => { it.text = v; }).el);
  } else if (type === 'style') {
    fields.push(h('div.label', 'Before your prompt'), pe(it.prefix, 'other', 'e.g. artist:…, watercolor (medium)', (v) => { it.prefix = v; }).el,
      h('div.label', 'After your prompt'), pe(it.suffix, 'other', 'e.g. soft lighting, pastel colors', (v) => { it.suffix = v; }).el,
      h('div.label', 'Added to undesired content'), pe(it.negative, 'uc', 'optional', (v) => { it.negative = v; }).el,
      h('div.label', 'Works with'),
      h('div.row', [['v5', 'V5'], ['v45', 'V4.5'], ['v4', 'V4']].map(([id, l]) => switchEl(l, !it.models.length || it.models.includes(id), (on) => {
        const all = it.models.length ? it.models : ['v5', 'v45', 'v4'];
        it.models = on ? [...new Set([...all, id])] : all.filter((x) => x !== id);
        if (it.models.length === 3) it.models = [];
      }))),
      switchEl('Active', it.active, (v) => { it.active = v; }));
  } else if (type === 'wildcard') {
    const ta = h('textarea.field', { rows: 10, value: it.lines, placeholder: 'One option per line.\n# lines starting with # are ignored\nblonde hair\nred hair\nsilver hair', spellcheck: false });
    ta.addEventListener('input', () => { it.lines = ta.value; });
    fields.push(h('div.label', 'Options (one per line)'), ta,
      h('div.row', h('span.label', 'Pick'), seg([['random', 'Random'], ['sequential', 'In order'], ['shuffle', 'Shuffle, no repeats']], it.mode || 'random', (v) => { it.mode = v; it.cursor = 0; it.bag = null; })),
      h('p.small.muted', 'Wildcards can contain other wildcards (up to 5 levels).'));
  }
  const m = modal(`${isNew ? 'New' : 'Edit'} ${TABS.find((t) => t[0] === type)[2].replace(/s$/, '').toLowerCase()}`, fields, {
    footer: [
      !isNew ? h('button.btn.danger', { on: { click: async () => { if (await confirmDialog(`Delete “${it.name}”?`, 'Delete', true)) { state.chunks.list = list().filter((x) => x.id !== it.id); saveChunkList(); m.close(); } } } }, 'Delete') : null,
      h('span.grow'),
      h('button.btn', { on: { click: () => m.close() } }, 'Cancel'),
      h('button.btn.primary', {
        on: {
          click: () => {
            it.name = name.value.trim() || (type === 'wildcard' ? 'wildcard' : 'Untitled');
            if (type === 'wildcard') it.name = it.name.replace(/\s+/g, '_').replace(/^_+|_+$/g, '');
            it.category = cat.value.trim();
            if (type === 'character') it.outfits = it.outfits.filter((o) => o.name.trim() || o.tags.trim()).map((o) => ({ ...o, name: o.name.trim() || 'Outfit' }));
            const i = list().findIndex((x) => x.id === it.id);
            if (i >= 0) state.chunks.list[i] = it; else state.chunks.list.push(it);
            saveChunkList(); m.close();
            if (type === 'style') events.emit('gen', { styles: true });
          },
        },
      }, 'Save'),
    ],
  });
  setTimeout(() => name.focus(), 40);
}

// ------------------------------------------------------------------ import / export

function ioMenu() {
  modal('Import / export chunks', [
    h('p.small.muted', 'Export writes all chunks (characters, snippets, styles, wildcards) to one JSON file. Import accepts that file, older Dreamweaver chunk files, plain text with one “Name: prompt” per line (as snippets), and .txt wildcard files (one option per line; the file name becomes the wildcard name).'),
    h('div.row',
      h('button.btn', { on: { click: () => downloadBlob(new Blob([JSON.stringify({ app: 'nai-dreamweaver-studio', kind: 'chunks', v: 2, chunks: list() }, null, 2)], { type: 'application/json' }), 'dreamweaver-chunks.json') } }, '⤓ Export'),
      h('button.btn', { on: { click: importChunks } }, '⤒ Import')),
  ]);
}
async function importChunks() {
  const files = await pickFiles('.json,.txt,application/json,text/plain', true);
  let added = 0;
  for (const f of files) {
    const txt = await f.text();
    try {
      const d = JSON.parse(txt);
      const arr = Array.isArray(d) ? d : d.chunks || [];
      for (const c of arr) {
        const t = c.type || 'character';
        state.chunks.list.push({ ...c, id: uid(), type: t, name: c.name || c.title || 'Chunk', prompt: c.prompt ?? c.text ?? '', outfits: c.outfits || (t === 'character' ? [] : undefined) });
        added++;
      }
    } catch {
      if (/^[\w-]+\.txt$/i.test(f.name) && !txt.split('\n').some((l) => /^\s*[^:]{1,60}:\s+\S/.test(l))) {
        state.chunks.list.push({ id: uid(), type: 'wildcard', name: f.name.replace(/\.txt$/i, ''), lines: txt, mode: 'random', category: '' });
        added++;
      } else {
        for (const line of txt.split('\n')) {
          const m = line.match(/^\s*([^:]{1,60}):\s*(.+)$/);
          if (m) { state.chunks.list.push({ id: uid(), type: 'snippet', name: m[1].trim(), text: m[2].trim(), category: '' }); added++; }
        }
      }
    }
  }
  migrateChunks();
  saveChunkList();
  toast(`Imported ${added} chunk(s).`, { kind: 'ok' });
}

// ------------------------------------------------------------------ autocomplete integration

setExtraSuggest((q) => {
  const query = q.trim().toLowerCase();
  if (query.startsWith('__')) {
    const n = query.slice(2).replace(/_+$/, '');
    return ofType('wildcard').filter((w) => w.name.toLowerCase().startsWith(n)).slice(0, 6)
      .map((w) => ({ extra: true, label: `🎲 __${w.name}__`, badge: 'wildcard', insert: `__${w.name}__`, title: lines(w).slice(0, 5).join(' / ') }));
  }
  if (query.length < 2) return [];
  return list().filter((c) => (c.type === 'character' || c.type === 'snippet') && c.name.toLowerCase().includes(query)).slice(0, 3)
    .map((c) => ({ extra: true, label: `${c.type === 'character' ? '👤' : '✂️'} ${c.name}`, badge: 'chunk', insert: c.type === 'character' ? c.prompt : c.text, title: c.type === 'character' ? c.prompt : c.text }));
});
