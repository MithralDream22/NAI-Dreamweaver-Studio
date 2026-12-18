// Rebindable hotkeys. Every shortcut is an action with default keys; the user's own keys are stored in
// settings.hotkeys ({ actionId: [binding, …] }). A binding remembers both the character (`key`, e.g. "z")
// and the physical key (`code`, e.g. "KeyZ"): the character wins, so Ctrl+Z means Z on any keyboard layout,
// and the physical key is the fallback for keys whose character the layout changes (a controller or
// keyboard sending "[" gives "ü" on a German layout, but it is still the BracketLeft key).
// Scopes: 'global' (everywhere), 'canvas' (canvas editor), 'tool:<id>' (only with that tool).

import { state, setSettings, events } from './state.js';

const B = (key, code, mods = '') => ({ key, code, ctrl: mods.includes('c'), shift: mods.includes('s'), alt: mods.includes('a') });
const letter = (l, mods) => B(l, 'Key' + l.toUpperCase(), mods);
const digit = (d, mods) => B(String(d), 'Digit' + d, mods);

/** All actions. `hold`: active while the key is held (keyup ends it). `early`: checked before the tool's own keys. */
export const ACTIONS = [
  // general
  { id: 'generate', group: 'General', label: 'Generate', scope: 'global', keys: [B('enter', 'Enter', 'c')], early: true },
  { id: 'undo', group: 'Canvas', label: 'Undo', scope: 'canvas', keys: [letter('z', 'c')], early: true },
  { id: 'redo', group: 'Canvas', label: 'Redo', scope: 'canvas', keys: [letter('y', 'c'), letter('z', 'cs')], early: true },
  { id: 'save', group: 'Canvas', label: 'Save project', scope: 'canvas', keys: [letter('s', 'c')], early: true },
  { id: 'saveAs', group: 'Canvas', label: 'Save project as…', scope: 'canvas', keys: [letter('s', 'cs')], early: true },
  { id: 'open', group: 'Canvas', label: 'Open project', scope: 'canvas', keys: [letter('o', 'c')], early: true },
  { id: 'export', group: 'Canvas', label: 'Export image', scope: 'canvas', keys: [letter('e', 'cs')], early: true },
  { id: 'panHold', group: 'Canvas', label: 'Pan while held', scope: 'canvas', keys: [B(' ', 'Space')], hold: true },
  { id: 'fit', group: 'Canvas', label: 'Fit to view', scope: 'canvas', keys: [letter('f', 's')] },
  { id: 'zoomIn', group: 'Canvas', label: 'Zoom in', scope: 'canvas', keys: [B('+', 'NumpadAdd'), B('=', 'Equal')] },
  { id: 'zoomOut', group: 'Canvas', label: 'Zoom out', scope: 'canvas', keys: [B('-', 'NumpadSubtract'), B('-', 'Minus')] },
  { id: 'sideTab', group: 'Canvas', label: 'Sidebar: prompt ⇄ tool options', scope: 'canvas', keys: [B('tab', 'Tab')] },
  { id: 'maskView', group: 'Canvas', label: 'Show / hide the mask', scope: 'canvas', keys: [letter('h')] },
  // tools
  { id: 'tool.brush', group: 'Tools', label: 'Brush (again: last brush)', scope: 'canvas', keys: [letter('b')] },
  { id: 'tool.fill', group: 'Tools', label: 'Fill bucket', scope: 'canvas', keys: [letter('g')] },
  { id: 'tool.mask', group: 'Tools', label: 'Mask (again: back)', scope: 'canvas', keys: [letter('q')] },
  { id: 'tool.area', group: 'Tools', label: 'Generation area (mask tool)', scope: 'canvas', keys: [letter('a')] },
  { id: 'tool.select', group: 'Tools', label: 'Select (rectangle)', scope: 'canvas', keys: [letter('m')] },
  { id: 'tool.wand', group: 'Tools', label: 'Magic wand', scope: 'canvas', keys: [letter('w')] },
  { id: 'tool.move', group: 'Tools', label: 'Move', scope: 'canvas', keys: [letter('v')] },
  { id: 'tool.text', group: 'Tools', label: 'Text', scope: 'canvas', keys: [letter('t')] },
  { id: 'tool.bubble', group: 'Tools', label: 'Speech bubble', scope: 'canvas', keys: [letter('o')] },
  { id: 'tool.shapes', group: 'Tools', label: 'Shapes', scope: 'canvas', keys: [letter('u')] },
  { id: 'tool.stamps', group: 'Tools', label: 'Stamps', scope: 'canvas', keys: [letter('s')] },
  { id: 'tool.fx', group: 'Tools', label: 'FX', scope: 'canvas', keys: [letter('k')] },
  // brush & mask
  { id: 'sizeDown', group: 'Brush & mask', label: 'Smaller brush (also selection brush)', scope: 'tool:brush|tool:mask|tool:select', keys: [B('[', 'BracketLeft'), B(',', 'Comma')] },
  { id: 'sizeUp', group: 'Brush & mask', label: 'Bigger brush (also selection brush)', scope: 'tool:brush|tool:mask|tool:select', keys: [B(']', 'BracketRight'), B('.', 'Period')] },
  { id: 'eraser', group: 'Brush & mask', label: 'Brush ⇄ eraser', scope: 'tool:brush|tool:mask', keys: [letter('e')] },
  { id: 'pickHold', group: 'Brush & mask', label: 'Quick eyedropper', scope: 'tool:brush', keys: [letter('i')], hold: true },
  { id: 'brush.swap', group: 'Brush & mask', label: 'Swap foreground / background colour', scope: 'tool:brush', keys: [letter('x')] },
  { id: 'brush.reset', group: 'Brush & mask', label: 'Brush: black / white', scope: 'tool:brush', keys: [letter('d')] },
  ...['Taper Pen', 'Hard Ink', 'Soft Air', 'Smudge', 'Eraser', 'Fill', 'Eyedropper'].map((n, i) => (
    { id: `brush.preset${i + 1}`, group: 'Brush & mask', label: `Brush: ${n}`, scope: 'tool:brush', keys: [digit(i + 1)] })),
  { id: 'mask.toggle', group: 'Brush & mask', label: 'Mask: pen ⇄ eraser', scope: 'tool:mask', keys: [letter('x')] },
  { id: 'mask.pen', group: 'Brush & mask', label: 'Mask: pen', scope: 'tool:mask', keys: [letter('p')] },
  ...[25, 50, 100, 150, 200, 250].map((v, i) => (
    { id: `mask.size${i + 1}`, group: 'Brush & mask', label: `Mask size ${v}`, scope: 'tool:mask', keys: [digit(i + 1)] })),
  { id: 'mask.invert', group: 'Brush & mask', label: 'Mask: invert', scope: 'tool:mask', keys: [letter('i', 's')] },
  { id: 'mask.clear', group: 'Brush & mask', label: 'Mask: clear', scope: 'tool:mask', keys: [B('delete', 'Delete'), B('backspace', 'Backspace')] },
  // layers
  { id: 'layer.new', group: 'Layers', label: 'New layer', scope: 'canvas', keys: [letter('n', 'cs')] },
  { id: 'layer.duplicate', group: 'Layers', label: 'Duplicate layer', scope: 'canvas', keys: [letter('j', 'c')] },
  { id: 'layer.group', group: 'Layers', label: 'New group', scope: 'canvas', keys: [letter('g', 'c')] },
  { id: 'layer.mergeDown', group: 'Layers', label: 'Merge down', scope: 'canvas', keys: [letter('e', 'c')] },
  { id: 'layer.transform', group: 'Layers', label: 'Free transform / make object', scope: 'canvas', keys: [letter('t', 'c')] },
];
export const actionById = (id) => ACTIONS.find((a) => a.id === id);

/** Current keys of an action (the user's, else the defaults). */
export function keysOf(id) {
  const own = state.settings.hotkeys?.[id];
  return Array.isArray(own) ? own : actionById(id)?.keys || [];
}
export function setKeys(id, keys) {
  const hk = { ...(state.settings.hotkeys || {}) };
  const def = actionById(id)?.keys || [];
  if (JSON.stringify(keys) === JSON.stringify(def)) delete hk[id]; else hk[id] = keys;
  setSettings({ hotkeys: hk });
}
export const resetAll = () => setSettings({ hotkeys: {} });

const normKey = (k) => (k === ' ' ? ' ' : String(k || '').toLowerCase());
const IGNORE = new Set(['control', 'shift', 'alt', 'meta', 'altgraph', 'capslock', 'os', 'dead', 'unidentified']);
/** A binding from a key event (for recording). Null for a lone modifier. */
export function bindingFromEvent(e) {
  const key = normKey(e.key);
  if (key === 'dead' || key === 'unidentified' || key === 'process') return e.code ? { key: '', code: e.code, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey } : null;
  if (IGNORE.has(key)) return null;
  return { key, code: e.code || '', ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey };
}
const modsMatch = (b, e) => !!b.ctrl === (e.ctrlKey || e.metaKey) && !!b.alt === e.altKey
  // Shift is part of the binding, except where the character already needs it (e.g. "+")
  && (!!b.shift === e.shiftKey || (!b.shift && b.key && b.key.length === 1 && !/[a-z0-9]/.test(b.key)));
const scopeHits = (a, scopes) => a.scope.split('|').some((s) => scopes.includes(s));

/**
 * Find the action for a key event in the active scopes (most specific first). The character is tried
 * on every action before the physical key, so the layout's meaning wins.
 */
export function find(e, scopes, { early = null } = {}) {
  const pool = ACTIONS.filter((a) => scopeHits(a, scopes) && (early == null || !!a.early === early))
    .sort((x, y) => rank(x, scopes) - rank(y, scopes));
  const key = normKey(e.key);
  for (const a of pool) if (keysOf(a.id).some((b) => b.key && b.key === key && modsMatch(b, e))) return a;
  for (const a of pool) if (keysOf(a.id).some((b) => b.code && b.code === e.code && modsMatch(b, e))) return a;
  return null;
}
const rank = (a, scopes) => Math.min(...a.scope.split('|').map((s) => { const i = scopes.indexOf(s); return i < 0 ? 99 : i; }));

/** Is this keyup the end of a held binding of the action? (modifiers may already be released) */
export function releases(e, id) {
  const key = normKey(e.key);
  return keysOf(id).some((b) => (b.key && b.key === key) || (b.code && b.code === e.code));
}

// ------------------------------------------------------------------ display
const CODE_LABEL = { BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Space: 'Space', Enter: 'Enter', NumpadAdd: 'Num +', NumpadSubtract: 'Num −',
  Backquote: '`', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Delete: 'Delete', Backspace: 'Backspace', Escape: 'Esc', Tab: 'Tab' };
export function label(b) {
  if (!b) return '—';
  let k = b.key === ' ' ? 'Space' : b.key;
  if (/^Numpad/.test(b.code) && CODE_LABEL[b.code]) k = CODE_LABEL[b.code];
  else if (!k || k.length > 1) k = CODE_LABEL[b.code] || (b.code || '').replace(/^Key|^Digit/, '') || k;
  if (k.length === 1) k = k.toUpperCase();
  else k = k.replace(/^arrow/i, '').replace(/^\w/, (c) => c.toUpperCase());
  if (/^Arrow/.test(b.code)) k = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }[b.code];
  return [b.ctrl && 'Ctrl', b.alt && 'Alt', b.shift && 'Shift', k].filter(Boolean).join('+');
}
/** Short text of an action's first key for hints, e.g. "X" (or "unset"). */
export const keyText = (id) => label(keysOf(id)[0]).replace(/^—$/, 'unset');
export const sameBinding = (a, b) => !!a && !!b && !!a.ctrl === !!b.ctrl && !!a.shift === !!b.shift && !!a.alt === !!b.alt
  && ((a.key && a.key === b.key) || (a.code && a.code === b.code));
const overlaps = (x, y) => x.scope.split('|').some((s) => y.scope.split('|').includes(s)) || x.scope === 'global' || y.scope === 'global'
  || (x.scope === 'canvas' && y.scope.startsWith('tool:')) || (y.scope === 'canvas' && x.scope.startsWith('tool:'));
/** Other actions that use the same binding where both can be active. */
export function conflicts(id, b) {
  const a = actionById(id);
  return ACTIONS.filter((o) => o.id !== id && overlaps(a, o) && keysOf(o.id).some((k) => sameBinding(k, b)));
}

// ------------------------------------------------------------------ handlers
const handlers = new Map(), releasers = new Map(), held = new Set();
/** Modules register what their actions do: fn(e) — return false to let the key through. Hold actions
 *  also get `release()`, called when the key goes up (or the window loses focus). */
export function on(id, fn, release) { handlers.set(id, fn); if (release) releasers.set(id, release); }
/** A keyup: end the held actions whose key it is. */
export function keyUp(e) {
  for (const id of [...held]) if (releases(e, id)) { held.delete(id); releasers.get(id)?.(); }
}
export function releaseAll() { for (const id of [...held]) { held.delete(id); releasers.get(id)?.(); } }
addEventListener('blur', releaseAll);
/** Run the action matched by a key event; true when it was handled. */
export function dispatch(e, scopes, opts) {
  const a = find(e, scopes, opts);
  if (!a) return false;
  const fn = handlers.get(a.id);
  if (!fn) return false;
  if (a.hold && held.has(a.id)) { e.preventDefault(); return true; }   // key repeat while held
  if (fn(e) === false) return false;
  if (a.hold) held.add(a.id);
  e.preventDefault();
  events.emit('hotkey', a.id);
  return true;
}
