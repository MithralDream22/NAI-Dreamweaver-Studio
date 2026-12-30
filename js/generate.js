// Generation controller: turns app state into API jobs, runs them, stores results in history.
// Parts adapted from NAIWeaver (https://github.com/ststoryweaver/NAIWeaver), MIT License,
// Copyright (c) 2026 NAIWeaver Contributors — see LICENSES/NAIWeaver-MIT.txt.

import { state, events } from './state.js';
import { modelByKey, MAX_PIXELS, snap64, estimateAnlas } from './api/models.js';
import { buildBody } from './api/request.js';
import * as nai from './api/nai.js';
import * as db from './db.js';
import { readNaiMeta, readDwMeta, readPngText, writePngText, DW_KEY } from './png.js';
import { resolvePrompts } from './chunkEngine.js';
import { needsStitch, maskBBox, planRegion, cropForPlan, stitchBack, mapCenter, clearBorder, FREE_PIXELS } from './regions.js';
import {
  uid, blobToCanvas, canvasToBlob, canvasToBase64, blobToBase64, thumbBlob, makeCanvas, resizeCanvas, toast,
  downloadBlob, bus,
} from './util.js';

// ------------------------------------------------------------------ img2img base (set from the viewer or the canvas editor)

export const base = {
  canvas: null,       // HTMLCanvasElement with the image to send
  mask: null,         // HTMLCanvasElement (white = regenerate) or null
  sourceId: null,     // history id it came from
  meta: null,
};
export function setBase(canvas, { mask = null, sourceId = null, meta = null } = {}) {
  base.canvas = canvas; base.mask = mask; base.sourceId = sourceId; base.meta = meta;
  baseMaskOn = maskHasContent(mask);
  events.emit('base');
}
// Is the next generation an inpaint? The canvas editor reports its own mask while it is open.
let baseMaskOn = false, inpaintCtx = null;
export const setInpaintContext = (v) => { if (inpaintCtx === v) return; inpaintCtx = v; events.emit('inpaintContext', v); };
const inpaintNow = () => (inpaintCtx ?? baseMaskOn);
export function clearBase() { setBase(null); }
export function maskHasContent(mask) {
  if (!mask) return false;
  const d = mask.getContext('2d').getImageData(0, 0, mask.width, mask.height).data;
  for (let i = 3; i < d.length; i += 16) if (d[i] > 20) return true;
  return false;
}

/** The mask as NovelAI will see it (8×8 blocks), white on transparent — for previews. */
export function encodeMaskAlpha(mask, w, h) {
  const gw = Math.ceil(w / 8), gh = Math.ceil(h / 8);
  const small = makeCanvas(gw, gh);
  const sx = small.getContext('2d', { willReadFrequently: true });
  sx.imageSmoothingQuality = 'high';
  sx.drawImage(mask, 0, 0, gw, gh);
  const img = sx.getImageData(0, 0, gw, gh);
  for (let i = 0; i < img.data.length; i += 4) { const on = img.data[i + 3] > 8; img.data[i] = img.data[i + 1] = img.data[i + 2] = 255; img.data[i + 3] = on ? 255 : 0; }
  sx.putImageData(img, 0, 0);
  const out = makeCanvas(w, h);
  const ox = out.getContext('2d');
  ox.imageSmoothingEnabled = false;
  ox.drawImage(small, 0, 0, gw * 8, gh * 8);
  return out;
}

/**
 * Soft edge for putting an inpaint result back (like NovelAI's own site does it client-side).
 * quant = the 8×8 block mask that was sent (alpha 255 = inpainted). Inside the blocks the result is used
 * fully; from their edge it fades out over about two blocks into the kept picture. There both images show
 * the same content, so the slight colour shift of NovelAI's re-encoded image blends away instead of
 * ending in a hard block edge.
 */
export function featherInpaint(quant, { grow = 12, soft = 6 } = {}) {
  const w = quant.width, h = quant.height;
  const d = makeCanvas(w, h), dx = d.getContext('2d');
  dx.drawImage(quant, 0, 0);
  for (const r of [grow / 2, grow]) {
    const n = r === grow ? 16 : 8;
    for (let a = 0; a < n; a++) { const t = (a / n) * Math.PI * 2; dx.drawImage(quant, Math.round(Math.cos(t) * r), Math.round(Math.sin(t) * r)); }
  }
  const out = makeCanvas(w, h), ox = out.getContext('2d');
  ox.filter = `blur(${soft}px)`; ox.drawImage(d, 0, 0); ox.filter = 'none';
  ox.drawImage(quant, 0, 0);   // inside the sent blocks: always all of the result
  return out;
}
/** original with the result laid over it through alpha (all three the same size). */
export function blendInpaint(original, result, alpha) {
  const piece = makeCanvas(result.width, result.height), px = piece.getContext('2d');
  px.drawImage(result, 0, 0);
  px.globalCompositeOperation = 'destination-in';
  px.drawImage(alpha, 0, 0);
  const out = makeCanvas(original.width, original.height), ox = out.getContext('2d');
  ox.drawImage(original, 0, 0);
  ox.drawImage(piece, 0, 0);
  return out;
}

/** NovelAI wants white = inpaint, quantised to the 8x8 latent grid. */
export function encodeMask(mask, w, h) {
  const gw = Math.ceil(w / 8), gh = Math.ceil(h / 8);
  const small = makeCanvas(gw, gh);
  const sx = small.getContext('2d', { willReadFrequently: true });
  // area-average then threshold low so any painted pixel in a block counts
  sx.imageSmoothingQuality = 'high';
  sx.drawImage(mask, 0, 0, gw, gh);
  const img = sx.getImageData(0, 0, gw, gh);
  for (let i = 0; i < img.data.length; i += 4) {
    const on = img.data[i + 3] > 8;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = on ? 255 : 0;
    img.data[i + 3] = 255;
  }
  sx.putImageData(img, 0, 0);
  const out = makeCanvas(w, h);
  const ox = out.getContext('2d');
  ox.imageSmoothingEnabled = false;
  ox.drawImage(small, 0, 0, gw * 8, gh * 8);
  return out;
}

// ------------------------------------------------------------------ assets (vibe / precise reference images)

const procCache = new Map();
export async function addAsset(blob, kind) {
  const c = await blobToCanvas(blob);
  const rec = { id: uid(), kind, blob, thumb: await thumbBlob(c, 320), w: c.width, h: c.height, encodings: {}, created: Date.now() };
  await db.put('assets', rec);
  return rec;
}
export const getAsset = (id) => db.get('assets', id);

/** Vibe / V4.5 reference preprocessing: fit onto the nearest of three canvases, padded black. */
async function padToCanvas(blob) {
  const src = await blobToCanvas(blob);
  const targets = [[1024, 1536], [1536, 1024], [1472, 1472]];
  const ar = src.width / src.height;
  const [tw, th] = targets.reduce((b, t) => (Math.abs(t[0] / t[1] - ar) < Math.abs(b[0] / b[1] - ar) ? t : b));
  const s = Math.min(tw / src.width, th / src.height);
  const out = makeCanvas(tw, th);
  const x = out.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, tw, th);
  const rw = Math.round(src.width * s), rh = Math.round(src.height * s);
  x.drawImage(resizeCanvas(src, rw, rh), Math.floor((tw - rw) / 2), Math.floor((th - rh) / 2));
  return canvasToBase64(out);
}
/** V5 Precise Reference: cover-crop to the nearest ~1 MP bucket. */
const V5_BUCKETS = (() => {
  const p = [];
  for (let hh = 4096; hh >= 1024; hh -= 64) p.push([Math.floor(1048576 / (hh * 64)) * 64, hh]);
  return [...p, ...p.slice(0, -1).reverse().map(([a, b]) => [b, a])];
})();
async function bucketV5(blob) {
  const src = await blobToCanvas(blob);
  const la = Math.log(src.width / src.height);
  const [bw, bh] = V5_BUCKETS.reduce((b, t) => (Math.abs(la - Math.log(t[0] / t[1])) < Math.abs(la - Math.log(b[0] / b[1])) ? t : b));
  const s = Math.max(bw / src.width, bh / src.height);
  const rw = Math.max(bw, Math.round(src.width * s)), rh = Math.max(bh, Math.round(src.height * s));
  const r = resizeCanvas(src, rw, rh);
  const out = makeCanvas(bw, bh);
  const x = out.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, bw, bh);
  x.drawImage(r, -Math.floor((rw - bw) / 2), -Math.floor((rh - bh) / 2));
  return canvasToBase64(out);
}
async function processed(assetId, kind) {
  const key = assetId + ':' + kind;
  if (procCache.has(key)) return procCache.get(key);
  const a = await getAsset(assetId);
  if (!a) return null;
  const v = kind === 'v5' ? await bucketV5(a.blob) : await padToCanvas(a.blob);
  procCache.set(key, v);
  return v;
}

async function vibePayload(model, signal) {
  if (!model.caps.vibeTransfer) return null;
  const list = state.gen.vibes.filter((v) => v.enabled);
  if (!list.length) return null;
  const images = [], strengths = [], info = [];
  for (const v of list) {
    const a = await getAsset(v.assetId);
    if (!a) continue;
    const k = `${model.id}:${v.info.toFixed(2)}`;
    if (!a.encodings[k]) {
      toast(`Encoding vibe “${v.name || 'image'}” (costs 2 Anlas once)…`);
      a.encodings[k] = await nai.encodeVibe(await padToCanvas(a.blob), model.id, v.info, signal);
      await db.put('assets', a);
    }
    images.push(a.encodings[k]); strengths.push(v.strength); info.push(v.info);
  }
  return images.length ? { images, strengths, info } : null;
}

async function directorPayload(model) {
  if (!model.caps.characterReference) return null;
  const v5 = model.caps.preciseReferenceV5;
  const list = state.gen.refs.filter((r) => r.enabled && (v5 || r.type !== 'costume'));
  if (!list.length) return null;
  const out = { images: [], descriptions: [], strengths: [], secondary: [], info: [] };
  for (const r of list) {
    const img = await processed(r.assetId, v5 ? 'v5' : 'v45');
    if (!img) continue;
    let cap = r.type;
    if (v5 && r.type === 'character' && r.preferOutfit) cap = 'character_mainoutfit';
    if (v5 && r.type === 'character&style' && r.preferOutfit === false) cap = 'character&style_anyoutfit';
    out.images.push(img);
    out.descriptions.push({ caption: { base_caption: cap, char_captions: [] }, legacy_uc: false });
    out.strengths.push(Math.min(r.strength, v5 ? 5 : 1));
    out.secondary.push(v5 ? 0 : 1 - (r.fidelity ?? 1));
    out.info.push(1);
  }
  return out.images.length ? out : null;
}

// ------------------------------------------------------------------ job assembly

/** True when the prompt asks for visible text ("text", "english text", "teXt: …", but not "no text"). */
export function wantsText(prompt) {
  return /\btext\b/i.test(String(prompt || '').replace(/\bno[\s_]+text\b/gi, ''));
}
const TEXT_TAG = /\b(text|logo|signature|watermarks?|username|artist[\s_]name|dated|web[\s_]address)\b/i;
/** Drop text-related tags from a comma-separated preset string. */
export function withoutTextTags(list) {
  return String(list || '').split(',').map((t) => t.trim()).filter((t) => t && !TEXT_TAG.test(t)).join(', ');
}

/**
 * Reuse helper: find the model's quality tags / UC preset inside a full prompt and UC (as stored in
 * NovelAI images or typed by hand), take them out and report which presets to switch on instead.
 * Tags match regardless of order, spacing, case or underscores; text tags may be missing (they are
 * dropped automatically when the prompt asks for text).
 */
export function matchPresets(model, prompt, uc) {
  const norm = (t) => t.trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
  const split = (str) => String(str || '').split(',').map((t) => t.trim()).filter(Boolean);
  // remove every tag of `tags` from `list` (one occurrence each, from the end); null if one is missing
  const take = (list, tags) => {
    const out = [...list];
    for (const t of tags) {
      let i = -1;
      for (let j = out.length - 1; j >= 0; j--) if (norm(out[j]) === norm(t)) { i = j; break; }
      if (i < 0) return null;
      out.splice(i, 1);
    }
    return out;
  };
  const variants = (text) => { const all = split(text), noText = split(withoutTextTags(text)); return noText.length && noText.length !== all.length ? [all, noText] : [all]; };
  const res = { prompt, uc };
  let p = split(prompt);
  // quality tags (prefer the longest match)
  for (const q of [...(model.quality || [])].sort((a, b) => split(b.suffix).length - split(a.suffix).length)) {
    const hit = variants(q.suffix).map((tags) => tags.length && take(p, tags)).find(Boolean);
    if (hit) { p = hit; res.quality = true; res.qualityId = q.id; break; }
  }
  if (p.length && /^fur dataset$/i.test(norm(p[0]))) { p.shift(); res.furry = true; }
  let u = split(uc);
  for (const pr of [...(model.uc || [])].filter((x) => x.text).sort((a, b) => split(b.text).length - split(a.text).length)) {
    const hit = variants(pr.text).map((tags) => take(u, tags)).find(Boolean);
    if (hit) { u = hit; res.ucPreset = pr.id; break; }
  }
  if (res.quality || res.furry) res.prompt = p.join(', ');
  if (res.ucPreset) res.uc = u.join(', ');
  return res;
}

/**
 * Final base prompt / UC strings: furry prefix, quality tags, UC preset, and text-aware filtering.
 * raw = {prompt, uc} already expanded (styles, wildcards).
 */
/**
 * NovelAI renders everything after "Text:" as lettering, so that part must stay at the very end of the
 * prompt: {tags, sep, text} with tags = what comes before it (text '' when there is no Text: part).
 */
export function splitTextSection(prompt) {
  const m = /^([\s\S]*?)([\s,.;]*)(\bText:[\s\S]*)$/i.exec(String(prompt || ''));
  return m ? { tags: m[1], sep: m[2], text: m[3] } : { tags: String(prompt || ''), sep: '', text: '' };
}
const hasTag = (list, tag) => String(list).split(',').some((t) => t.trim().toLowerCase().replace(/_/g, ' ') === tag.toLowerCase());

export function assemble(model, raw, { quality = true, qualityId = 'standard', ucPresetId = 'heavy', medium = false, furry = false, extraTags = [] } = {}) {
  const q = model.quality.find((x) => x.id === qualityId) || model.quality[0];
  const preset = model.uc.find((u) => u.id === (medium ? 'heavy' : ucPresetId)) || model.uc[0];
  const text = wantsText(raw.prompt);
  const suffix = text ? withoutTextTags(q?.suffix) : (q?.suffix || '');
  const presetText = text ? withoutTextTags(preset?.text) : (preset?.text || '');
  const parts = splitTextSection(String(raw.prompt || '').trim());
  let body = parts.tags.trim().replace(/[,.]\s*$/, '');
  if (furry && !/^\s*fur dataset\b/i.test(body)) body = 'fur dataset' + (body ? ', ' + body : '');
  // added tags (quality tags, "reference inset") go after the tags but before a "Text:" part, as on NovelAI's site
  const added = [...extraTags.filter((t) => !hasTag(body, t)), ...(quality && suffix ? [suffix] : [])];
  let prompt = [body, ...added].filter(Boolean).join(', ');
  if (parts.text) prompt = prompt ? prompt + (parts.sep.trim() ? parts.sep.replace(/^\s+/, '') : '. ') + parts.text : parts.text;
  const uc = [presetText, raw.uc].filter((x) => x && x.trim()).join(', ');
  return { prompt, uc, ucPresetText: presetText, textMode: text };
}

/** Tags the canvas adds to the prompt right now (e.g. "reference inset" while a Reference Inset shows). */
let promptExtras = () => [];
export function setPromptExtras(fn) { promptExtras = fn || (() => []); }

export function promptParts(g = state.gen, opts = {}) {
  const model = modelByKey(g.modelKey);
  // Medium effort can't be combined with Precise Reference: generate those at High effort
  const medium = model.effort && g.effort === 'medium' && !prActive(g, model, opts.inpaint);
  const raw = resolvePrompts(g, opts);
  const a = assemble(model, raw, { quality: g.quality, qualityId: g.qualityId, ucPresetId: g.ucPreset, medium, furry: g.furry, extraTags: opts.noExtras ? [] : promptExtras() });
  return { model, ...a, medium, raw };
}

/** Enabled characters (with resolved prompts when given) and interactions mapped to indices. */
export function activeCharacters(g = state.gen, resolved = null) {
  const text = (c) => resolved?.get(c.id) || c;
  const chars = g.characters.filter((c) => c.enabled && (text(c).prompt.trim() || text(c).uc.trim()));
  const idx = new Map(chars.map((c, i) => [c.id, i]));
  const interactions = g.interactions
    .map((it) => ({ ...it, sources: it.sources.map((id) => idx.get(id)).filter((i) => i != null), targets: it.targets.map((id) => idx.get(id)).filter((i) => i != null) }))
    .filter((it) => it.action.trim() && it.sources.length && (it.type === 'mutual' ? it.sources.length + it.targets.length >= 2 : it.targets.length));
  return { chars: chars.map((c) => ({ prompt: text(c).prompt, uc: text(c).uc, center: { x: c.x, y: c.y } })), interactions };
}

/** Does this model take Precise Reference while inpainting? V5 inpainting doesn't (yet): by default
 *  references are left out there; Settings can send them anyway once NovelAI supports it. */
/** Are we inpainting right now (canvas mask or sidebar base with a mask)? */
export const inpaintingNow = () => inpaintNow();
export const refsWhileInpainting = (model) => model.caps.characterReferenceInfill || (model.family === 'v5' && !state.settings.v5InpaintIgnoreRefs);
/** Will Precise References be sent with the next generation? */
export function prActive(g = state.gen, model = modelByKey(g.modelKey), inpaint = inpaintNow()) {
  if (!model.caps.characterReference || !g.refs.some((r) => r.enabled)) return false;
  return !inpaint || refsWhileInpainting(model);
}
/** True when V5 Medium effort is selected but Precise Reference forces High. */
export const effortForcedHigh = (g = state.gen, inpaint = inpaintNow()) => { const m = modelByKey(g.modelKey); return !!m.effort && g.effort === 'medium' && prActive(g, m, inpaint); };

/** Button text for a cost estimate: the V5 allowance does not cover Precise Reference / extra vibes. */
export function costLabel(est, allowance = 'V5 allowance') {
  const extra = est.total - est.base;
  if (est.v5Usage) return extra > 0 ? ` · ${allowance} + ${extra} Anlas` : ` · ${allowance}`;
  return est.total === 0 ? ' · free' : ` · ${est.total} Anlas`;
}

export function randomSeed() { return Math.floor(Math.random() * 4294967295); }
/** The seed the user set in the sidebar, or a random one when the field is empty. */
export const seedFromSettings = (g = state.gen) => (g.seed === '' || g.seed == null ? randomSeed() : Number(g.seed) >>> 0);

/** Img2Img and Inpaint keep their own strength (defaults 0.7 and 1). */
export const strengthFor = (inpaint, g = state.gen) => (inpaint ? (g.i2i.inpaintStrength ?? 1) : g.i2i.strength);

export function costEstimate(opts = {}) {
  const g = state.gen;
  const { model, medium } = promptParts(g, { dry: true, inpaint: opts.inpaint ?? inpaintNow() });
  const sub = lastSubscription;
  let w = g.width, h = g.height, strength = 1;
  const src = opts.canvas || base.canvas;
  const inpaint = opts.inpaint ?? inpaintNow();
  if (opts.genSize) { w = opts.genSize.w; h = opts.genSize.h; strength = strengthFor(inpaint); }
  else if (src) {
    const plan = opts.canvas ? null : sidebarPlan();
    if (plan) { w = plan.gw; h = plan.gh; } else { w = snap64(src.width); h = snap64(src.height); }
    strength = strengthFor(inpaint);
  }
  const refs = prActive(g, model, inpaint) ? g.refs.filter((r) => r.enabled).length : 0;
  const vibes = model.caps.vibeTransfer && !refs && !inpaint ? g.vibes.filter((v) => v.enabled).length : 0;
  const est = estimateAnlas({ width: w, height: h, steps: medium ? 14 : g.steps, isOpus: !!sub?.isOpus, strength, preciseRefs: refs, vibes, medium, v5: model.family === 'v5' });
  if (model.caps.opusUsageLimit && sub?.isOpus && est.free) est.v5Usage = true;
  return est;
}

// ------------------------------------------------------------------ partial-image plans

/** Focus area options: resolution ('free' | 'max' | 'native') and the NovelAI-shape lock. */
export const focusOpts = () => {
  const i = state.gen.i2i;
  return { res: i.focusRes || 'free', lock: i.focusShape !== false, cap: !!i.focusCap, border: i.focusBorderOn ? i.focusBorder || 32 : 0 };
};
export const focusMaxPixels = () => (state.gen.i2i.focusRes === 'free' || !state.gen.i2i.focusRes ? FREE_PIXELS : MAX_PIXELS);
/** Plan for a region request against a source canvas (+ mask). */
export function regionPlan(req, canvas, mask) {
  if (!req || !canvas) return null;
  const bbox = mask && maskHasContent(mask) ? maskBBox(mask) : null;
  return planRegion(req, canvas.width, canvas.height, bbox, focusOpts());
}
/** The sidebar's base image: with 🎯 Focus area switched on, a box around the mask is sent (automatic). */
let sbCache = { key: null, plan: null };
export function sidebarPlan() {
  const c = base.canvas;
  if (!c || !state.gen.i2i.restitch || (!needsStitch(c.width, c.height) && !maskHasContent(base.mask))) return null;
  const key = c.width + 'x' + c.height + ':' + (base.mask ? base.maskVersion || 0 : 'none') + ':' + JSON.stringify(focusOpts());
  if (sbCache.key !== key || sbCache.c !== c || sbCache.m !== base.mask) sbCache = { key, c, m: base.mask, plan: regionPlan({ mode: 'focus' }, c, base.mask) };
  return sbCache.plan;
}

// ------------------------------------------------------------------ running

let running = null, vibeNoteShown = false;
export let lastSubscription = null;
export const isRunning = () => !!running;

export async function refreshSubscription() {
  lastSubscription = await nai.getSubscription();
  events.emit('subscription', lastSubscription);
  return lastSubscription;
}

export function cancel() { running?.abort(); }

/**
 * Run one generation. opts: {action?, canvas?, mask?, width?, height?, extra?: partial job, kind?, label?}
 * Returns the saved history record.
 */
export async function generate(opts = {}) {
  if (running) { toast('A generation is already running.'); return null; }
  const g = state.gen;
  const parts = promptParts(g);
  const { model } = parts;
  const { chars, interactions } = activeCharacters(g, parts.raw.chars);
  const seed = seedFromSettings(g);

  let action = opts.action || 'generate';
  let width = g.width, height = g.height;
  let image = null, mask = null;
  const srcCanvas = opts.canvas ?? (opts.action === 'generate' ? null : base.canvas);
  let srcMask = opts.mask !== undefined ? opts.mask : base.mask;
  // Focused Inpaint / Re-Stitcher: send only part of the image, put the result back afterwards
  let plan = null, fullCanvas = null, fullMask = null, quantMask = null;
  if (srcCanvas) {
    if (opts.region) plan = regionPlan(opts.region, srcCanvas, srcMask);
    else if (srcCanvas === base.canvas && !opts.canvas) plan = sidebarPlan();
  }
  if (plan) {
    fullCanvas = srcCanvas; fullMask = srcMask && maskHasContent(srcMask) ? srcMask : null;
    if (plan.grown) toast('The focus area was enlarged to include the whole mask.', { ms: 3500 });
    if (plan.moved) toast('The Re-Stitcher window was moved so it covers the whole mask.', { ms: 3500 });
    if (plan.fallback) toast('The mask is larger than NovelAI can take at full resolution: only the masked area is shrunk, the rest stays sharp.', { ms: 5000 });
    const cut = cropForPlan(plan, fullCanvas, fullMask);
    // keep-free border: no inpainting right at the seams, so the result stitches in cleanly
    if (cut.mask && plan.border) {
      clearBorder(cut.mask, plan, fullCanvas.width, fullCanvas.height);
      if (!maskHasContent(cut.mask)) { toast('The whole mask lies in the focus area’s keep-free border — move the box or make the border smaller.', { kind: 'error' }); return null; }
    }
    srcMask = cut.mask;
    if (cut.mask) quantMask = encodeMaskAlpha(cut.mask, plan.gw, plan.gh);
    opts = { ...opts, canvas: cut.image };
  }
  const sendCanvas = plan ? opts.canvas : srcCanvas;
  let sentFlat = null, sentQuant = null;   // what NovelAI got: the picture and the 8×8 block mask
  if (sendCanvas) {
    width = snap64(sendCanvas.width); height = snap64(sendCanvas.height);
    if (width * height > MAX_PIXELS) { const s = Math.sqrt(MAX_PIXELS / (width * height)); width = snap64(width * s - 32); height = snap64(height * s - 32); }
    const sized = (sendCanvas.width === width && sendCanvas.height === height) ? sendCanvas : resizeCanvas(sendCanvas, width, height);
    // flatten onto white unless V5 transparency is requested
    const flat = makeCanvas(width, height);
    const fx = flat.getContext('2d');
    if (!(g.transparent && model.caps.transparency)) { fx.fillStyle = '#fff'; fx.fillRect(0, 0, width, height); }
    fx.drawImage(sized, 0, 0);
    image = await canvasToBase64(flat);
    sentFlat = flat;
    if (srcMask && maskHasContent(srcMask)) {
      action = 'infill';
      const sm = srcMask.width === width && srcMask.height === height ? srcMask : resizeCanvas(srcMask, width, height);
      mask = await canvasToBase64(encodeMask(sm, width, height));
      sentQuant = quantMask || encodeMaskAlpha(sm, width, height);
    } else if (action === 'generate') action = 'img2img';
  }

  const ac = new AbortController();
  running = ac;
  events.emit('running', true);
  try {
    const job = {
      modelKey: g.modelKey, effort: effortForcedHigh(g, action === 'infill') ? 'high' : g.effort, action,
      prompt: parts.prompt, uc: parts.uc, ucPresetText: parts.ucPresetText,
      width, height, seed, steps: g.steps, scale: g.scale, sampler: g.sampler, noiseSchedule: g.noiseSchedule,
      cfgRescale: g.cfgRescale, varietyPlus: g.varietyPlus, transparent: g.transparent,
      characters: plan && fullCanvas ? chars.map((c) => ({ ...c, center: mapCenter(c.center, plan, fullCanvas.width, fullCanvas.height) })) : chars,
      interactions, useCoords: chars.length > 0 && g.useCoords === true,
      image, mask, strength: action === 'generate' ? undefined : strengthFor(action === 'infill'), noise: g.i2i.noise, colorCorrect: g.i2i.colorCorrect,
      // inpainting: the result is blended back here with a soft edge (featherInpaint), so NovelAI
      // mustn't paste the original back itself — its hard paste on the 8×8 grid leaves visible block seams
      addOriginal: action === 'infill' ? false : undefined,
      ...opts.extra,
    };
    job.director = action === 'infill' && !refsWhileInpainting(model) ? null : await directorPayload(model);
    if (job.director && action === 'infill') job.refsInfill = true;
    // NovelAI's inpainting models take no Vibe Transfer: V4 answers "image must be a png, jpeg or webp"
    if (!job.director && action !== 'infill') job.vibes = await vibePayload(model, ac.signal);
    else if (action === 'infill' && model.caps.vibeTransfer && g.vibes.some((v) => v.enabled) && !vibeNoteShown) {
      vibeNoteShown = true;
      toast('Vibes are left out while inpainting — NovelAI’s inpainting doesn’t take Vibe Transfer.', { ms: 5000 });
    }
    const body = buildBody(job);
    const pa = body.parameters;
    const trail = `${body.model} ${action} ${pa.width}x${pa.height}${plan ? ` focus ${plan.rect.w}x${plan.rect.h} of ${fullCanvas.width}x${fullCanvas.height}` : ''} vibes ${pa.reference_image_multiple?.length || 0} refs ${pa.director_reference_images?.length || 0} steps ${pa.steps}`;
    window.desktop?.log?.('request ' + trail);
    let blob = await nai.generateImage(body, ac.signal);
    window.desktop?.log?.(`result ${blob.type} ${blob.size} bytes`);
    let region = null, inpaintAlpha = null;
    if (plan) {
      const out = stitchBack(plan, fullCanvas, await blobToCanvas(blob), quantMask && featherInpaint(quantMask));
      blob = await keepNaiText(blob, await canvasToBlob(out.full));
      region = { plan, patch: out.patch, quant: quantMask };
    } else if (action === 'infill' && sentFlat && sentQuant) {
      const res = await blobToCanvas(blob);
      if (res.width === sentFlat.width && res.height === sentFlat.height) {
        inpaintAlpha = featherInpaint(sentQuant);
        blob = await keepNaiText(blob, await canvasToBlob(blendInpaint(sentFlat, res, inpaintAlpha)));
      }
    }
    const rec = await saveResult(blob, {
      kind: opts.kind || action, model: body.model, modelKey: g.modelKey, effort: effortForcedHigh(g, action === 'infill') ? 'high' : g.effort, seed,
      prompt: g.prompt, uc: g.uc, quality: g.quality, ucPreset: g.ucPreset, furry: g.furry,
      resolved: { prompt: parts.raw.prompt, uc: parts.raw.uc, characters: Object.fromEntries(parts.raw.chars) }, styles: parts.raw.styles,
      characters: g.characters.map((c) => ({ ...c })), useCoords: job.useCoords, interactions: g.interactions.map((i) => ({ ...i, sources: [...i.sources], targets: [...i.targets] })),
      steps: g.steps, scale: g.scale, sampler: g.sampler, noiseSchedule: g.noiseSchedule, cfgRescale: g.cfgRescale, varietyPlus: g.varietyPlus,
      width: plan ? fullCanvas.width : width, height: plan ? fullCanvas.height : height, strength: job.strength, noise: job.noise, sourceId: base.sourceId,
      ...(plan ? { region: { mode: plan.mode, rect: plan.rect, sent: [plan.gw, plan.gh] } } : {}),
    });
    if (region) rec.region = region;
    if (inpaintAlpha) rec.inpaintAlpha = inpaintAlpha;
    setTimeout(refreshSubscription, 400);
    return rec;
  } catch (e) {
    if (e.name === 'AbortError') toast('Generation cancelled.');
    else { console.error('Generation failed:', e.stack || e); toast(e.message || String(e), { kind: 'error' }); }
    return null;
  } finally {
    running = null;
    events.emit('running', false);
  }
}

// ------------------------------------------------------------------ enhance

export function enhancePlan(w, h, cfg = state.settings.enhance) {
  const model = modelByKey(cfg.modelKey);
  const sw = snap64(w), sh = snap64(h);
  const maxOk = model.caps.maxEnhance && sw * sh < MAX_PIXELS * 0.8;
  if (cfg.scale === 'max' && maxOk) {
    let ow, oh;
    if (4 * sw * sh <= MAX_PIXELS) { ow = sw * 2; oh = sh * 2; } else { const k = Math.sqrt(MAX_PIXELS / (sw * sh)); ow = Math.floor(sw * k); oh = Math.floor(sh * k); }
    return { reqW: sw, reqH: sh, outW: ow, outH: oh, max: true, model };
  }
  let s = cfg.scale === 'max' ? 1.5 : Number(cfg.scale) || 1;
  while (s > 1 && snap64(w * s) * snap64(h * s) > MAX_PIXELS) s -= 0.5;
  const rw = snap64(w * s), rh = snap64(h * s);
  return { reqW: rw, reqH: rh, outW: rw, outH: rh, max: false, model, fellBack: cfg.scale === 'max' };
}

/** Enhance (upscale) an image. src = {blob} or {canvas}; meta = generation meta if known. */
/**
 * Steps for an Enhance: the Steps from the image settings (Medium effort's fixed 14 is set in the request
 * only for Medium Enhances). The source image's steps are never used, so a Medium image's 14 can't slip in.
 */
const enhanceSteps = () => state.gen.steps || 23;

export async function enhance(src, meta = null) {
  if (running) { toast('A generation is already running.'); return null; }
  const cfg = state.settings.enhance;
  const canvas = src.canvas || await blobToCanvas(src.blob);
  const plan = enhancePlan(canvas.width, canvas.height, cfg);
  if (plan.fellBack) toast('Image too large for Enhance “Max”, using the largest normal scale instead.');
  const m = meta || {};
  const g = state.gen;
  const model = plan.model;
  const r = m.resolved || { prompt: m.prompt ?? g.prompt, uc: m.uc ?? g.uc };
  const rawPrompt = m.prompt ?? g.prompt;
  const assembled = assemble(model, r, { quality: m.quality ?? g.quality, ucPresetId: m.ucPreset || g.ucPreset, furry: m.furry ?? g.furry });
  const prompt = assembled.prompt, uc = assembled.uc;
  const preset = { text: assembled.ucPresetText };
  const charsSrc = m.characters || g.characters;
  const ixSrc = m.interactions || g.interactions;
  const resolvedChars = m.resolved?.characters ? new Map(Object.entries(m.resolved.characters)) : null;
  const { chars, interactions } = activeCharacters({ characters: charsSrc, interactions: ixSrc }, resolvedChars);

  const sized = (canvas.width === plan.reqW && canvas.height === plan.reqH) ? canvas : resizeCanvas(canvas, plan.reqW, plan.reqH);
  const flat = makeCanvas(plan.reqW, plan.reqH);
  const fx = flat.getContext('2d');
  fx.fillStyle = '#fff'; fx.fillRect(0, 0, flat.width, flat.height); fx.drawImage(sized, 0, 0);

  const ac = new AbortController();
  running = ac;
  events.emit('running', true);
  try {
    const seed = seedFromSettings(g);   // your Seed setting (or random), never the source image's seed
    const body = buildBody({
      modelKey: cfg.modelKey, effort: cfg.effort, action: 'img2img',
      prompt, uc, ucPresetText: preset?.text || '',
      width: plan.reqW, height: plan.reqH, seed, steps: enhanceSteps(), scale: m.scale ?? model.defaults.scale,
      sampler: m.sampler || 'k_euler_ancestral', noiseSchedule: 'karras', cfgRescale: m.cfgRescale ?? 0,
      characters: chars, interactions,
      image: await canvasToBase64(flat), strength: cfg.strength, noise: cfg.noise, upscaledEnhance: plan.max,
    });
    const blob = await nai.generateImage(body, ac.signal);
    const rec = await saveResult(blob, {
      ...m, kind: 'enhance', model: body.model, modelKey: cfg.modelKey, effort: cfg.effort, steps: enhanceSteps(),   // the Steps setting (a Medium Enhance still ran its fixed 14)
      seed, strength: cfg.strength, noise: cfg.noise, enhanceScale: cfg.scale, width: plan.outW, height: plan.outH,
      prompt: rawPrompt, uc: m.uc ?? g.uc, characters: charsSrc, interactions: ixSrc,
    });
    setTimeout(refreshSubscription, 400);
    return rec;
  } catch (e) {
    if (e.name === 'AbortError') toast('Enhance cancelled.');
    else { console.error(e); toast(e.message || String(e), { kind: 'error' }); }
    return null;
  } finally {
    running = null;
    events.emit('running', false);
  }
}

// ------------------------------------------------------------------ director tools

export async function directorTool(blob, reqType, extra = {}) {
  if (running) { toast('A generation is already running.'); return null; }
  const c = await blobToCanvas(blob);
  const ac = new AbortController();
  running = ac;
  events.emit('running', true);
  try {
    const out = await nai.augmentImage({ image: await blobToBase64(blob), width: c.width, height: c.height, reqType, ...extra }, ac.signal);
    return await saveResult(out, { kind: 'director:' + reqType });
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.message || String(e), { kind: 'error' });
    return null;
  } finally { running = null; events.emit('running', false); }
}

// ------------------------------------------------------------------ history

/** NovelAI's text chunks (prompt and settings), carried over to an image Dreamweaver re-encoded. */
const NAI_TEXT = ['Title', 'Description', 'Software', 'Source', 'Generation time', 'Comment'];
async function keepNaiText(from, to) {
  try {
    const t = await readPngText(from), keep = Object.fromEntries(NAI_TEXT.filter((k) => t[k] != null).map((k) => [k, t[k]]));
    return Object.keys(keep).length ? await writePngText(to, keep, { early: true }) : to;
  } catch { return to; }
}
/**
 * Every PNG Dreamweaver keeps carries its settings: NovelAI's own chunks where it has them, and
 * Dreamweaver's chunk (plus a NovelAI-style Description / Comment for other apps) when the image was
 * re-encoded here (canvas edits, merges…), so "Re-use settings" still works after a download and import.
 */
export async function withSettings(blob, meta) {
  try {
    if (blob.type !== 'image/png' || !meta) return blob;
    const m = meta.kind === 'import' ? meta.imported : meta;
    if (!m || m.prompt == null) return blob;
    const t = await readPngText(blob);
    if (t[DW_KEY]) return blob;
    const add = { [DW_KEY]: JSON.stringify({ v: 1, meta: slimMeta(m) }) };
    if (!t.Comment) {
      add.Description = m.prompt;
      add.Software = 'NAI Dreamweaver Studio';
      const chars = (m.characters || []).filter((c) => c.enabled !== false);
      add.Comment = JSON.stringify({
        prompt: m.prompt, uc: m.uc ?? '', seed: m.seed, steps: m.steps, scale: m.scale, sampler: m.sampler, noise_schedule: m.noiseSchedule, cfg_rescale: m.cfgRescale,
        width: m.width, height: m.height, request_type: m.model,
        v4_prompt: { caption: { base_caption: m.prompt, char_captions: chars.map((c) => ({ char_caption: c.prompt, centers: [{ x: c.x ?? 0.5, y: c.y ?? 0.5 }] })) }, use_coords: !!m.useCoords },
        v4_negative_prompt: { caption: { base_caption: m.uc ?? '', char_captions: chars.map((c) => ({ char_caption: c.uc || '', centers: [{ x: c.x ?? 0.5, y: c.y ?? 0.5 }] })) } },
      });
    }
    return await writePngText(blob, add, { early: true });
  } catch { return blob; }
}
const SETTING_KEYS = ['prompt', 'uc', 'quality', 'ucPreset', 'furry', 'qualityId', 'modelKey', 'effort', 'model', 'seed', 'steps', 'scale', 'sampler', 'noiseSchedule', 'cfgRescale', 'varietyPlus', 'width', 'height', 'characters', 'useCoords', 'interactions', 'strength', 'noise'];
const slimMeta = (m) => Object.fromEntries(SETTING_KEYS.filter((k) => m[k] != null).map((k) => [k, m[k]]));

export async function saveResult(blob, meta) {
  await guardMemory();
  blob = await withSettings(blob, meta);
  const c = await blobToCanvas(blob);
  const rec = { id: uid(), created: Date.now(), blob, thumb: await thumbBlob(c, 320), w: c.width, h: c.height, meta, fav: false };
  c.width = c.height = 0;   // let the decoded pixels go right away
  try { await db.put('images', rec); }
  catch (e) {
    // the disk store is full: make room, then try once more
    if (e?.name !== 'QuotaExceededError') throw e;
    if (!(await cullHistory('storage'))) throw e;
    await db.put('images', rec);
  }
  bus.emit('history:add', rec);
  if (state.settings.autoDownload) downloadBlob(blob, fileName(rec), { auto: true }).then((path) => { if (path) markDownloaded(rec); });
  trimHistory();
  return rec;
}

/** Remember that an image of the history was saved to disk (💾 in the history). */
export async function markDownloaded(rec) {
  if (!rec || rec.downloaded) return;
  rec.downloaded = Date.now();
  await db.put('images', rec).catch(() => {});
  bus.emit('history:changed', rec);
}

// ------------------------------------------------------------------ low memory
// Many large images in the history can fill the memory of the window (or the disk store) until the app
// crashes. Before each new image the memory is checked; when it runs low, the oldest images that aren't
// favourites are removed from the history and a toast says so.
const MIN_FREE_MB = 600, MAX_RENDERER_MB = 3500, KEEP_AT_LEAST = 50;
let lastCull = 0;

/** Why memory is low right now ('memory' / 'storage'), or null. */
export async function memoryPressure() {
  const pm = performance.memory;
  if (pm?.jsHeapSizeLimit && pm.usedJSHeapSize > pm.jsHeapSizeLimit * 0.8) return 'memory';
  if (window.desktop?.memoryInfo) {
    const m = await window.desktop.memoryInfo().catch(() => null);
    if (m && (m.availMB < MIN_FREE_MB || (m.rendererMB && m.rendererMB > MAX_RENDERER_MB))) return 'memory';
  }
  try { const est = await navigator.storage?.estimate?.(); if (est?.quota && est.usage > est.quota * 0.9) return 'storage'; } catch { /* unknown */ }
  return null;
}
async function guardMemory() {
  if (Date.now() - lastCull < 60_000) return;   // give the last cull time to free things
  const why = await memoryPressure().catch(() => null);
  if (why) await cullHistory(why);
}

/** Removes the oldest non-favourite images (about a tenth of the history, at least 25). Returns the count. */
export async function cullHistory(why = 'memory') {
  lastCull = Date.now();
  const list = await db.listByCreated('images', 100000);
  const loose = list.filter((r) => !r.fav);
  const n = Math.min(Math.max(25, Math.ceil(loose.length / 10)), loose.length - KEEP_AT_LEAST);
  if (n <= 0) return 0;
  const gone = loose.slice(-n);   // newest first, so the end is the oldest
  for (const r of gone) await db.del('images', r.id).catch(() => {});
  bus.emit('history:removed', gone.map((r) => r.id));
  window.desktop?.log?.(`history culled: ${n} images (${why} low), ${list.length - n} left`);
  const saved = gone.filter((r) => r.downloaded).length;
  toast(`${why === 'storage' ? 'Storage' : 'Memory'} was running low, so the ${n} oldest images were removed from the history${saved ? ` (${saved === n ? 'all' : saved} already saved to disk 💾)` : ''}. Favourites are kept.`, { ms: 8000 });
  return n;
}

export async function importImage(file) {
  const png = new Uint8Array(await file.slice(0, 8).arrayBuffer()).every((b, i) => b === [137, 80, 78, 71, 13, 10, 26, 10][i]);
  const own = png ? await readDwMeta(file).catch(() => null) : null;   // re-encoded by Dreamweaver: its own settings are the full ones
  const meta = own ? null : png ? await readNaiMeta(file).catch(() => null) : null;
  const blob = png ? (file.type === 'image/png' ? file : new Blob([file], { type: 'image/png' })) : await canvasToBlob(await blobToCanvas(file));
  return saveResult(blob, { kind: 'import', imported: own || (meta ? naiMetaToOurs(meta) : null), name: file.name });
}

/** Converts NovelAI PNG "Comment" metadata to our meta shape (best effort). */
export function naiMetaToOurs(c) {
  const v4 = c.v4_prompt?.caption, v4n = c.v4_negative_prompt?.caption;
  const chars = (v4?.char_captions || []).map((cc, i) => ({
    id: uid(), name: '', prompt: stripIx(cc.char_caption), uc: v4n?.char_captions?.[i]?.char_caption || '',
    x: cc.centers?.[0]?.x ?? 0.5, y: cc.centers?.[0]?.y ?? 0.5, enabled: true,
  }));
  const interactions = [];
  (v4?.char_captions || []).forEach((cc, i) => {
    for (const m of String(cc.char_caption).matchAll(/(source|target|mutual)#([^,]+)/g)) {
      const act = m[2].trim();
      let it = interactions.find((x) => x.action === act && (x.type === 'mutual') === (m[1] === 'mutual'));
      if (!it) { it = { id: uid(), action: act, type: m[1] === 'mutual' ? 'mutual' : 'st', sources: [], targets: [] }; interactions.push(it); }
      (m[1] === 'target' ? it.targets : it.sources).push(chars[i].id);
    }
  });
  // which model / effort made it: NovelAI's "Source" names the model ("NovelAI Diffusion V5 …").
  // Medium effort always runs at 14 steps, so its 14 must not be taken over as the Steps setting.
  const src = `${c.request_type || ''} ${c._source || ''}`.toLowerCase();
  const cur = /curated/.test(src);
  const modelKey = /v5\b|diffusion-5|v5 /.test(src) ? (cur ? 'v5c' : 'v5') : /v4\.5|4-5/.test(src) ? (cur ? 'v45c' : 'v45') : /v4\b|diffusion-4/.test(src) ? (cur ? 'v4c' : 'v4') : undefined;
  const medium = /medium/.test(src) || (modelKey === 'v5' && c.steps === 14 && (!c.sampler || c.sampler === 'k_euler_ancestral'));
  return {
    ...stripFur(v4?.base_caption ?? c.prompt ?? ''), uc: v4n?.base_caption ?? c.uc ?? '', quality: false, ucPreset: 'none',
    modelKey, effort: modelKey === 'v5' ? (medium ? 'medium' : 'high') : undefined,
    seed: c.seed, steps: medium ? undefined : c.steps, scale: c.scale, sampler: c.sampler, noiseSchedule: c.noise_schedule, cfgRescale: c.cfg_rescale,
    width: c.width, height: c.height, characters: chars, useCoords: chars.length ? !!c.v4_prompt?.use_coords : undefined, interactions, model: c.request_type || c._source,
  };
}
/** "fur dataset" is not imported as a tag: it switches furry mode on instead. */
function stripFur(prompt) {
  const parts = String(prompt).split(',');
  const kept = parts.filter((t) => !/^\s*\{*\s*fur[\s_]dataset\s*\}*\s*$/i.test(t));
  return { prompt: kept.join(',').replace(/^\s*,\s*/, '').trim(), furry: kept.length !== parts.length };
}
const stripIx = (s) => String(s || '').replace(/(source|target|mutual)#[^,]+,\s*/g, '');

export function fileName(rec) {
  const d = new Date(rec.created);
  const p = (n) => String(n).padStart(2, '0');
  const words = (rec.meta?.prompt || rec.meta?.kind || 'image').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().split(/\s+/).slice(0, 6).join('_');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}_${words || 'image'}${rec.meta?.seed != null ? '_' + rec.meta.seed : ''}.png`;
}

async function trimHistory() {
  const lim = state.settings.historyLimit || 1500;
  const list = await db.listByCreated('images', lim + 50);
  const gone = list.slice(lim).filter((r) => !r.fav);
  for (const r of gone) await db.del('images', r.id);
  if (gone.length) bus.emit('history:removed', gone.map((r) => r.id));
}
