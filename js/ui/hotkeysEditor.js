// Settings → Hotkeys: rebind every shortcut, and plan an 8BitDo Micro (keyboard mode) as a remote —
// held sideways, turned 90° counter-clockwise. The controller sends keystrokes (also through Weylus from
// a tablet), so each of its buttons is "a key": pick what a button should do, then either program the
// shown key into the button with 8BitDo Ultimate Software, or press the button to teach the app the key
// it already sends.

import { h, clear, modal, toast, confirmDialog } from '../util.js';
import { state, setSettings } from '../state.js';
import { seg, select } from './widgets.js';
import * as hk from '../hotkeys.js';

// ------------------------------------------------------------------ recording a key
let recording = null;
/** Wait for the next key combination (Esc cancels). Resolves with a binding or null. */
function recordKey(onLive) {
  if (recording) recording.cancel();
  return new Promise((resolve) => {
    const finish = (b) => { removeEventListener('keydown', onKey, true); recording = null; resolve(b); };
    const onKey = (e) => {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      if (e.key === 'Escape' && !e.ctrlKey && !e.shiftKey && !e.altKey) { finish(null); return; }
      const b = hk.bindingFromEvent(e);
      if (!b) { onLive?.([e.ctrlKey || e.metaKey ? 'Ctrl' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : ''].filter(Boolean).join('+') + '+…'); return; }
      finish(b);
    };
    addEventListener('keydown', onKey, true);
    recording = { cancel: () => finish(null) };
  });
}

/** Give a key to an action; if other actions use it, offer to move it. */
async function assign(id, b, { replace = null } = {}) {
  const others = hk.conflicts(id, b);
  if (others.length) {
    const ok = await confirmDialog(`${hk.label(b)} is already used for “${others.map((o) => o.label).join('”, “')}”. Use it for “${hk.actionById(id).label}” instead?`, 'Move the key');
    if (!ok) return false;
    for (const o of others) hk.setKeys(o.id, hk.keysOf(o.id).filter((k) => !hk.sameBinding(k, b)));
  }
  let keys = hk.keysOf(id).filter((k) => !hk.sameBinding(k, b));
  if (replace != null) keys = keys.map((k, i) => (i === replace ? b : k));
  if (replace == null || replace >= keys.length) keys.push(b);
  hk.setKeys(id, keys.slice(0, 4));
  return true;
}

// ------------------------------------------------------------------ list
function listView(el, rerender) {
  const filter = h('input.field', { placeholder: 'Search actions or keys…', type: 'search' });
  const list = h('div.hk-list');
  const draw = () => {
    clear(list);
    const q = filter.value.trim().toLowerCase();
    let group = null;
    for (const a of hk.ACTIONS) {
      const keys = hk.keysOf(a.id);
      if (q && !a.label.toLowerCase().includes(q) && !keys.some((k) => hk.label(k).toLowerCase().includes(q))) continue;
      if (a.group !== group) { group = a.group; list.append(h('div.hk-group', group)); }
      const custom = Array.isArray(state.settings.hotkeys?.[a.id]);
      const chips = h('div.hk-keys');
      keys.forEach((b, i) => {
        const chip = h('button.hk-chip', { title: 'Click, then press the new key(s) — Esc cancels' }, hk.label(b));
        chip.addEventListener('click', async () => {
          chip.classList.add('rec'); chip.textContent = 'Press keys…';
          const nb = await recordKey((t) => { chip.textContent = t; });
          if (nb) await assign(a.id, nb, { replace: i });
          draw();
        });
        chips.append(h('span.hk-chipwrap', chip, h('button.hk-x', { title: 'Remove this key', on: { click: () => { hk.setKeys(a.id, keys.filter((_, j) => j !== i)); draw(); } } }, '×')));
      });
      const add = h('button.hk-add', { title: 'Add a key for this action' }, keys.length ? '＋' : '＋ Set key');
      add.addEventListener('click', async () => {
        add.classList.add('rec'); add.textContent = 'Press keys…';
        const nb = await recordKey((t) => { add.textContent = t; });
        if (nb) await assign(a.id, nb);
        draw();
      });
      chips.append(add);
      list.append(h('div.hk-row' + (custom ? '.custom' : ''),
        h('span.hk-label', a.label, a.hold ? h('span.small.muted', ' (hold)') : null),
        chips,
        h('button.icon-btn.sm' + (custom ? '' : '.invisible'), { title: 'Back to the default keys', on: { click: () => { hk.setKeys(a.id, a.keys); draw(); } } }, '↺')));
    }
    if (!list.childElementCount) list.append(h('p.small.muted', 'Nothing found.'));
  };
  filter.addEventListener('input', draw);
  draw();
  el.append(
    h('p.small.muted', 'Click a key to change it, ＋ to add another one, × to remove it. Letters and shortcuts follow your keyboard layout; keys whose character the layout changes (like [ on a German keyboard) still work by their position. Brush & mask keys only act with that tool.'),
    h('div.row', filter, h('span.grow'), h('button.btn.small', { on: { click: async () => { if (await confirmDialog('Reset every hotkey to its default?', 'Reset all')) { hk.resetAll(); rerender(); } } } }, '↺ Reset all')),
    list);
}

// ------------------------------------------------------------------ 8BitDo Micro remote
// Button positions on the controller held normally (landscape 420×240, D-pad left, A/B/X/Y right,
// shoulder buttons on the top edge). Shown turned 90° counter-clockwise: x' = y, y' = 420 − x.
export const MICRO = [
  { id: 'up', name: 'D-pad Up', x: 95, y: 92, kind: 'dpad' }, { id: 'down', name: 'D-pad Down', x: 95, y: 158, kind: 'dpad' },
  { id: 'left', name: 'D-pad Left', x: 62, y: 125, kind: 'dpad' }, { id: 'right', name: 'D-pad Right', x: 128, y: 125, kind: 'dpad' },
  { id: 'x', name: 'X', x: 325, y: 88, kind: 'face' }, { id: 'a', name: 'A', x: 362, y: 125, kind: 'face' },
  { id: 'b', name: 'B', x: 325, y: 162, kind: 'face' }, { id: 'y', name: 'Y', x: 288, y: 125, kind: 'face' },
  { id: 'minus', name: '− (Select)', x: 180, y: 92, kind: 'small' }, { id: 'plus', name: '+ (Start)', x: 240, y: 92, kind: 'small' },
  { id: 'star', name: '★ (Capture)', x: 180, y: 170, kind: 'small' }, { id: 'home', name: 'Home', x: 240, y: 170, kind: 'small', note: 'Home also switches the controller on (hold: off).' },
  { id: 'l2', name: 'L2', x: 52, y: 10, kind: 'shoulder' }, { id: 'l', name: 'L', x: 122, y: 10, kind: 'shoulder' },
  { id: 'r', name: 'R', x: 298, y: 10, kind: 'shoulder' }, { id: 'r2', name: 'R2', x: 368, y: 10, kind: 'shoulder' },
];
const rot = (b) => ({ x: b.y, y: 420 - b.x });
// which buttons get their label in the left column (the rest go right)
const LEFT = new Set(['r2', 'r', 'x', 'plus', 'minus', 'up', 'l', 'l2']);
// a starting layout built around the most used keys: eyedropper, zoom, pan, undo/redo, colour swap, brush ⇄ eraser.
// Held sideways: X left, A top, B right, Y bottom; the D-pad's Right points up; L/L2 and R/R2 on the left edge.
const SUGGESTED = { x: 'undo', b: 'redo', a: 'brush.swap', y: 'eraser', right: 'zoomIn', left: 'zoomOut', up: 'sizeDown', down: 'sizeUp',
  r: 'pickHold', l: 'panHold', r2: 'tool.mask', l2: 'fit', minus: 'sideTab', plus: 'generate', star: 'tool.brush' };

const remote = () => state.settings.remote || {};
const saveRemote = (r) => setSettings({ remote: r });
/** The key a button should send: what it was taught, else the action's simplest current key. */
function keyFor(btn) {
  const r = remote()[btn.id];
  if (!r?.action) return null;
  if (r.binding && hk.keysOf(r.action).some((k) => hk.sameBinding(k, r.binding))) return { b: r.binding, learned: true };
  const keys = hk.keysOf(r.action);
  // easiest to program: a plain letter/digit/arrow key, then any key without modifiers
  const score = (k) => (k.ctrl || k.alt || k.shift ? 4 : 0) + (/^(Key|Digit|Arrow|F\d)/.test(k.code) ? 0 : /^Numpad/.test(k.code) ? 2 : 1);
  const simple = [...keys].sort((u, v) => score(u) - score(v))[0];
  return simple ? { b: simple, learned: false } : null;
}

function remoteView(el) {
  let sel = null;
  const pad = h('div.micro');
  const side = h('div.micro-side');
  const table = h('div.micro-table');
  const actionOpts = [['', '— nothing —'], ...hk.ACTIONS.map((a) => [a.id, `${a.group}: ${a.label}`])];

  function drawPad() {
    clear(pad);
    const tags = [];
    pad.append(h('div.micro-body'), h('div.micro-dpad'), h('div.micro-logo', '8BitDo'));
    for (const b of MICRO) {
      const p = rot(b), r = remote()[b.id], k = keyFor(b);
      const a = r?.action && hk.actionById(r.action);
      const btn = h(`button.mb.${b.kind}${sel === b.id ? '.on' : ''}${a ? '.set' : ''}`, {
        style: { left: p.x + 'px', top: p.y + 'px' }, title: `${b.name}${a ? ' — ' + a.label : ''}`,
        on: { click: () => { sel = b.id; drawAll(); } },
      }, b.kind === 'dpad' ? '' : b.name.split(' ')[0]);
      pad.append(btn);
      if (a) tags.push({ b, p, el: h('div.mb-tag' + (k?.learned ? '' : '.todo') + (sel === b.id ? '.on' : ''), { on: { click: () => { sel = b.id; drawAll(); } } }, a.label, h('b', k ? hk.label(k.b) : 'no key')) });
    }
    // labels in a column on each side, pushed apart so they never overlap; a line leads to the button
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'micro-lines');
    for (const side of ['l', 'r']) {
      const col = tags.filter((t) => LEFT.has(t.b.id) === (side === 'l')).sort((u, v) => u.p.y - v.p.y);
      let y = -Infinity;
      col.forEach((t) => { t.y = Math.max(t.p.y, y + 38); y = t.y; });
      const over = y - 410;            // squeeze back up if the last ones run off the bottom
      if (over > 0) for (let i = col.length - 1, lim = 410; i >= 0; i--) { col[i].y = Math.min(col[i].y, lim); lim = col[i].y - 38; }
      for (const t of col) {
        t.el.style.top = t.y + 'px';
        t.el.classList.add(side);
        pad.append(t.el);
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
        const ex = side === 'l' ? -14 : 254;
        line.setAttribute('points', `${t.p.x},${t.p.y} ${side === 'l' ? Math.min(t.p.x, 4) : Math.max(t.p.x, 236)},${t.p.y} ${ex},${t.y}`);
        svg.append(line);
      }
    }
    pad.querySelector('.micro-body').after(svg);
  }
  function drawSide() {
    clear(side);
    const b = MICRO.find((x) => x.id === sel);
    if (!b) {
      side.append(h('p.small.muted', 'Click a button on the controller to choose what it does.'),
        h('p.small.muted', 'Hold the controller sideways with the D-pad at the bottom and the shoulder buttons on the left (turned 90° counter-clockwise). Set its switch to K (keyboard mode).'));
      return;
    }
    const r = { ...(remote()[b.id] || {}) };
    const k = keyFor(b);
    const learn = h('button.btn.small', { title: 'Press the controller button now: the key it sends becomes a hotkey for this action' }, '🎮 Learn from the controller');
    learn.addEventListener('click', async () => {
      if (!r.action) { toast('Choose an action first.'); return; }
      learn.classList.add('rec'); learn.textContent = `Press ${b.name} on the controller…`;
      const nb = await recordKey((t) => { learn.textContent = t; });
      if (nb && await assign(r.action, nb)) { saveRemote({ ...remote(), [b.id]: { action: r.action, binding: nb } }); toast(`${b.name} → ${hk.actionById(r.action).label} (${hk.label(nb)})`, { kind: 'ok' }); }
      drawAll();
    });
    side.append(
      h('h3', b.name),
      b.note ? h('p.small.warn-text', b.note) : null,
      h('label.small.muted', 'Action'),
      select(actionOpts, r.action || '', (v) => { const all = { ...remote() }; if (v) all[b.id] = { action: v }; else delete all[b.id]; saveRemote(all); drawAll(); }, '.field'),
      r.action ? h('div.col.micro-key',
        k ? h('div', k.learned ? 'The button sends ' : 'Program the button to send ', h('kbd.big', hk.label(k.b)), k.learned ? ' ✓' : '') : h('div.warn-text', 'This action has no key yet — set one in the list, or learn it from the controller.'),
        h('p.small.muted', k?.learned
          ? 'Learned from the controller: this key is one of the action’s hotkeys.'
          : 'In 8BitDo Ultimate Software (keyboard mode), map this button to the key above, then press “Learn” once to confirm it. The software names keys by the US layout (on a German keyboard Z and Y are swapped), and a button that already sends some other key can simply be learned as it is.'),
        k && (k.b.ctrl || k.b.alt || k.b.shift) && !k.learned ? h('p.small.warn-text', 'If the button can only send single keys, program any free key and use “Learn” — it becomes an extra key for this action.') : null,
        learn) : null);
  }
  function drawTable() {
    clear(table);
    const rows = MICRO.filter((b) => remote()[b.id]?.action);
    if (!rows.length) { table.append(h('p.small.muted', 'No buttons set yet.')); return; }
    table.append(h('table', h('thead', h('tr', h('th', 'Button'), h('th', 'Action'), h('th', 'Key'))),
      h('tbody', rows.map((b) => { const k = keyFor(b); return h('tr', { on: { click: () => { sel = b.id; drawAll(); } } }, h('td', b.name), h('td', hk.actionById(remote()[b.id].action)?.label || '?'), h('td', k ? h('kbd', hk.label(k.b)) : '—', k && !k.learned ? h('span.small.muted', ' to program') : null)); }))));
  }
  function drawAll() { drawPad(); drawSide(); drawTable(); }
  drawAll();
  el.append(
    h('p.small.muted', 'Plan the 8BitDo Micro as a remote. Its buttons send keystrokes in keyboard mode (K), also through Weylus from a tablet, so every button is simply a key here.'),
    h('div.row.wrap',
      h('button.btn.small', { on: { click: async () => { if (Object.keys(remote()).length && !await confirmDialog('Replace the current button plan with the suggested one?', 'Use suggestion')) return; const r = {}; for (const [b, a] of Object.entries(SUGGESTED)) r[b] = { action: a }; saveRemote(r); drawAll(); } } }, '✨ Suggested layout'),
      h('button.btn.small', { on: { click: async () => { if (await confirmDialog('Clear every button of the remote plan? (The hotkeys themselves stay.)', 'Clear')) { saveRemote({}); drawAll(); } } } }, '✕ Clear plan')),
    h('div.micro-wrap', pad, side),
    h('h3', 'Overview'), table);
}

/** Open the hotkey editor ('list' or 'remote'). */
export function openHotkeys(tab = 'list') {
  const body = h('div.col.hk');
  const content = h('div.col');
  const render = () => { clear(content); (tab === 'remote' ? remoteView : listView)(content, render); };
  const tabs = seg([['list', '⌨️ All hotkeys'], ['remote', '🎮 8BitDo Micro remote']], tab, (v) => { tab = v; render(); });
  body.append(tabs, content);
  render();
  modal('Hotkeys', body, { wide: true, onClose: () => recording?.cancel() });
}
