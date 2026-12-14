// Prompt editor: a textarea over a highlight layer.
//  * weight groups  1.15::text::  are tinted by strength
//  * hover a weight group and scroll the wheel to change its strength (± weightStep, default 0.05)
//  * Ctrl+B wraps the selection (or the tag at the caret) in  1::…::
//  * Ctrl+↑ / Ctrl+↓ change the strength of the group at the caret (wrapping first if needed)
//  * Danbooru / e621 tag autocomplete (plus chunks and __wildcards__)
//  * Tag order assistant: consecutive tags of the same kind are grouped (hover shows the group),
//    character prompts get an order check, a sort button and automatic placement of new tags

import { h, clamp, isTyping } from '../util.js';
import { state } from '../state.js';
import { loadTags, searchTags, promptForm, displayCount, loadBuckets, bucketsReady, promptUnits, BUCKETS, orderIssue, sortPrompt, placementFor } from '../tags/tags.js';
import { fmtNum } from '../util.js';

const editors = new Set();
/** Re-render every editor (e.g. after tag data finished loading or the assistant was toggled). */
export function refreshEditors() { for (const e of [...editors]) { if (!e.el.isConnected) { editors.delete(e); continue; } e.refresh(); } }
let extraSuggest = null;
/** Hook for extra autocomplete entries (chunks, wildcards): fn(query) -> [{label, insert, badge, title}] */
export function setExtraSuggest(fn) { extraSuggest = fn; }

export let lastEditor = null;
const GROUP_START = /(-?\d+(?:\.\d+)?)::/g;

/** Finds weight groups: [{start, end, weight, numStart, numEnd, innerStart, innerEnd, closed}] */
export function findGroups(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    GROUP_START.lastIndex = i;
    const m = GROUP_START.exec(text);
    if (!m) break;
    // A number directly preceded by a letter/digit is part of a word, skip it.
    const prev = text[m.index - 1];
    if (prev && /[\w.]/.test(prev)) { i = m.index + m[0].length; continue; }
    const innerStart = m.index + m[0].length;
    const close = text.indexOf('::', innerStart);
    const end = close < 0 ? text.length : close + 2;
    out.push({
      start: m.index, end, weight: parseFloat(m[1]), numStart: m.index, numEnd: m.index + m[1].length,
      innerStart, innerEnd: close < 0 ? text.length : close, closed: close >= 0,
    });
    i = end;
  }
  return out;
}

const fmtW = (w) => String(Math.round(w * 100) / 100);

function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

/** Tag runs: consecutive tags of the same bucket; unknown tags do not break a run. */
function tagRuns(text) {
  const tags = promptUnits(text).flatMap((u) => u.tags);
  let run = -1, runBucket = null;
  const runs = [];
  for (const t of tags) {
    if (!t.cls) continue;
    if (t.cls.bucket !== runBucket) { run++; runBucket = t.cls.bucket; runs.push({ bucket: runBucket, tags: [] }); }
    t.run = run;
    runs[run].tags.push(t);
  }
  return { tags, runs };
}

function highlight(text, assist) {
  const groups = findGroups(text);
  const tr = assist && bucketsReady() ? tagRuns(text) : { tags: [], runs: [] };
  const tags = tr.tags.filter((t) => t.cls);
  // segment boundaries from weight groups and classified tags
  const cuts = new Set([0, text.length]);
  for (const g of groups) { cuts.add(g.start); cuts.add(g.end); }
  for (const t of tags) { cuts.add(t.start); cuts.add(t.end); }
  const pts = [...cuts].sort((a, b) => a - b);
  let html = '';
  const plain = (s) => esc(s).replace(/(\{+[^{}]*\}+)/g, '<span class="br">$1</span>').replace(/(\[+[^[\]]*\]+)/g, '<span class="sq">$1</span>');
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (b <= a) continue;
    const gi = groups.findIndex((g) => a >= g.start && b <= g.end);
    const t = tags.find((x) => a >= x.start && b <= x.end);
    const seg = gi >= 0 || t ? esc(text.slice(a, b)) : plain(text.slice(a, b));
    if (gi < 0 && !t) { html += seg; continue; }
    const cls = [];
    let style = '', data = '';
    if (gi >= 0) {
      const g = groups[gi];
      cls.push('w', g.weight >= 1 ? 'up' : 'dn');
      style += `--k:${clamp(Math.abs(g.weight - 1) * 0.6 + 0.12, 0.12, 0.7)};`;
      data += ` data-gi="${gi}"`;
    }
    if (t) {
      cls.push('tg');
      style += `--bc:${BUCKETS[t.cls.bucket].color};`;
      data += ` data-run="${t.run}" data-label="${esc(t.cls.label)}"`;
    }
    html += `<span class="${cls.join(' ')}" style="${style}"${data}>${seg}</span>`;
  }
  return { html: html + '\u200b\n', runs: tr.runs };
}

/** Finds the tag (comma-separated item) around position pos: {start, end} trimmed. */
function tagAt(text, pos) {
  let s = pos, e = pos;
  const stop = /[,\n|]/;
  while (s > 0 && !stop.test(text[s - 1])) s--;
  while (e < text.length && !stop.test(text[e])) e++;
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  return { start: s, end: e };
}

export function createPromptEditor({ value = '', onChange, placeholder = '', small = false, label = '', kind = 'other' } = {}) {
  const back = h('div.pe-back');
  const ta = h('textarea', { placeholder, spellcheck: false, rows: small ? 2 : 4, 'aria-label': label || placeholder });
  const box = h('div.pe' + (small ? '.small' : ''), back, ta);
  const orderBar = h('div.order-bar.hidden');
  const el = h('div.pe-wrap', box, orderBar);
  ta.value = value;
  let tip = null, ac = null, acItems = [], acSel = 0, acRange = null, runs = [];
  const assist = () => state.settings.tagAssist && kind !== 'uc';

  const render = () => {
    const on = assist();
    box.classList.toggle('assist', on);
    const r = highlight(ta.value, on);
    back.innerHTML = r.html; runs = r.runs;
    back.scrollTop = ta.scrollTop;
    renderOrderBar();
  };
  function renderOrderBar() {
    const show = assist() && kind === 'character' && bucketsReady() && ta.value.trim();
    orderBar.classList.toggle('hidden', !show);
    if (!show) return;
    const issue = orderIssue(ta.value);
    const present = [...new Set(promptUnits(ta.value).map((u) => u.rank).filter((r) => r != null))].sort((a, b) => a - b);
    orderBar.replaceChildren(
      h('span.ob-chips', present.map((b) => h('span.ob-chip', { style: { '--bc': BUCKETS[b].color }, title: BUCKETS[b].hint }, BUCKETS[b].label))),
      h('span.grow'),
      issue ? h('span.ob-warn', { title: `“${issue.early.text}” (${issue.earlyBucket.label}) usually comes before “${issue.late.text}” (${issue.lateBucket.label})` }, `⚠ ${issue.earlyBucket.label} after ${issue.lateBucket.label}`) : h('span.ob-ok', '✓ in order'),
      issue ? h('button.btn.small', { title: 'Sort into the usual order: subject, character, species, perspective, pose, action, body, attire…', on: { mousedown: (e) => e.preventDefault(), click: () => { const v = sortPrompt(ta.value); replaceRange(0, ta.value.length, v, v.length); } } }, '⇅ Sort') : null);
  }
  const autosize = () => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(Math.max(ta.scrollHeight + 2, small ? 52 : 76), innerHeight * 0.55) + 'px';
  };
  const changed = () => { render(); autosize(); onChange?.(ta.value); };

  /** Replace a range keeping undo history when possible. */
  function replaceRange(start, end, text, selStart, selEnd) {
    ta.focus();
    ta.setSelectionRange(start, end);
    const ok = document.execCommand && document.execCommand('insertText', false, text);
    if (!ok) ta.setRangeText(text, start, end, 'end');
    if (selStart != null) ta.setSelectionRange(selStart, selEnd ?? selStart);
    changed();
  }

  function setWeight(g, w) {
    w = clamp(Math.round(w * 100) / 100, -5, 5);
    const s = fmtW(w);
    const delta = s.length - (g.numEnd - g.numStart);
    const ss = ta.selectionStart, se = ta.selectionEnd;
    replaceRange(g.numStart, g.numEnd, s);
    const fix = (p) => (p > g.numStart ? p + delta : p);
    ta.setSelectionRange(fix(ss), fix(se));
    showTip(w);
  }

  /** Wrap selection (or tag at caret) in 1::…:: and return the new group. */
  function wrap(initial = 1) {
    const text = ta.value;
    let s = ta.selectionStart, e = ta.selectionEnd;
    const inside = findGroups(text).find((g) => s >= g.start && e <= g.end);
    if (inside) return inside;
    if (s === e) ({ start: s, end: e } = tagAt(text, s));
    if (s === e) return null;
    const inner = text.slice(s, e);
    const num = fmtW(initial);
    replaceRange(s, e, `${num}::${inner}::`, s + num.length + 2, s + num.length + 2 + inner.length);
    return findGroups(ta.value).find((g) => g.start === s);
  }

  function unwrapAt(pos) {
    const g = findGroups(ta.value).find((g) => pos >= g.start && pos <= g.end);
    if (!g) return;
    const inner = ta.value.slice(g.innerStart, g.innerEnd);
    replaceRange(g.start, g.end, inner, g.start, g.start + inner.length);
  }

  function showTip(w, x, y) {
    if (!tip) { tip = h('div.pe-tip'); document.body.append(tip); }
    tip.textContent = `strength ${fmtW(w)}×`;
    if (x != null) { tip.style.left = x + 12 + 'px'; tip.style.top = y - 30 + 'px'; }
    clearTimeout(tip._t);
    tip._t = setTimeout(() => { tip?.remove(); tip = null; }, 1200);
  }

  // --------------------------------------------------------- wheel over a weight group
  box.addEventListener('wheel', (e) => {
    const hit = document.elementsFromPoint(e.clientX, e.clientY).find((n) => n.classList?.contains('w') && back.contains(n));
    if (!hit) return;
    e.preventDefault();
    const g = findGroups(ta.value)[+hit.dataset.gi];
    if (!g) return;
    const step = (state.settings.weightStep || 0.05) * (e.shiftKey ? 0.2 : 1);
    setWeight(g, g.weight + (e.deltaY < 0 ? step : -step));
    showTip(findGroups(ta.value)[+hit.dataset.gi]?.weight ?? g.weight, e.clientX, e.clientY);
    requestAnimationFrame(() => back.querySelector(`[data-gi="${hit.dataset.gi}"]`)?.classList.add('hot'));
  }, { passive: false });
  box.addEventListener('pointermove', (e) => {
    const stack = document.elementsFromPoint(e.clientX, e.clientY).filter((n) => back.contains(n));
    const hit = stack.find((n) => n.classList?.contains('w'));
    const tg = stack.find((n) => n.classList?.contains('tg'));
    back.querySelectorAll('.hot').forEach((n) => n !== hit && n.classList.remove('hot'));
    const run = tg?.dataset.run;
    back.querySelectorAll('.run-hot').forEach((n) => { if (n.dataset.run !== run) n.classList.remove('run-hot'); });
    if (run != null) {
      back.querySelectorAll(`.tg[data-run="${run}"]`).forEach((n) => n.classList.add('run-hot'));
      const r = runs[+run];
      if (r) showGroupTip(r, e.clientX, e.clientY);
    } else hideGroupTip();
    if (hit) { hit.classList.add('hot'); box.title = 'Scroll to change strength (Shift = fine)'; } else box.title = '';
  });
  box.addEventListener('pointerleave', () => { back.querySelectorAll('.hot, .run-hot').forEach((n) => n.classList.remove('hot', 'run-hot')); hideGroupTip(); });
  let gtip = null;
  function showGroupTip(r, x, y) {
    if (!gtip) { gtip = h('div.pe-tip.group-tip'); document.body.append(gtip); }
    const b = BUCKETS[r.bucket];
    const names = r.tags.map((t) => ta.value.slice(t.start, t.end).replace(/^-?\d+(\.\d+)?::|::$/g, ''));
    const labels = [...new Set(r.tags.map((t) => t.cls.label))];
    gtip.replaceChildren(h('b', { style: { color: b.color } }, b.label), h('span', ` · ${labels.join(', ')}`), h('div.muted', names.join(', ')));
    gtip.style.left = Math.min(x + 14, innerWidth - 300) + 'px';
    gtip.style.top = y + 18 + 'px';
  }
  function hideGroupTip() { gtip?.remove(); gtip = null; }

  // --------------------------------------------------------- keys
  ta.addEventListener('keydown', (e) => {
    if (ac && acItems.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); acSel = (acSel + 1) % acItems.length; drawAc(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); acSel = (acSel - 1 + acItems.length) % acItems.length; drawAc(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); accept(acItems[acSel]); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAc(); return; }
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && (e.key === 'b' || e.key === 'B')) { e.preventDefault(); wrap(1); return; }
    if (mod && e.shiftKey && (e.key === 'b' || e.key === 'B')) { e.preventDefault(); unwrapAt(ta.selectionStart); return; }
    if (mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const up = e.key === 'ArrowUp';
      const step = state.settings.weightStep || 0.05;
      let g = findGroups(ta.value).find((g) => ta.selectionStart >= g.start && ta.selectionStart <= g.end);
      if (!g) { g = wrap(1); if (!g) return; }
      setWeight(g, g.weight + (up ? step : -step));
      return;
    }
    if (mod && e.key === ' ') { e.preventDefault(); updateAc(true); }
    if (e.key === 'Enter' && mod) { /* Ctrl+Enter = generate, handled globally */ }
  });
  ta.addEventListener('input', () => { changed(); updateAc(); });
  ta.addEventListener('scroll', () => { back.scrollTop = ta.scrollTop; });
  ta.addEventListener('focus', () => { lastEditor = api; if (state.settings.autocomplete) loadTags(); });
  ta.addEventListener('blur', hideGroupTip);
  ta.addEventListener('blur', () => setTimeout(closeAc, 150));
  ta.addEventListener('click', () => closeAc());

  // --------------------------------------------------------- autocomplete
  function currentToken() {
    const pos = ta.selectionStart;
    if (pos !== ta.selectionEnd) return null;
    const text = ta.value;
    let s = pos;
    while (s > 0 && !/[,\n|{}[\]]/.test(text[s - 1]) && text.slice(s - 2, s) !== '::') s--;
    while (s < pos && /\s/.test(text[s])) s++;
    let q = text.slice(s, pos);
    const m = q.match(/^(-?\d+(?:\.\d+)?::)/);
    if (m) { s += m[1].length; q = q.slice(m[1].length); }
    if (q.startsWith('artist:')) { s += 7; q = q.slice(7); }
    // allow replacing the rest of the word after the caret
    let e = pos;
    while (e < text.length && /[^,\n|{}[\]:]/.test(text[e])) e++;
    while (e > pos && /\s/.test(text[e - 1])) e--;
    return { start: s, end: e, q };
  }

  function updateAc(force = false) {
    if (!state.settings.autocomplete) return;
    const tok = currentToken();
    if (!tok || (!force && tok.q.trim().length < 2)) return closeAc();
    loadTags().then(() => {
      const extras = extraSuggest ? extraSuggest(tok.q, ta.value.slice(Math.max(0, tok.start - 2), tok.start)) : [];
      acItems = [...extras, ...searchTags(tok.q, 14 - Math.min(4, extras.length))];
      acRange = tok;
      acSel = 0;
      if (!acItems.length || document.activeElement !== ta) return closeAc();
      if (!ac) { ac = h('div.ac'); document.body.append(ac); }
      drawAc();
      positionAc();
    });
  }
  function drawAc() {
    ac.replaceChildren(...acItems.map((e, i) => {
      if (e.extra) {
        return h('div.ac-item.ac-extra' + (i === acSel ? '.sel' : ''), { title: e.title || '', on: { pointerdown: (ev) => { ev.preventDefault(); accept(e); } } },
          h('span', e.label), h('span.src', e.badge), h('span.cnt', ''));
      }
      const alias = e.a.find((a) => a.startsWith(acRange.q.trim().toLowerCase().replace(/ /g, '_')));
      return h('div.ac-item' + (i === acSel ? '.sel' : ''), {
        on: { pointerdown: (ev) => { ev.preventDefault(); accept(e); } },
      },
      h('span', h('span.cat-' + e.c, e.k), alias && !e.k.startsWith(acRange.q) ? h('span.al', ` ← ${alias.replace(/_/g, ' ')}`) : null),
      h('span.src', e.d && e.e ? 'D·E' : e.d ? 'D' : 'E'),
      h('span.cnt', fmtNum(displayCount(e))));
    }));
    ac.children[acSel]?.scrollIntoView({ block: 'nearest' });
  }
  function positionAc() {
    const c = caretCoords(ta, ta.selectionStart);
    const r = ta.getBoundingClientRect();
    let x = r.left + c.left - ta.scrollLeft, y = r.top + c.top - ta.scrollTop + c.height + 4;
    const ar = ac.getBoundingClientRect();
    if (y + ar.height > innerHeight - 8) y = r.top + c.top - ta.scrollTop - ar.height - 4;
    ac.style.left = clamp(x, 4, innerWidth - ar.width - 4) + 'px';
    ac.style.top = Math.max(4, y) + 'px';
  }
  function accept(e) {
    if (!acRange) return;
    if (e.extra) {
      const start = e.replaceFrom != null ? acRange.start - e.replaceFrom : acRange.start;
      const after = ta.value.slice(acRange.end);
      const ins = e.insert + (/^\s*(,|::|\||\}|\])/.test(after) || e.noComma ? '' : ', ');
      replaceRange(start, acRange.end, ins, start + ins.length);
      closeAc();
      return;
    }
    const text = promptForm(e.n, e.c);
    if (kind === 'character' && assist() && state.settings.tagAutoPlace && bucketsReady()) {
      // drop the typed fragment, then put the tag where it belongs in the order
      const without = (ta.value.slice(0, acRange.start) + ta.value.slice(acRange.end)).replace(/,\s*,/g, ',').replace(/^\s*,\s*|,\s*$/g, '');
      replaceRange(0, ta.value.length, without);
      closeAc();
      placeTag(text);
      return;
    }
    const after = ta.value.slice(acRange.end);
    // closing a weight group / brace or an existing comma: no separator; otherwise ", "
    const ins = text + (/^\s*(,|::|\||\}|\])/.test(after) ? '' : ', ');
    const caret = acRange.start + ins.length;
    replaceRange(acRange.start, acRange.end, ins, caret);
    closeAc();
  }
  function closeAc() { ac?.remove(); ac = null; acItems = []; }

  const api = {
    el, textarea: ta,
    get value() { return ta.value; },
    setValue(v) { if (v !== ta.value) { ta.value = v; render(); autosize(); } },
    insertAtCursor(text) {
      const s = ta.selectionStart ?? ta.value.length, e = ta.selectionEnd ?? s;
      const before = ta.value.slice(0, s);
      const pre = before && !/[,\n]\s*$/.test(before) ? ', ' : '';
      replaceRange(s, e, pre + text, s + pre.length + text.length);
    },
    /** Insert one tag; in character prompts with the assistant on it goes to its place in the order. */
    insertTag(text) {
      if (kind === 'character' && assist() && state.settings.tagAutoPlace && bucketsReady()) placeTag(text);
      else api.insertAtCursor(text);
    },
    wrap: () => wrap(1),
    focus: () => ta.focus(),
    refresh: () => { render(); },
    kind,
  };
  function placeTag(text) {
    const v = ta.value;
    const pl = placementFor(v, text);
    if (!pl) { api.insertAtCursor(text); return; }
    const ins = pl.before ? text + ', ' : ', ' + text;
    const at = pl.at;
    replaceRange(at, at, ins, at + ins.length);
    flash(at + (pl.before ? 0 : 2), at + ins.length - (pl.before ? 2 : 0));
  }
  function flash(a, b) {
    requestAnimationFrame(() => {
      const spans = [...back.querySelectorAll('.tg')];
      // highlight the segment that covers the new tag briefly
      ta.setSelectionRange(b, b);
      for (const sp of spans) if (sp.textContent && ta.value.slice(a, b).includes(sp.textContent.trim())) { sp.classList.add('placed'); setTimeout(() => sp.classList.remove('placed'), 900); }
    });
  }
  editors.add(api);
  if (state.settings.tagAssist) loadBuckets().then(() => render());
  render();
  requestAnimationFrame(autosize);
  new ResizeObserver(() => render()).observe(ta);
  return api;
}

/** Pixel coordinates of a caret position inside a textarea (mirror technique). */
function caretCoords(ta, pos) {
  const cs = getComputedStyle(ta);
  const m = document.createElement('div');
  for (const p of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize']) m.style[p] = cs[p];
  Object.assign(m.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', wordWrap: 'break-word', top: '0', left: '-9999px' });
  m.textContent = ta.value.slice(0, pos);
  const sp = document.createElement('span');
  sp.textContent = ta.value.slice(pos) || '.';
  m.appendChild(sp);
  document.body.appendChild(m);
  const res = { top: sp.offsetTop, left: sp.offsetLeft, height: parseFloat(cs.lineHeight) || 20 };
  m.remove();
  return res;
}

export function isPromptFocused() { return isTyping() && document.activeElement?.closest?.('.pe'); }
