// Character prompts, positions and the Interactions editor (after NAIWeaver's action interaction sheet).

import { h, clear, popupMenu, modal, uid, clamp, toast } from '../util.js';
import { state, events, touchGen, setGen, newCharacter, saveChunkList } from '../state.js';
import { modelByKey } from '../api/models.js';
import { createPromptEditor } from './promptEditor.js';
import { seg } from './widgets.js';

const charLabel = (c, i) => c.name?.trim() || `Character ${i + 1}`;

/** opts.positions === false: no position controls (the canvas editor has its own all-in-one position view). */
export function charactersPanel(sectionEl, opts = {}) {
  const showPos = opts.positions !== false;
  const root = h('div.col');
  const list = h('div.col');
  const ixWrap = h('div.col');
  const posMode = seg([['ai', "AI's choice"], ['manual', 'Manual positions']], state.gen.useCoords ? 'manual' : 'ai',
    (v) => { setGen({ useCoords: v === 'manual' }); render(); }, '.block');
  const addBtn = h('button.btn.small', { on: { click: (e) => addMenu(e.currentTarget) } }, '＋ Character');
  const ixBtn = h('button.btn.small', { on: { click: () => editInteraction(null) } }, '⇄ Interaction');
  root.append(h('div.row', addBtn, ixBtn, h('span.grow'), opts.extra || h('span.small.muted', { title: 'Characters are sent in this order' }, 'drag ⠿ to reorder')), posMode, list, ixWrap);

  function addMenu(anchor) {
    const add = (prompt) => {
      const max = modelByKey(state.gen.modelKey).caps.maxCharacters;
      if (state.gen.characters.length >= max) { toast(`This model allows up to ${max} characters.`); return; }
      state.gen.characters.push(newCharacter(prompt));
      touchGen('characters'); render();
      setTimeout(() => list.lastElementChild?.querySelector('textarea')?.focus(), 30);
    };
    popupMenu(anchor, [
      { label: '♀ Female', fn: () => add('girl, ') },
      { label: '♂ Male', fn: () => add('boy, ') },
      { label: '◇ Other', fn: () => add('') },
      { sep: true },
      ...(state.chunks.list.some((c) => c.type === 'character') ? state.chunks.list.filter((c) => c.type === 'character').slice(0, 30).map((c) => ({ label: '👤 ' + c.name, fn: () => addFromChunk(c) })) : [{ label: 'No character chunks saved yet', fn: () => {}, disabled: true }]),
    ]);
  }

  function render() {
    const g = state.gen;
    const model = modelByKey(g.modelKey);
    const free = model.caps.freeformPosition;
    posMode.classList.toggle('hidden', !g.characters.length || !showPos);
    posMode.set(g.useCoords ? 'manual' : 'ai');
    clear(list);
    g.characters.forEach((c, i) => list.append(card(c, i, free)));
    renderInteractions();
    sectionEl.setCount?.(g.characters.filter((c) => c.enabled).length || '');
  }

  function card(c, i, free) {
    const g = state.gen;
    const nameInp = h('input.name', { value: c.name || '', placeholder: `Character ${i + 1}`, spellcheck: false });
    nameInp.addEventListener('input', () => { c.name = nameInp.value; touchGen('characters'); renderInteractions(); });
    const en = h('input', { type: 'checkbox', checked: c.enabled, title: 'Include this character' });
    en.addEventListener('change', () => { c.enabled = en.checked; el.classList.toggle('off', !c.enabled); touchGen('characters'); });
    const pe = createPromptEditor({ kind: 'character', value: c.prompt, small: true, placeholder: 'Character prompt…', onChange: (v) => { c.prompt = v; touchGen('characters'); } });
    const uc = createPromptEditor({ kind: 'uc', value: c.uc, small: true, placeholder: 'Character undesired content…', onChange: (v) => { c.uc = v; touchGen('characters'); } });
    const ucWrap = h('div' + (c.uc ? '' : '.hidden'), h('div.label', 'Undesired'), uc.el);
    const handle = h('span.handle', { draggable: true, title: 'Drag to reorder' }, '⠿');
    const el = h('div.char' + (c.enabled ? '' : '.off'),
      h('div.char-head', h('div.char-move', handle,
        h('div.char-arrows',
          h('button', { type: 'button', title: 'Move up', disabled: i === 0, on: { click: () => moveChar(i, -1) } }, '▲'),
          h('button', { type: 'button', title: 'Move down', disabled: i === g.characters.length - 1, on: { click: () => moveChar(i, 1) } }, '▼'))),
        en, nameInp,
        h('button.icon-btn.sm', { title: 'Interaction with another character', on: { click: () => editInteraction(null, c.id) } }, '⇄'),
        h('button.icon-btn.sm', { title: 'Undesired content for this character', on: { click: () => ucWrap.classList.toggle('hidden') } }, '⊘'),
        h('button.icon-btn.sm', { title: 'More', on: { click: (e) => cardMenu(e.currentTarget, c, i) } }, '⋯')),
      h('div.char-body', pe.el, ucWrap, g.useCoords && showPos ? positionPicker(c, i, free) : null));
    // drag reorder
    handle.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-ndws-char', c.id); e.dataTransfer.effectAllowed = 'move'; });
    el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-ndws-char')) { e.preventDefault(); el.classList.add('drag-over'); } });
    el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
    el.addEventListener('drop', (e) => {
      const id = e.dataTransfer.getData('text/x-ndws-char');
      el.classList.remove('drag-over');
      if (!id || id === c.id) return;
      e.preventDefault();
      const arr = state.gen.characters;
      const from = arr.findIndex((x) => x.id === id);
      const [m] = arr.splice(from, 1);
      arr.splice(arr.findIndex((x) => x.id === c.id) + (from < i ? 1 : 0), 0, m);
      touchGen('characters'); render();
    });
    return el;
  }

  function cardMenu(anchor, c, i) {
    const arr = state.gen.characters;
    popupMenu(anchor, [
      { label: '⧉ Duplicate', fn: () => { arr.splice(i + 1, 0, { ...c, id: uid(), name: c.name ? c.name + ' (copy)' : '' }); touchGen('characters'); render(); } },
      { label: '👥 Save as chunk', fn: () => { state.chunks.list.push({ id: uid(), type: 'character', name: c.name || `Character ${i + 1}`, prompt: c.prompt, uc: c.uc, outfits: [], category: '', created: Date.now() }); saveChunkList(); toast('Saved to Chunks.', { kind: 'ok' }); } },
      { sep: true },
      { label: '🗑 Delete', danger: true, fn: () => removeCharacter(c.id) },
    ]);
  }

  function moveChar(i, d) {
    const arr = state.gen.characters, j = i + d;
    if (j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    touchGen('characters'); render();
  }

  function removeCharacter(id) {
    const g = state.gen;
    g.characters = g.characters.filter((x) => x.id !== id);
    for (const it of g.interactions) { it.sources = it.sources.filter((s) => s !== id); it.targets = it.targets.filter((s) => s !== id); }
    g.interactions = g.interactions.filter((it) => it.sources.length + it.targets.length >= 2);
    touchGen('characters'); render();
  }

  function positionPicker(c, i, free) {
    if (!free) {
      const grid = h('div.pos-grid', { title: 'Character position (5×5 grid)' });
      for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
        const cx = 0.1 + x * 0.2, cy = 0.1 + y * 0.2;
        const on = Math.abs(c.x - cx) < 0.05 && Math.abs(c.y - cy) < 0.05;
        grid.append(h('button' + (on ? '.on' : ''), {
          type: 'button', title: `${'ABCDE'[x]}${y + 1}`,
          on: { click: () => { c.x = +cx.toFixed(1); c.y = +cy.toFixed(1); touchGen('characters'); render(); } },
        }));
      }
      return h('div.row', h('span.label', 'Position'), grid);
    }
    // V5: free positioning pad shared by all characters
    const pad = h('div.pos-free', { style: { '--ar': `${state.gen.width}/${state.gen.height}`, maxWidth: '160px' }, title: 'Drag the dot to place this character' });
    state.gen.characters.forEach((o, j) => {
      if (!o.enabled && o !== c) return;
      const dot = h('div.dot' + (o === c ? '.me' : ''), { style: { left: o.x * 100 + '%', top: o.y * 100 + '%' } }, (o.name || '').slice(0, 3) || String(j + 1));
      if (o === c) {
        dot.addEventListener('pointerdown', (e) => {
          e.preventDefault(); dot.setPointerCapture(e.pointerId);
          const move = (ev) => {
            const r = pad.getBoundingClientRect();
            c.x = +clamp((ev.clientX - r.left) / r.width, 0, 1).toFixed(3);
            c.y = +clamp((ev.clientY - r.top) / r.height, 0, 1).toFixed(3);
            dot.style.left = c.x * 100 + '%'; dot.style.top = c.y * 100 + '%';
          };
          const up = () => { dot.removeEventListener('pointermove', move); touchGen('characters'); };
          dot.addEventListener('pointermove', move);
          dot.addEventListener('pointerup', up, { once: true });
        });
      }
      pad.append(dot);
    });
    return h('div.row', { style: { alignItems: 'flex-start' } }, h('span.label', 'Position'), pad);
  }

  // ------------------------------------------------------------- interactions list
  function renderInteractions() {
    const g = state.gen;
    clear(ixWrap);
    if (!g.interactions.length) return;
    const nameOf = (id) => { const i = g.characters.findIndex((c) => c.id === id); return i < 0 ? '?' : charLabel(g.characters[i], i); };
    ixWrap.append(h('div.label', 'Interactions'), h('div.ix-list', g.interactions.map((it) => h('div.ix', { on: { click: () => editInteraction(it) }, title: 'Click to edit' },
      h('span', it.type === 'mutual' ? [...it.sources, ...it.targets].map(nameOf).join(', ') : it.sources.map(nameOf).join(', ')),
      h('span.arrow', it.type === 'mutual' ? '↔' : '→'),
      it.type === 'mutual' ? null : h('span', it.targets.map(nameOf).join(', ')),
      h('span.act', it.action || '…'),
      h('span.grow'),
      h('button.icon-btn.sm', { title: 'Remove', on: { click: (e) => { e.stopPropagation(); g.interactions = g.interactions.filter((x) => x !== it); touchGen('interactions'); renderInteractions(); } } }, '✕')))));
  }

  /** Interaction editor: action tag, direction, participants (multiple sources/targets allowed). */
  function editInteraction(existing, anchorId = null) {
    const g = state.gen;
    if (g.characters.length < 2) { toast('Add at least two characters to set an interaction.'); return; }
    const it = existing ? { ...existing, sources: [...existing.sources], targets: [...existing.targets] } : (() => {
      const a = anchorId || g.characters[0].id;
      const b = g.characters.find((c) => c.id !== a).id;
      return { id: uid(), action: '', type: 'st', sources: [a], targets: [b] };
    })();
    const action = createPromptEditor({ value: it.action, small: true, placeholder: 'Action tag, e.g. hug, holding hands, looking at another', onChange: (v) => { it.action = v.replace(/\n/g, ' '); preview(); } });
    const partyEls = h('div.col');
    const prev = h('div.card.small');
    const dirSeg = seg([['st', 'Source → Target'], ['mutual', 'Mutual ↔']], it.type, (v) => {
      if (v === 'mutual') { it.sources = [...new Set([...it.sources, ...it.targets])]; it.targets = []; }
      else if (!it.targets.length && it.sources.length > 1) it.targets = [it.sources.pop()];
      it.type = v; drawParties(); preview();
    }, '.block');
    const swapBtn = h('button.btn.small', { on: { click: () => { [it.sources, it.targets] = [it.targets, it.sources]; drawParties(); preview(); } } }, '⇆ Swap direction');

    function drawParties() {
      clear(partyEls);
      const chip = (c, i, listName) => {
        const on = it[listName].includes(c.id);
        return h('button.chip' + (on ? '.on' : ''), {
          type: 'button', on: {
            click: () => {
              const other = listName === 'sources' ? 'targets' : 'sources';
              if (on) it[listName] = it[listName].filter((x) => x !== c.id);
              else { it[listName].push(c.id); it[other] = it[other].filter((x) => x !== c.id); }
              drawParties(); preview();
            },
          },
        }, charLabel(c, i));
      };
      if (it.type === 'mutual') {
        partyEls.append(h('div.label', 'Participants'), h('div.party', g.characters.map((c, i) => chip(c, i, 'sources'))));
      } else {
        partyEls.append(h('div.label', 'Source (does the action)'), h('div.party', g.characters.map((c, i) => chip(c, i, 'sources'))),
          h('div.label', 'Target (receives it)'), h('div.party', g.characters.map((c, i) => chip(c, i, 'targets'))), h('div', swapBtn));
      }
    }
    function preview() {
      const a = it.action.trim() || '…';
      clear(prev);
      prev.append(h('div.label', 'Sent to NovelAI as'));
      g.characters.forEach((c, i) => {
        let tag = null;
        if (it.type === 'mutual' && it.sources.includes(c.id)) tag = `mutual#${a}`;
        else if (it.sources.includes(c.id)) tag = `source#${a}`;
        else if (it.targets.includes(c.id)) tag = `target#${a}`;
        if (tag) prev.append(h('div', h('b', charLabel(c, i) + ': '), h('code', tag + ', '), h('span.muted', c.prompt.slice(0, 50))));
      });
    }
    drawParties(); preview();
    const valid = () => it.action.trim() && it.sources.length && (it.type === 'mutual' ? it.sources.length >= 2 : it.targets.length);
    const m = modal(existing ? 'Edit interaction' : 'New interaction', [
      h('div.label', 'Action'), action.el,
      h('p.small.muted', 'Use the action tag without the prefix. NovelAI adds source#, target# or mutual# to each character for you.'),
      h('div.label', 'Direction'), dirSeg, partyEls, prev,
    ], {
      footer: [
        existing ? h('button.btn.danger', { on: { click: () => { g.interactions = g.interactions.filter((x) => x.id !== it.id); touchGen('interactions'); renderInteractions(); m.close(); } } }, 'Delete') : null,
        h('span.grow'),
        h('button.btn', { on: { click: () => m.close() } }, 'Cancel'),
        h('button.btn.primary', {
          on: {
            click: () => {
              if (!valid()) { toast(it.type === 'mutual' ? 'Enter an action and pick at least two participants.' : 'Enter an action and pick a source and a target.'); return; }
              const i = g.interactions.findIndex((x) => x.id === it.id);
              if (i >= 0) g.interactions[i] = it; else g.interactions.push(it);
              touchGen('interactions'); renderInteractions(); m.close();
            },
          },
        }, 'Save interaction'),
      ],
    });
    setTimeout(() => action.focus(), 50);
  }

  function addFromChunk(chunk, outfit = null) {
    const max = modelByKey(state.gen.modelKey).caps.maxCharacters;
    if (state.gen.characters.length >= max) { toast(`This model allows up to ${max} characters.`); return; }
    const base = String(chunk.prompt ?? chunk.text ?? '').trim().replace(/,\s*$/, '');
    const c = newCharacter(outfit?.tags?.trim() ? `${base}, ${outfit.tags.trim()}` : base, chunk.name);
    c.uc = chunk.uc || '';
    state.gen.characters.push(c);
    touchGen('characters'); render();
    toast(`Added ${chunk.name}${outfit ? ' (' + outfit.name + ')' : ''}.`, { kind: 'ok', ms: 1600 });
  }

  events.on('gen', (p, src) => { if (src !== 'self' && (p.modelKey || p.characters === 'reload' || p.reload || p.width || p.height)) render(); });
  events.on('chunk:addCharacter', addFromChunk);
  render();
  return root;
}
