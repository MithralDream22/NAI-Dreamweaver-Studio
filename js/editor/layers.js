// Layers — an editable object layer above the image (port of the Layers userscript).
// Objects stay editable until you commit them; brush strokes always go under them.

import { h, clear, makeCanvas, promptDialog, toast } from '../util.js';
import { slider, switchEl } from '../ui/widgets.js';
import { drawObj, objBounds, bakeObj, makeObj } from './editor.js';
import { createTransformer, transformButtons } from './transform.js';

let E = null, selId = null, transformer = null;
const sel = () => E.doc.objects.find((o) => o.id === selId) || null;
const snapshot = () => E.doc.objects.map((o) => ({ ...o }));
function restore(list) { E.doc.objects = list.map((o) => ({ ...o })); if (!sel()) selId = null; E.requestDraw(); E.refreshPanel(); }

/** Wrap a change to the object list as one undo step. */
function change(label, fn) {
  const before = snapshot();
  fn();
  const after = snapshot();
  E.pushCustom(() => restore(before), () => restore(after), label);
  E.requestDraw(); E.refreshPanel(); hud();
}

function hitTest(p) {
  for (let i = E.doc.objects.length - 1; i >= 0; i--) {
    const o = E.doc.objects[i];
    if (!o.visible) continue;
    const dx = p.x - o.cx, dy = p.y - o.cy, c = Math.cos(-o.rot), s = Math.sin(-o.rot);
    const lx = (dx * c - dy * s) / o.sx + o.canvas.width / 2, ly = (dx * s + dy * c) / o.sy + o.canvas.height / 2;
    if (lx < 0 || ly < 0 || lx >= o.canvas.width || ly >= o.canvas.height) continue;
    const a = o.canvas.getContext('2d', { willReadFrequently: true }).getImageData(lx | 0, ly | 0, 1, 1).data[3];
    if (a > 10) return o;
  }
  return null;
}

function hud() {
  if (E.tool?.id !== 'layers') return;
  const o = sel();
  if (!o) { E.setHud(null); return; }
  const b = objBounds(o);
  E.setHud([...transformButtons(E, o, () => E.refreshPanel()),
    h('button.btn.primary', { title: 'Commit into image (Enter)', on: { click: commitSel } }, '⬇ Commit'),
    h('button.btn', { title: 'Delete (Del)', on: { click: delSel } }, '🗑')], { x: b.x + b.w / 2, y: b.y + b.h });
}

function commitSel() {
  const o = sel();
  if (!o) return;
  const before = snapshot();
  const r = objBounds(o);
  bakeObj(o, 'Commit object');            // pushes an image entry
  const imgEntry = E.undoStack.pop();
  E.doc.objects = E.doc.objects.filter((x) => x !== o);
  selId = null;
  const after = snapshot();
  E.pushCustom(() => { applyRect(imgEntry, 'before'); restore(before); }, () => { applyRect(imgEntry, 'after'); restore(after); }, 'Commit object');
  E.refreshPanel(); hud(); E.requestDraw();
}
function commitAll() {
  const vis = E.doc.objects.filter((o) => o.visible);
  if (!vis.length) return;
  const before = snapshot();
  const commit = E.beginEdit('image');
  const ctx = E.ctx('image');
  for (const o of vis) drawObj(ctx, o);
  commit('Commit all');
  const imgEntry = E.undoStack.pop();
  E.doc.objects = E.doc.objects.filter((o) => !o.visible);
  selId = null;
  const after = snapshot();
  E.pushCustom(() => { applyRect(imgEntry, 'before'); restore(before); }, () => { applyRect(imgEntry, 'after'); restore(after); }, 'Commit all');
  E.refreshPanel(); hud(); E.requestDraw();
}
function applyRect(en, which) {
  const x = E.ctx(en.target);
  x.save(); x.globalCompositeOperation = 'copy'; x.drawImage(en[which], en.x, en.y); x.restore();
}
function delSel() { const o = sel(); if (o) change('Delete object', () => { E.doc.objects = E.doc.objects.filter((x) => x !== o); selId = null; }); }

export const layersTool = {
  id: 'layers', icon: '▤', label: 'Layers', key: 'L', cursor: 'default', allowMouse: true,
  help: 'Objects on the layer stay editable. Click to select, drag to move, handles to scale and rotate. Enter commits the selected object into the image. Uncommitted visible objects are included when you generate.',
  init(e) {
    E = e;
    transformer = createTransformer(E, sel, () => hud());
    E.on('toLayer', (obj) => {
      change('To layer', () => { obj.name = obj.name || 'Object'; E.doc.objects.push(obj); selId = obj.id; });
      E.setTool('layers');
    });
    E.on('doc', () => { selId = null; });
  },
  activate() { hud(); },
  deactivate() { E.setHud(null); },
  onDown(p) {
    if (sel() && transformer.down(p)) { this._before = snapshot(); return; }
    const o = hitTest(p);
    selId = o?.id || null;
    E.refreshPanel(); hud();
    if (o && transformer.down(p)) this._before = snapshot();
  },
  onMove(p) { transformer.move(p, E.keys); },
  onHover(p) { document.querySelector('.ed-view').style.cursor = transformer.cursorAt(p) || (hitTest(p) ? 'pointer' : 'default'); },
  onUp() {
    if (transformer.up() && this._before) {
      const before = this._before, after = snapshot();
      this._before = null;
      E.pushCustom(() => restore(before), () => restore(after), 'Transform object');
      hud(); E.refreshPanel();
    }
  },
  onKey(e) {
    const o = sel();
    if (!o) return false;
    if (e.key === 'Enter') { commitSel(); return true; }
    if (e.key === 'Delete' || e.key === 'Backspace') { delSel(); return true; }
    if (e.key === 'PageUp' || e.key === 'PageDown') { move(o, e.key === 'PageUp' ? 1 : -1); return true; }
    if (e.key.startsWith('Arrow')) {
      const s = e.shiftKey ? 10 : 1;
      change('Nudge', () => { if (e.key === 'ArrowLeft') o.cx -= s; if (e.key === 'ArrowRight') o.cx += s; if (e.key === 'ArrowUp') o.cy -= s; if (e.key === 'ArrowDown') o.cy += s; });
      return true;
    }
    return false;
  },
  drawOverlay(ctx) { if (sel()) transformer.draw(ctx); },
  panel(el) {
    const o = sel();
    el.append(switchEl('Show object layer', E.layersVisible !== false, (v) => { E.layersVisible = v; E.requestDraw(); }, 'Hide objects temporarily, e.g. to paint underneath'));
    const list = h('div.layer-list');
    [...E.doc.objects].reverse().forEach((ob) => {
      const th = makeCanvas(32, 32), tx = th.getContext('2d');
      const k = Math.min(32 / ob.canvas.width, 32 / ob.canvas.height);
      tx.drawImage(ob.canvas, (32 - ob.canvas.width * k) / 2, (32 - ob.canvas.height * k) / 2, ob.canvas.width * k, ob.canvas.height * k);
      const name = h('span.grow', ob.name);
      name.addEventListener('dblclick', async () => { const n = await promptDialog('Rename object', ob.name); if (n) change('Rename', () => { ob.name = n; }); });
      list.append(h('div.layer-row' + (ob.id === selId ? '.sel' : ''), { on: { click: () => { selId = ob.id; E.refreshPanel(); hud(); E.requestDraw(); } } },
        th, name,
        h('button.icon-btn.sm', { title: ob.visible ? 'Hide' : 'Show', on: { click: (e) => { e.stopPropagation(); change('Visibility', () => { ob.visible = !ob.visible; }); } } }, ob.visible ? '👁' : '◌')));
    });
    if (!E.doc.objects.length) list.append(h('p.small.muted', 'No objects yet. Use Cut→Layer / Copy→Layer in Select, “To layer” on a floating object, or drop an image here.'));
    el.append(h('div.label', 'Objects (top first)'), list);
    if (o) {
      el.append(h('div.card.col',
        slider('Opacity', 0, 1, 0.01, o.opacity, (v) => { o.opacity = v; E.requestDraw(); }),
        h('div.row.wrap',
          h('button.btn.small', { title: 'Bring forward (Page Up)', on: { click: () => move(o, 1) } }, '▲'),
          h('button.btn.small', { title: 'Send backward (Page Down)', on: { click: () => move(o, -1) } }, '▼'),
          h('button.btn.small', { on: { click: () => change('Duplicate', () => { const d = { ...o, id: Math.random().toString(36).slice(2), name: o.name + ' copy', cx: o.cx + 16, cy: o.cy + 16 }; E.doc.objects.push(d); selId = d.id; }) } }, '⧉ Duplicate'),
          h('button.btn.small.danger', { on: { click: delSel } }, '🗑 Delete')),
        h('div.row.wrap', ...transformButtons(E, o, () => E.refreshPanel()))));
    }
    el.append(h('div.row.wrap',
      h('button.btn.small.primary', { disabled: !o, on: { click: commitSel } }, '⬇ Commit into image'),
      h('button.btn.small', { disabled: !E.doc.objects.length, on: { click: commitAll } }, '⬇ Commit all')));
  },
};

function move(o, dir) {
  change('Reorder', () => {
    const a = E.doc.objects, i = a.indexOf(o), j = i + dir;
    if (j < 0 || j >= a.length) return;
    [a[i], a[j]] = [a[j], a[i]];
  });
}
