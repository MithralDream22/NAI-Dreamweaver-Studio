// Chunk engine (no UI): styles and wildcards applied at generation time.
//  * Styles wrap the prompt: prefix + prompt + suffix, and add their negative to the undesired content.
//    Several can be active; each can be limited to model families (after NAIWeaver's prompt styles).
//  * Wildcards: __name__ is replaced by one line of the wildcard chunk of that name
//    (random / sequential / shuffle), recursively up to 5 levels (after NAIWeaver's wildcard system).

import { state, saveChunkList } from './state.js';
import { modelByKey } from './api/models.js';

export const CHUNK_TYPES = ['character', 'snippet', 'style', 'wildcard'];

/** Upgrade chunks saved by older versions ({name, text, uc, category}). */
export function migrateChunks() {
  let changed = false;
  for (const c of state.chunks.list) {
    if (!c.type) { c.type = 'character'; c.prompt = c.prompt ?? c.text ?? ''; changed = true; }
    if (c.type === 'character' && !c.outfits) { c.outfits = []; changed = true; }
  }
  if (changed) saveChunkList();
}

export function activeStyles(modelKey) {
  const fam = modelByKey(modelKey).family;
  return state.chunks.list.filter((c) => c.type === 'style' && c.active && (!c.models?.length || c.models.includes(fam)));
}

const WILD = /__([^_\s,][^,\n]*?)__/g;
function wildcardByName(name) {
  const n = name.trim().toLowerCase();
  return state.chunks.list.find((c) => c.type === 'wildcard' && c.name.trim().toLowerCase() === n);
}
function pickLine(w, dry) {
  const lines = String(w.lines || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (!lines.length) return '';
  if (w.mode === 'sequential') {
    const i = (w.cursor || 0) % lines.length;
    if (!dry) w.cursor = i + 1;
    return lines[i];
  }
  if (w.mode === 'shuffle') {
    if (!w.bag?.length || w.bag.some((i) => i >= lines.length)) w.bag = lines.map((_, i) => i).sort(() => Math.random() - 0.5);
    const i = dry ? w.bag[w.bag.length - 1] : w.bag.pop();
    return lines[i];
  }
  // random, with optional weights written as "3:: line" -> no; weights as "line ::3" are not NovelAI syntax, keep plain random
  return lines[Math.floor(Math.random() * lines.length)];
}

/** Replace __name__ wildcards. Unknown names are left as they are. */
export function expandWildcards(text, dry = false, depth = 0) {
  if (!text || depth > 5 || !text.includes('__')) return text;
  let touched = false;
  const out = text.replace(WILD, (m, name) => {
    const w = wildcardByName(name);
    if (!w) return m;
    touched = true;
    return pickLine(w, dry);
  });
  return touched ? expandWildcards(out, dry, depth + 1) : out;
}

/**
 * Prompts after styles and wildcards, before quality tags / presets / furry prefix.
 * Returns {prompt, uc, chars: Map(id -> {prompt, uc}), styles: [names]}
 */
export function resolvePrompts(g = state.gen, { dry = false } = {}) {
  const styles = activeStyles(g.modelKey);
  let prompt = g.prompt || '';
  let uc = g.uc || '';
  for (const s of styles) {
    const pre = (s.prefix || '').trim().replace(/,\s*$/, ''), suf = (s.suffix || '').trim().replace(/^,\s*/, '');
    prompt = [pre, prompt.trim().replace(/^,|,\s*$/g, ''), suf].filter(Boolean).join(', ');
    if (s.negative?.trim()) uc = [uc.trim(), s.negative.trim()].filter(Boolean).join(', ');
  }
  prompt = expandWildcards(prompt, dry);
  uc = expandWildcards(uc, dry);
  const chars = new Map();
  for (const c of g.characters || []) chars.set(c.id, { prompt: expandWildcards(c.prompt || '', dry), uc: expandWildcards(c.uc || '', dry) });
  if (!dry && state.chunks.list.some((c) => c.type === 'wildcard' && (c.mode === 'sequential' || c.mode === 'shuffle'))) saveChunkList();
  return { prompt, uc, chars, styles: styles.map((s) => s.name) };
}
