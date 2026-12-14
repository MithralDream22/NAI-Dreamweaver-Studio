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

// ------------------------------------------------------------------ prompt-order buckets

/** Character prompt order: subject → character/series → species → perspective → pose → action → body → attire → … */
export const BUCKETS = [
  { id: 'subject', label: 'Subject', color: '#ff8fb1', hint: 'boy / girl, counts' },
  { id: 'identity', label: 'Character', color: '#d0a2ff', hint: 'characters and series' },
  { id: 'species', label: 'Species', color: '#ffb0d8', hint: 'species and body type' },
  { id: 'perspective', label: 'Perspective', color: '#66d9e8', hint: 'view angle, framing, gaze' },
  { id: 'pose', label: 'Pose', color: '#8ce99a', hint: 'posture and gestures' },
  { id: 'action', label: 'Action', color: '#ffd479', hint: 'what they are doing' },
  { id: 'body', label: 'Body', color: '#ff9f80', hint: 'appearance, hair, eyes, expression, anatomy' },
  { id: 'attire', label: 'Attire', color: '#91a7ff', hint: 'clothing and accessories' },
  { id: 'object', label: 'Object', color: '#c8c8d8', hint: 'things in the picture' },
  { id: 'scene', label: 'Scene', color: '#7fd3ff', hint: 'background, place, light' },
  { id: 'style', label: 'Style', color: '#e599f7', hint: 'artists, medium, style, meta' },
];
const BI = Object.fromEntries(BUCKETS.map((b, i) => [b.id, i]));

let bucketData = null, bucketLoading = null;
export function loadBuckets() {
  if (bucketData) return Promise.resolve(bucketData);
  if (bucketLoading) return bucketLoading;
  bucketLoading = Promise.all([
    fetch('data/tag_buckets.json').then((r) => r.json()).catch(() => ({ buckets: [], labels: [], tags: {} })),
    loadTags(),
  ]).then(([d]) => {
    // file bucket indices -> our bucket order
    const map = d.buckets.map((id) => BI[id]);
    bucketData = { labels: d.labels, tags: d.tags, map };
    return bucketData;
  });
  return bucketLoading;
}
export const bucketsReady = () => !!bucketData;

/** Core tag name of a prompt piece: strips weights, braces, artist: prefix. */
export function coreTag(piece) {
  let t = String(piece).trim();
  t = t.replace(/^-?\d+(?:\.\d+)?::/, '').replace(/::\s*$/, '').trim();
  t = t.replace(/^[{[(]+|[}\])]+$/g, '').trim();
  return t;
}

/** {bucket (index into BUCKETS), label} or null when the tag is unknown. */
export function classifyTag(piece) {
  if (!bucketData) return null;
  let t = coreTag(piece);
  if (!t) return null;
  if (/^artist:/i.test(t)) return { bucket: BI.style, label: 'Artist' };
  if (/^(source|target|mutual)#/i.test(t)) return { bucket: BI.action, label: 'Interaction' };
  if (/^text:/i.test(t)) return null;
  const n = t.toLowerCase().replace(/ /g, '_');
  const hit = bucketData.tags[n];
  if (hit) return { bucket: bucketData.map[hit[0]], label: bucketData.labels[hit[1]] };
  if (/^\d+\+?(girl|boy|other)s?$/.test(n)) return { bucket: BI.subject, label: 'Count' };
  const e = byName.get(n);
  if (e) {
    if (e.c === 'character') return { bucket: BI.identity, label: 'Character' };
    if (e.c === 'copyright') return { bucket: BI.identity, label: 'Series' };
    if (e.c === 'species') return { bucket: BI.species, label: 'Species' };
    if (e.c === 'lore') return { bucket: BI.identity, label: 'Lore' };
    if (e.c === 'artist') return { bucket: BI.style, label: 'Artist' };
    if (e.c === 'meta') return { bucket: BI.style, label: 'Meta' };
  }
  return null;
}

/**
 * Split a prompt into ordering units. Weight groups (1.2::a, b::), braces and a trailing
 * "text:" block stay whole. Returns [{start, end, text, rank, tags:[{start,end,cls}]}].
 */
export function promptUnits(text) {
  const units = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(text[i])) i++;
    if (i >= n) break;
    const start = i;
    if (/^text:/i.test(text.slice(i))) { units.push({ start, end: n, text: text.slice(start).trimEnd(), textBlock: true }); break; }
    let depth = 0, inWeight = false;
    while (i < n) {
      const ch = text[i];
      if (!inWeight && /^-?\d+(?:\.\d+)?::/.test(text.slice(i, i + 12)) && (i === start || /[\s,]/.test(text[i - 1]))) {
        inWeight = true; i = text.indexOf('::', i) + 2; continue;
      }
      if (inWeight && text.startsWith('::', i)) { inWeight = false; i += 2; continue; }
      if (ch === '{' || ch === '[') depth++;
      else if ((ch === '}' || ch === ']') && depth > 0) depth--;
      else if ((ch === ',' || ch === '\n') && !depth && !inWeight) break;
      i++;
    }
    let end = i;
    while (end > start && /\s/.test(text[end - 1])) end--;
    units.push({ start, end, text: text.slice(start, end) });
  }
  for (const u of units) {
    u.tags = [];
    if (u.textBlock) { u.rank = 999; continue; }
    // individual tags inside the unit (split on commas)
    let p = u.start;
    for (const part of text.slice(u.start, u.end).split(/[,\n]/)) {
      const s0 = p + (part.length - part.trimStart().length), e0 = p + part.trimEnd().length;
      if (e0 > s0) u.tags.push({ start: s0, end: e0, cls: classifyTag(text.slice(s0, e0)) });
      p += part.length + 1;
    }
    const first = u.tags.find((t) => t.cls);
    u.rank = first ? first.cls.bucket : null;
  }
  return units;
}

/** Ranks with unknown units "sticking" to the previous known one (or the next, at the start). */
function stickyRanks(units) {
  const r = units.map((u) => u.rank);
  let last = null;
  for (let i = 0; i < r.length; i++) { if (r[i] == null) r[i] = last; else last = r[i]; }
  const firstKnown = r.find((x) => x != null) ?? 0;
  return r.map((x) => (x == null ? firstKnown : x));
}

/** Reorder a character prompt into subject → identity → … order (stable within a bucket). */
export function sortPrompt(text) {
  const units = promptUnits(text);
  if (units.length < 2) return text;
  const ranks = stickyRanks(units);
  const order = units.map((u, i) => ({ u, r: ranks[i], i })).sort((a, b) => a.r - b.r || a.i - b.i);
  const body = order.filter((o) => !o.u.textBlock).map((o) => o.u.text);
  const tail = order.filter((o) => o.u.textBlock).map((o) => o.u.text);
  return [...body, ...tail].join(', ');
}

/** First pair of tags that break the order, or null. */
export function orderIssue(text) {
  const units = promptUnits(text).filter((u) => u.rank != null && !u.textBlock);
  let maxU = null;
  for (const u of units) {
    if (maxU && u.rank < maxU.rank) return { early: u, late: maxU, earlyBucket: BUCKETS[u.rank], lateBucket: BUCKETS[maxU.rank] };
    if (!maxU || u.rank > maxU.rank) maxU = u;
  }
  return null;
}

/** Where a new tag belongs in a character prompt: returns the character offset to insert at. */
export function placementFor(text, tagText) {
  const cls = classifyTag(tagText);
  const units = promptUnits(text).filter((u) => !u.textBlock);
  if (!cls || !units.length) return null;
  const ranks = stickyRanks(units);
  let after = -1;
  for (let i = 0; i < units.length; i++) if (ranks[i] <= cls.bucket) after = i;
  if (after < 0) return { at: units[0].start, before: true };
  return { at: units[after].end, before: false };
}
