// Small DOM + data helpers shared by every module.

// Element.append / replaceChildren ignore null / undefined / false children, so UI code can use
// `cond ? node : null` freely (the native methods would insert the text "null").
for (const proto of [Element.prototype, DocumentFragment.prototype]) {
  for (const name of ['append', 'replaceChildren']) {
    const native = proto[name];
    proto[name] = function (...nodes) { return native.apply(this, nodes.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false)); };
  }
}

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function debounce(fn, ms = 250) {
  let t = 0;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

/** h('div.cls#id', {props, on:{click}}, ...children) */
export function h(sel, props, ...kids) {
  if (props == null || typeof props !== 'object' || props instanceof Node || Array.isArray(props)) {
    if (props !== undefined && props !== null) kids.unshift(props);
    props = {};
  }
  const m = sel.match(/^([a-z0-9-]*)((?:[.#][\w-]+)*)$/i);
  const el = document.createElement((m && m[1]) || 'div');
  if (m && m[2]) {
    for (const part of m[2].match(/[.#][\w-]+/g)) {
      if (part[0] === '.') el.classList.add(part.slice(1));
      else el.id = part.slice(1);
    }
  }
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    if (v === false) { if (k in el && k !== 'on') el[k] = false; continue; }
    if (k === 'on') { for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn); }
    else if (k === 'style' && typeof v === 'object') { for (const [sk, sv] of Object.entries(v)) { if (sv == null) continue; if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; } }
    else if (k === 'class') el.className += ' ' + v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list' && k !== 'form') { try { el[k] = v; } catch { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, kids);
  return el;
}

export function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

export function isTyping(target = document.activeElement) {
  if (!target) return false;
  const t = target.tagName;
  return t === 'TEXTAREA' || (t === 'INPUT' && !['range', 'checkbox', 'radio', 'button', 'color'].includes(target.type)) || target.isContentEditable;
}

// ------------------------------------------------------------------ events

export class Emitter {
  constructor() { this._l = new Map(); }
  on(ev, fn) { if (!this._l.has(ev)) this._l.set(ev, new Set()); this._l.get(ev).add(fn); return () => this.off(ev, fn); }
  off(ev, fn) { this._l.get(ev)?.delete(fn); }
  emit(ev, ...a) { for (const fn of [...(this._l.get(ev) || [])]) { try { fn(...a); } catch (e) { console.error(e); } } }
}
export const bus = new Emitter();

// ------------------------------------------------------------------ toasts & dialogs

/** Toasts sit over the picture, away from the bars of buttons: at the top of the image view, or above
 *  the status line of the canvas. */
function placeToasts(root) {
  const ed = document.getElementById('editor');
  const view = ed && !ed.hidden ? ed.querySelector('.ed-view') : document.querySelector('.viewer');
  const st = root.style;
  if (!view || !view.offsetWidth) { st.left = '50%'; st.top = 'auto'; st.bottom = '16px'; return; }
  const r = view.getBoundingClientRect();
  st.left = Math.round(r.left + r.width / 2) + 'px';
  if (ed && !ed.hidden) { st.top = 'auto'; st.bottom = Math.round(innerHeight - r.bottom + 40) + 'px'; }
  else { st.bottom = 'auto'; st.top = Math.round(r.top + 14) + 'px'; }
}
export function toast(msg, opts = {}) {
  const root = document.getElementById('toasts');
  const kind = opts.kind || 'info';
  const t = h('div.toast.' + kind + (opts.action ? '.has-action' : ''), h('span', msg));
  if (opts.action) t.append(h('button.btn.small', { on: { click: () => { opts.action.fn(); t.remove(); } } }, opts.action.label));
  t.addEventListener('click', (e) => { if (e.target === t) t.remove(); });
  placeToasts(root);
  root.append(t);
  setTimeout(() => t.classList.add('out'), opts.ms || (kind === 'error' ? 7000 : 3200));
  setTimeout(() => t.remove(), (opts.ms || (kind === 'error' ? 7000 : 3200)) + 400);
  return t;
}

/** Generic modal. Returns {el, close, body}. */
export function modal(title, body, opts = {}) {
  const root = document.getElementById('modal-root');
  const close = () => { wrap.remove(); opts.onClose?.(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape' && root.lastElementChild === wrap && !document.querySelector('.ac, .popup-menu')) { e.stopPropagation(); close(); } };
  const card = h('div.modal' + (opts.wide ? '.wide' : '') + (opts.cls ? '.' + opts.cls : ''),
    h('header.modal-head', h('h2', title), h('button.icon-btn', { title: 'Close (Esc)', on: { click: close } }, '✕')),
    h('div.modal-body', body),
    opts.footer ? h('footer.modal-foot', opts.footer) : null);
  const wrap = h('div.modal-wrap', { on: { pointerdown: (e) => { if (e.target === wrap && !opts.sticky) close(); } } }, card);
  root.append(wrap);
  document.addEventListener('keydown', onKey, true);
  return { el: card, close, body: card.querySelector('.modal-body') };
}

export function confirmDialog(text, okLabel = 'OK', danger = false) {
  return new Promise((res) => {
    let done = false;
    const m = modal('Please confirm', h('p', text), {
      onClose: () => { if (!done) res(false); },
      footer: [
        h('button.btn', { on: { click: () => { done = true; res(false); m.close(); } } }, 'Cancel'),
        h('button.btn.' + (danger ? 'danger' : 'primary'), { on: { click: () => { done = true; res(true); m.close(); } } }, okLabel)
      ]
    });
  });
}

export function promptDialog(title, value = '', placeholder = '') {
  return new Promise((res) => {
    let done = false;
    const inp = h('input.field', { value, placeholder });
    const ok = () => { done = true; res(inp.value); m.close(); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
    const m = modal(title, inp, {
      onClose: () => { if (!done) res(null); },
      footer: [h('button.btn', { on: { click: () => m.close() } }, 'Cancel'), h('button.btn.primary', { on: { click: ok } }, 'OK')]
    });
    setTimeout(() => { inp.focus(); inp.select(); }, 30);
  });
}

/** Small popup menu anchored at a point or element. items: [{label, fn, danger, sep}] */
export function popupMenu(anchor, items) {
  document.querySelectorAll('.popup-menu').forEach((m) => m.remove());
  const menu = h('div.popup-menu');
  for (const it of items) {
    if (it.sep) { menu.append(h('hr')); continue; }
    menu.append(h('button' + (it.danger ? '.danger' : ''), { disabled: it.disabled, on: { click: () => { menu.remove(); it.fn(); } } }, it.label));
  }
  document.body.append(menu);
  let x, y;
  if (anchor instanceof Element) { const r = anchor.getBoundingClientRect(); x = r.left; y = r.bottom + 4; }
  else { x = anchor.x; y = anchor.y; }
  const mr = menu.getBoundingClientRect();
  menu.style.left = clamp(x, 4, innerWidth - mr.width - 4) + 'px';
  menu.style.top = clamp(y, 4, innerHeight - mr.height - 4) + 'px';
  const off = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('pointerdown', off, true); } };
  setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
  return menu;
}

/** Anchored popover panel (closes on outside click / Escape). Returns {el, close}. */
export function popover(anchor, content, { cls = '', onClose } = {}) {
  document.querySelectorAll('.popover').forEach((m) => m._close?.());
  const el = h('div.popover' + cls, content);
  document.body.append(el);
  const place = () => {
    const r = anchor.getBoundingClientRect(), mr = el.getBoundingClientRect();
    let y = r.bottom + 6;
    if (y + mr.height > innerHeight - 4) y = Math.max(4, r.top - mr.height - 6);
    el.style.left = clamp(r.left, 4, innerWidth - mr.width - 4) + 'px';
    el.style.top = y + 'px';
  };
  place();
  const off = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target) && !e.target.closest?.('.popup-menu')) close(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  function close() { el.remove(); document.removeEventListener('pointerdown', off, true); document.removeEventListener('keydown', esc, true); anchor.classList.remove('open'); onClose?.(); }
  el._close = close;
  anchor.classList.add('open');
  setTimeout(() => { document.addEventListener('pointerdown', off, true); document.addEventListener('keydown', esc, true); }, 0);
  return { el, close, place };
}

// ------------------------------------------------------------------ files & images

/** Save a file. In the desktop app this writes natively (auto: straight into the images folder). */
/** Save a file into the download folder (see downloads.js); ask=true shows a save dialog. */
export async function downloadBlob(blob, name, opts = {}) {
  const m = await import('./downloads.js');
  return m.saveDownload(blob, name, opts);
}

export function pickFiles(accept = 'image/*', multiple = false) {
  return new Promise((res) => {
    const inp = h('input', { type: 'file', accept, multiple });
    inp.addEventListener('change', () => res([...inp.files]));
    inp.click();
  });
}

export function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1]);
    r.onerror = rej;
    r.readAsDataURL(blob);
  });
}

export function base64ToBlob(b64, type = 'image/png') {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Blob([u], { type });
}

export function bytesToBase64(u8) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  return btoa(s);
}

export function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('Could not load image'));
    img.src = src instanceof Blob ? URL.createObjectURL(src) : src;
  });
}

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function ctx2d(c, opts) { return c.getContext('2d', opts || { willReadFrequently: false }); }

export function cloneCanvas(src) {
  const c = makeCanvas(src.width, src.height);
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}

export function canvasToBlob(c, type = 'image/png', q) {
  return new Promise((res) => c.toBlob(res, type, q));
}

export async function canvasToBase64(c) { return blobToBase64(await canvasToBlob(c)); }

export async function blobToCanvas(blob) {
  const bmp = await createImageBitmap(blob);
  const c = makeCanvas(bmp.width, bmp.height);
  c.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close?.();
  return c;
}

/** High quality downscale (repeated halving) */
export function resizeCanvas(src, w, h) {
  let cur = src;
  while (cur.width / 2 >= w && cur.height / 2 >= h) {
    const n = makeCanvas(Math.round(cur.width / 2), Math.round(cur.height / 2));
    const x = n.getContext('2d'); x.imageSmoothingQuality = 'high';
    x.drawImage(cur, 0, 0, n.width, n.height);
    cur = n;
  }
  const out = makeCanvas(w, h);
  const x = out.getContext('2d'); x.imageSmoothingQuality = 'high';
  x.drawImage(cur, 0, 0, w, h);
  return out;
}

export async function thumbBlob(canvasOrBlob, max = 256) {
  const c = canvasOrBlob instanceof Blob ? await blobToCanvas(canvasOrBlob) : canvasOrBlob;
  const s = Math.min(1, max / Math.max(c.width, c.height));
  return canvasToBlob(resizeCanvas(c, Math.max(1, Math.round(c.width * s)), Math.max(1, Math.round(c.height * s))), 'image/webp', 0.85);
}

export function hexToRgb(hex) {
  let s = String(hex || '#000').replace('#', '');
  if (s.length === 3) s = s.split('').map((c) => c + c).join('');
  const n = parseInt(s.slice(0, 6), 16) || 0;
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
}
export function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let hh = 0;
  if (d) {
    if (mx === r) hh = ((g - b) / d) % 6; else if (mx === g) hh = (b - r) / d + 2; else hh = (r - g) / d + 4;
    hh *= 60; if (hh < 0) hh += 360;
  }
  return { h: hh, s: mx ? d / mx : 0, v: mx };
}
export function hsvToRgb(hh, s, v) {
  const c = v * s, x = c * (1 - Math.abs(((hh / 60) % 2) - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (hh < 60) [r, g, b] = [c, x, 0]; else if (hh < 120) [r, g, b] = [x, c, 0]; else if (hh < 180) [r, g, b] = [0, c, x];
  else if (hh < 240) [r, g, b] = [0, x, c]; else if (hh < 300) [r, g, b] = [x, 0, c]; else [r, g, b] = [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

export function fmtNum(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k';
  return String(n);
}

// ------------------------------------------------------------------ persistence (localStorage)

export function lsGet(key, fallback) {
  try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
}
export function lsSet(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { console.warn('localStorage full?', e); }
}
/** Merges stored values into `obj` and saves it on every change via the returned save(). */
export function persisted(key, obj) {
  const saved = lsGet(key, null);
  if (saved && typeof saved === 'object') {
    for (const k of Object.keys(obj)) if (k in saved) obj[k] = saved[k];
  }
  const save = debounce(() => lsSet(key, obj), 150);
  return save;
}
