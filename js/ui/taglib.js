// Tag Library: browse Danbooru and e621 tag-group wikis, search tags, read tag wikis, insert into prompts.

import { h, clear, modal, toast, fmtNum, debounce } from '../util.js';
import { state } from '../state.js';
import { kvSet } from '../db.js';
import { loadTags, loadGroups, searchTags, tagInfo, promptForm, fetchWiki, dtextToPlain, fetchGroupPage, SITE_BASE, displayCount } from '../tags/tags.js';
import { lastEditor } from './promptEditor.js';
import { seg } from './widgets.js';

let site = 'danbooru';
let lastPage = { danbooru: null, e621: null };

export async function openTagLibrary(target = null) {
  const editor = target || lastEditor;
  const nav = h('div.tl-nav');
  const main = h('div.tl-main');
  const search = h('input.field', { placeholder: 'Search tags or tag groups…', style: { maxWidth: '360px' } });
  const siteSeg = seg([['danbooru', 'Danbooru'], ['e621', 'e621']], site, (v) => { site = v; renderNav(); openPage(lastPage[site]); });
  const targetNote = h('span.small.muted', editor ? 'Click a tag to add it to the prompt you were editing. Shift+click shows its wiki.' : 'Click a prompt field first to insert tags. Shift+click shows a tag’s wiki.');
  const m = modal('Tag Library', h('div.col', { style: { height: '100%', minHeight: 0 } },
    h('div.row.wrap', siteSeg, search, targetNote),
    h('div.tl', { style: { flex: 1, minHeight: 0 } }, nav, main)), { wide: true });
  m.body.style.overflow = 'hidden';

  await loadTags();
  let data = await loadGroups(site);

  function title(t) {
    return t.replace(/^tag_group:/, '').replace(/^list_of_/, 'List of ').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  }

  async function renderNav() {
    data = await loadGroups(site);
    clear(nav);
    for (const sec of data.index || []) {
      nav.append(h('h4', sec.h));
      for (const [t, label, depth] of sec.groups) {
        const has = !!data.pages[t];
        nav.append(h('button' + (lastPage[site] === t ? '.on' : ''), {
          style: { paddingLeft: 6 + (depth - 1) * 14 + 'px', opacity: has ? 1 : 0.6 },
          title: has ? '' : 'Not in the bundled snapshot; opening fetches it live',
          on: { click: () => openPage(t) },
        }, label.replace(/^tag group:/i, '')));
      }
    }
  }

  function tagChip(name, depth = 1) {
    const e = tagInfo(name);
    const count = e ? displayCount(e) : 0;
    const chip = h('button.tl-tag' + (depth > 1 ? '.sub' : ''), {
      title: e ? `${e.c} · ${count.toLocaleString()} posts${e.a.length ? '\naliases: ' + e.a.slice(0, 6).join(', ') : ''}` : 'Not in the local tag list',
      style: depth > 1 ? { marginLeft: (depth - 1) * 8 + 'px' } : null,
      on: { click: (ev) => (ev.shiftKey ? showTag(name) : insertTag(name, e?.c)) },
    }, h('span.cat-' + (e?.c || 'general'), name.replace(/_/g, ' ')), count ? h('span.n', fmtNum(count)) : null);
    chip.addEventListener('contextmenu', (ev) => { ev.preventDefault(); showTag(name); });
    return chip;
  }

  function insertTag(name, cat) {
    if (!editor) { toast('Click into a prompt field first, then open the Tag Library.'); return; }
    (editor.insertTag || editor.insertAtCursor)(promptForm(name, cat));
    toast(`Added “${name.replace(/_/g, ' ')}”`, { ms: 1200 });
  }

  async function openPage(t) {
    clear(main);
    if (!t) {
      main.append(h('div.card', h('h3', site === 'danbooru' ? 'Danbooru tag groups' : 'e621 tag groups'),
        h('p.small', 'Pick a group on the left. Tags are coloured by type: ', h('span.cat-artist', 'artist'), ' · ', h('span.cat-copyright', 'copyright'), ' · ', h('span.cat-character', 'character'), ' · ', h('span.cat-species', 'species'), ' · ', h('span.cat-meta', 'meta'), '.'),
        h('p.small.muted', `Snapshot from ${data.fetched || 'unknown date'}. “Refresh from wiki” on a page loads the current version.`)));
      return;
    }
    lastPage[site] = t;
    nav.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
    let page = data.pages[t];
    const head = h('div.row', h('h3.grow', { style: { margin: 0 } }, title(t)),
      h('a.btn.small', { href: `${SITE_BASE[site]}/wiki_pages/${encodeURIComponent(t)}`, target: '_blank', rel: 'noopener' }, 'Open wiki ↗'),
      h('button.btn.small', { on: { click: () => refresh(t) } }, '↻ Refresh from wiki'));
    main.append(head);
    if (!page) { main.append(h('p.muted', 'Loading from the wiki…')); await refresh(t); return; }
    if (page.links?.length) main.append(h('div.tl-tags', page.links.map((l) => h('button.tl-tag.link', { on: { click: () => openPage(l) } }, '→ ' + title(l)))));
    for (const s of page.sections) {
      main.append(h('div.tl-sec', h('h3', s.h), h('div.tl-tags', s.items.map(([n, d]) => tagChip(n, d)))));
    }
    main.scrollTop = 0;
  }

  async function refresh(t) {
    toast('Fetching ' + title(t) + '…', { ms: 1200 });
    const page = await fetchGroupPage(site, t);
    if (!page) { toast('Could not load that wiki page.', { kind: 'error' }); return; }
    data.pages[t] = { title: t, ...page };
    await kvSet('groups:' + site, data);
    openPage(t);
  }

  async function showTag(name) {
    const e = tagInfo(name);
    const body = h('div.col', h('div.row', h('b.cat-' + (e?.c || 'general'), name.replace(/_/g, ' ')), h('span.grow'),
      e ? h('span.small.muted', [e.c, e.d ? `Danbooru ${e.d.toLocaleString()}` : '', e.e ? `e621 ${e.e.toLocaleString()}` : ''].filter(Boolean).join(' · ')) : null),
    e?.a.length ? h('div.small.muted', 'Also known as: ' + e.a.slice(0, 12).join(', ')) : null);
    const txt = h('div.wiki-text', 'Loading wiki…');
    body.append(txt, h('div.row', h('button.btn.primary.small', { on: { click: () => insertTag(name, e?.c) } }, 'Add to prompt'),
      h('a.btn.small', { href: `${SITE_BASE.danbooru}/wiki_pages/${encodeURIComponent(name)}`, target: '_blank', rel: 'noopener' }, 'Danbooru ↗'),
      h('a.btn.small', { href: `${SITE_BASE.e621}/wiki_pages/show_or_new?title=${encodeURIComponent(name)}`, target: '_blank', rel: 'noopener' }, 'e621 ↗')));
    modal('Tag', body);
    const order = site === 'e621' ? ['e621', 'danbooru'] : ['danbooru', 'e621'];
    for (const s of order) {
      const w = await fetchWiki(s, name);
      if (w) { txt.textContent = `[${s}]\n` + dtextToPlain(w).slice(0, 4000); return; }
    }
    txt.textContent = 'No wiki page found.';
  }

  const doSearch = debounce(() => {
    const q = search.value.trim().toLowerCase();
    if (!q) { openPage(lastPage[site]); return; }
    clear(main);
    const groups = [];
    for (const sec of data.index || []) for (const [t, label] of sec.groups) if (label.toLowerCase().includes(q) || t.includes(q.replace(/ /g, '_'))) groups.push([t, label]);
    for (const t of Object.keys(data.pages)) if (t.includes(q.replace(/ /g, '_')) && !groups.some((g) => g[0] === t)) groups.push([t, title(t)]);
    if (groups.length) main.append(h('div.tl-sec', h('h3', 'Tag groups'), h('div.tl-tags', groups.slice(0, 40).map(([t, l]) => h('button.tl-tag.link', { on: { click: () => { search.value = ''; openPage(t); } } }, l)))));
    const tags = searchTags(q, 80);
    main.append(h('div.tl-sec', h('h3', 'Tags'), tags.length ? h('div.tl-tags', tags.map((e) => tagChip(e.n))) : h('p.muted', 'No tags found.')));
    // which groups contain the best match?
    if (tags[0]) {
      const where = [];
      for (const [t, p] of Object.entries(data.pages)) for (const s of p.sections) if (s.items.some((i) => i[0] === tags[0].n)) { where.push([t, s.h]); break; }
      if (where.length) main.append(h('div.tl-sec', h('h3', `“${tags[0].k}” appears in`), h('div.tl-tags', where.slice(0, 20).map(([t, sh]) => h('button.tl-tag.link', { on: { click: () => { search.value = ''; openPage(t); } } }, `${title(t)} › ${sh}`)))));
    }
  }, 180);
  search.addEventListener('input', doSearch);

  await renderNav();
  openPage(lastPage[site]);
  setTimeout(() => search.focus(), 50);
}
