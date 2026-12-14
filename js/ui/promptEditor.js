// Prompt editor: a textarea over a highlight layer.
//  * weight groups  1.15::text::  are tinted by strength
//  * hover a weight group and scroll the wheel to change its strength (± weightStep, default 0.05)
//  * Ctrl+B wraps the selection (or the tag at the caret) in  1::…::
//  * Ctrl+↑ / Ctrl+↓ change the strength of the group at the caret (wrapping first if needed)
//  * Danbooru / e621 tag autocomplete

import { h, clamp, isTyping } from '../util.js';
import { state } from '../state.js';
import { loadTags, searchTags, promptForm, displayCount } from '../tags/tags.js';
import { fmtNum } from '../util.js';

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

function highlight(text) {
  const groups = findGroups(text);
  let html = '', p = 0;
  const plain = (s) => esc(s).replace(/(\{+[^{}]*\}+)/g, '<span class="br">$1</span>').replace(/(\[+[^[\]]*\]+)/g, '<span class="sq">$1</span>');
  groups.forEach((g, gi) => {
    html += plain(text.slice(p, g.start));
    const k = clamp(Math.abs(g.weight - 1) * 0.6 + 0.12, 0.12, 0.7);
    html += `<span class="w ${g.weight >= 1 ? 'up' : 'dn'}" data-gi="${gi}" style="--k:${k}">${esc(text.slice(g.start, g.end))}</span>`;
    p = g.end;
  });
  html += plain(text.slice(p));
  return html + '​\n';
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

export function createPromptEditor({ value = '', onChange, placeholder = '', small = false, label = '' } = {}) {
  const back = h('div.pe-back');
  const ta = h('textarea', { placeholder, spellcheck: false, rows: small ? 2 : 4, 'aria-label': label || placeholder });
  const el = h('div.pe' + (small ? '.small' : ''), back, ta);
  ta.value = value;
  let tip = null, ac = null, acItems = [], acSel = 0, acRange = null;

  const render = () => { back.innerHTML = highlight(ta.value); back.scrollTop = ta.scrollTop; };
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
  el.addEventListener('wheel', (e) => {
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
  el.addEventListener('pointermove', (e) => {
    const hit = document.elementsFromPoint(e.clientX, e.clientY).find((n) => n.classList?.contains('w') && back.contains(n));
    back.querySelectorAll('.hot').forEach((n) => n !== hit && n.classList.remove('hot'));
    if (hit) { hit.classList.add('hot'); el.title = 'Scroll to change strength (Shift = fine)'; } else el.title = '';
  });
  el.addEventListener('pointerleave', () => back.querySelectorAll('.hot').forEach((n) => n.classList.remove('hot')));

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
      acItems = searchTags(tok.q, 14);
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
    const text = promptForm(e.n, e.c);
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
    wrap: () => wrap(1),
    focus: () => ta.focus(),
  };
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
