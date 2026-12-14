// Tag database for autocomplete and the Tag Library.
// Bundled snapshot: data/{danbooru,e621}_tags.tsv (built by tools/build_tag_data.py).

import { state } from '../state.js';
import { kvGet, kvSet } from '../db.js';

const CATS = {
  danbooru: { 0: 'general', 1: 'artist', 3: 'copyright', 4: 'character', 5: 'meta' },
  e621: { 0: 'general', 1: 'artist', 2: 'contributor', 3: 'copyright', 4: 'character', 5: 'species', 6: 'invalid', 7: 'meta', 8: 'lore' },
};
export const SITE_BASE = { danbooru: 'https://danbooru.donmai.us', e621: 'https://e621.net' };

let entries = null;      // [{n, k (search key), c (cat name), d (danbooru count), e (e621 count), a: [aliases]}]
let byName = new Map();
let loading = null;

export function tagCategory(name) { return byName.get(normName(name))?.c || null; }
export function tagInfo(name) { return byName.get(normName(name)) || null; }
export const normName = (s) => String(s).trim().toLowerCase().replace(/ /g, '_');

/** Text to put into a prompt for a tag name (underscores -> spaces, except emoticons). */
export function promptForm(name, cat) {
  let t = name;
  const emoticon = !/[a-z]{2}/i.test(name) || /^[^\s]_[^\s]$/.test(name);
  if (state.settings.underscoreToSpace && !emoticon) t = t.replace(/_/g, ' ');
  if (cat === 'artist' && !t.startsWith('artist:')) t = 'artist:' + t;
  // parentheses are literal in NovelAI prompts, no escaping needed
  return t;
}

export function loadTags() {
  if (entries) return Promise.resolve(entries);
  if (loading) return loading;
  loading = (async () => {
    const map = new Map();
    for (const site of ['danbooru', 'e621']) {
      let txt = '';
      try { txt = await (await fetch(`data/${site}_tags.tsv`)).text(); } catch { continue; }
      for (const line of txt.split('\n')) {
        if (!line || line[0] === '#') continue;
        const [n, cat, cnt, al] = line.split('\t');
        const count = +cnt || 0;
        let e = map.get(n);
        if (!e) { e = { n, k: n.replace(/_/g, ' '), c: CATS[site][cat] || 'general', d: 0, e: 0, a: [] }; map.set(n, e); }
        if (site === 'danbooru') e.d = count; else { e.e = count; if (!e.d) e.c = CATS[site][cat] || e.c; }
        if (al) for (const a of al.split(',')) if (a && !e.a.includes(a)) e.a.push(a);
      }
    }
    entries = [...map.values()].sort((a, b) => (b.d + b.e) - (a.d + a.e));
    byName = map;
    return entries;
  })();
  return loading;
}

/** Autocomplete search. Returns up to `limit` entries. */
export function searchTags(query, limit = 14) {
  if (!entries) return [];
  const src = state.settings.tagSources;
  const q = query.trim().toLowerCase().replace(/_/g, ' ');
  if (q.length < 1) return [];
  const qa = q.replace(/ /g, '_');
  const prefix = [], word = [], alias = [], sub = [];
  const ok = (e) => (src.danbooru && e.d) || (src.e621 && e.e);
  for (const e of entries) {
    if (!ok(e)) continue;
    if (e.k.startsWith(q)) { prefix.push(e); if (prefix.length >= limit) break; continue; }
    if (word.length < limit && e.k.includes(' ' + q)) { word.push(e); continue; }
    if (alias.length < limit && e.a.length && e.a.some((a) => a.startsWith(qa))) { alias.push(e); continue; }
    if (q.length >= 3 && sub.length < limit && e.k.includes(q)) sub.push(e);
  }
  const out = [...prefix, ...word, ...alias, ...sub];
  const seen = new Set();
  return out.filter((e) => !seen.has(e.n) && seen.add(e.n)).slice(0, limit);
}

export function displayCount(e) {
  const src = state.settings.tagSources;
  return (src.danbooru ? e.d : 0) + (src.e621 ? e.e : 0);
}

// ------------------------------------------------------------------ wiki (live, cached)

export function dtextToPlain(body) {
  return String(body || '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, (m, a) => a.replace(/_/g, ' '))
    .replace(/"([^"]+)":\[?[^\s\]]+\]?/g, '$1')
    .replace(/\{\{([^}]+)\}\}/g, '$1')
    .replace(/^h[1-6](#[\w-]+)?\.\s*/gm, '')
    .replace(/\[\/?(b|i|u|s|tn|spoiler|expand|section|quote|code|table|thead|tbody|tr|td|th|nodtext|br)(=[^\]]*)?\]/gi, '')
    .replace(/!(post|asset) #\d+/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function fetchWiki(site, name) {
  const key = `wiki:${site}:${name}`;
  const cached = await kvGet(key);
  if (cached && Date.now() - cached.t < 14 * 864e5) return cached.v;
  let body = null;
  try {
    if (site === 'danbooru') {
      const r = await fetch(`${SITE_BASE.danbooru}/wiki_pages/${encodeURIComponent(name)}.json`);
      if (r.ok) body = (await r.json()).body;
    } else {
      const r = await fetch(`${SITE_BASE.e621}/wiki_pages.json?search[title]=${encodeURIComponent(name)}&limit=1`);
      if (r.ok) { const j = await r.json(); body = j[0]?.body ?? null; }
    }
  } catch { return null; }
  await kvSet(key, { t: Date.now(), v: body });
  return body;
}

// ------------------------------------------------------------------ tag groups

const groupCache = {};
export async function loadGroups(site) {
  if (groupCache[site]) return groupCache[site];
  const live = await kvGet('groups:' + site);
  let data = live;
  if (!data) {
    try { data = await (await fetch(`data/${site}_groups.json`)).json(); } catch { data = { index: [], pages: {} }; }
  }
  groupCache[site] = data;
  return data;
}

/** Fetch one tag-group page live from the site and parse it (used by "Refresh from wiki"). */
export async function fetchGroupPage(site, title) {
  const body = await fetchWiki(site, title);
  if (!body) return null;
  return parseGroupPage(body);
}

const LINK_RE = /\[\[([^\]|]+?)(?:\|([^\]]*))?\]\]/g;
const SKIP = /^(help:|howto:|about:|api:|e621:|forum|wiki:|pool:|post:|user:|artist:|template:|#)/;
export function parseGroupPage(body) {
  // headings and [expand]/[section] blocks nest in the order they appear
  const stack = [];
  const heading = (lvl, t) => { while (stack.length && stack[stack.length - 1].k === 'h' && stack[stack.length - 1].l >= lvl) stack.pop(); stack.push({ k: 'h', l: lvl, t }); };
  const close = () => { while (stack.length) if (stack.pop().k === 'b') break; };
  const key = () => stack.map((s) => s.t).filter(Boolean).join(' › ') || 'General';
  const clean = (s) => s.replace(/\[#[^\]]*\]/g, '').replace(LINK_RE, (m, a, b) => (b || a).trim()).replace(/\[\/?[a-z]+(=[^\]]*)?\]/gi, '').replace(/\s*\^\s*$/, '').replace(/\[\s*\]/g, '').replace(/[\s:^]+$/, '').trim();
  const sections = [], links = [];
  let cur = null;
  for (const raw of String(body).replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const hm = line.match(/^h([1-6])(?:#[\w-]+)?\.\s*(.*)$/i);
    if (hm) { heading(+hm[1], clean(hm[2])); cur = null; continue; }
    for (const em of line.matchAll(/\[(expand|section)(?:=([^\]]*))?\]/gi)) { stack.push({ k: 'b', l: 0, t: clean(em[2] || '') }); cur = null; }
    const closes = (line.match(/\[\/(expand|section)\]/gi) || []).length;
    const lm = line.match(/^(\*+)\s/);
    const depth = lm ? lm[1].length : 1;
    for (const m of line.matchAll(LINK_RE)) {
      const t = m[1].trim().toLowerCase().replace(/ /g, '_').split('#')[0];
      if (!t || SKIP.test(t) || t === 'tag_groups' || t === 'tag_group:index') continue;
      if (/^(tag_group:|list_of_)/.test(t)) { if (!links.includes(t)) links.push(t); continue; }
      const k = key();
      if (!cur || cur.h !== k) { cur = sections.find((s) => s.h === k) || null; if (!cur) { cur = { h: k, items: [] }; sections.push(cur); } }
      if (!cur.items.some((i) => i[0] === t)) cur.items.push([t, depth]);
    }
    for (let i = 0; i < closes; i++) { close(); cur = null; }
  }
  return { sections: sections.filter((s) => s.items.length), links };
}
