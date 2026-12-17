// Builds /ai/generate-image request bodies, shaped per model.
// Parts adapted from NAIWeaver (https://github.com/ststoryweaver/NAIWeaver), MIT License,
// Copyright (c) 2026 NAIWeaver Contributors — see LICENSES/NAIWeaver-MIT.txt.
// Port of NAIWeaver's buildNaiGenerateBody (MIT, ststoryweaver/NAIWeaver),
// extended with V4 and the V5 Full "Medium" effort model.

import { modelByKey, wireModelId, MEDIUM_EFFORT } from './models.js';

/** Strip backslashes (meaningless in NovelAI prompts) and dangling separators at the ends. */
export const sanitize = (s) => String(s ?? '').replace(/\\/g, '').trim().replace(/^[,\s]+|[,\s]+$/g, '');
const r3 = (v) => Math.round(v * 1000) / 1000;
/** Old-style 5x5 grid centre (0.1, 0.3, 0.5, 0.7, 0.9) */
export const snapGrid = (v) => Math.min(0.9, Math.max(0.1, Math.round((v - 0.1) / 0.2) * 0.2 + 0.1));

const QUOTED = /"([^"\n]+)"|「([^」\n]+)」/g;
const HAS_TEXT = /(?:^|[\n,])\s*text\s*:/i;
function quoted(s) { return [...String(s).matchAll(QUOTED)].map((m) => (m[1] || m[2] || '').trim()).filter(Boolean); }
/** V5 auto text: quoted strings are appended as a `teXt:` block. */
export function applyAutoText(prompt, extra = []) {
  if (HAS_TEXT.test(prompt)) return prompt;
  const q = [...quoted(prompt), ...extra.flatMap(quoted)];
  if (!q.length) return prompt;
  const t = prompt.trimEnd();
  return `${t}${t.endsWith(',') ? ' ' : ', '}teXt: ${q.join('\n\n')}`;
}

/** Variety+ sigma floor (NovelAI sends 58 at 832x1216 and scales it with the canvas). */
export const varietySigma = (w, h) => Math.round(58 * Math.sqrt((w * h) / (832 * 1216)) * 1000) / 1000;

/**
 * job = {
 *  modelKey, effort, action ('generate'|'img2img'|'infill'),
 *  prompt, uc (final strings), width, height, seed, steps, scale, sampler, noiseSchedule, cfgRescale, varietyPlus,
 *  characters: [{prompt, uc, center:{x,y}}], interactions: [{sources:[i], targets:[i], action, type:'st'|'mutual'}],
 *  useCoords, image, mask, strength, noise, colorCorrect, upscaledEnhance, director:{...}, vibes:{...}, transparent
 * }
 */
export function buildBody(job) {
  const model = modelByKey(job.modelKey);
  const action = job.action || 'generate';
  // V5 Curated inpaints through the V4.5 Curated wire model, so shape the body for that.
  const bodyModel = action === 'infill' && model.inpaintBodyKey ? modelByKey(model.inpaintBodyKey) : model;
  const caps = bodyModel.caps;
  const medium = model.effort && job.effort === 'medium';
  const transparent = !!job.transparent && caps.transparency;

  let steps = job.steps, sampler = job.sampler === 'ddim' ? 'k_euler_ancestral' : job.sampler;
  let uc = sanitize(job.uc);
  let chars = (job.characters || []).slice(0, caps.maxCharacters);
  if (medium) {
    steps = MEDIUM_EFFORT.steps; sampler = MEDIUM_EFFORT.sampler;
    // NovelAI blanks custom and per-character UC on Medium (Heavy preset only).
    uc = sanitize(job.ucPresetText ?? uc);
    chars = chars.map((c) => ({ ...c, uc: '' }));
  }

  let input = sanitize(job.prompt) + (transparent ? ', transparent background' : '');
  if (caps.autoText) input = applyAutoText(input, chars.map((c) => sanitize(c.prompt)));

  const multi = chars.length > 0;
  // AI's choice: use_coords off and every centre at the middle, exactly as NovelAI's site sends it, so
  // positions placed earlier by hand can't leak into the request
  const useCoords = multi && job.useCoords === true;
  const center = (c) => !useCoords ? { x: 0.5, y: 0.5 } : caps.freeformPosition ? { x: r3(c.x), y: r3(c.y) } : { x: snapGrid(c.x), y: snapGrid(c.y) };

  const captions = chars.map((c, i) => {
    let cap = sanitize(c.prompt);
    for (const it of job.interactions || []) {
      const a = sanitize(it.action).trim();
      if (!a) continue;
      if (it.type === 'mutual') { if (it.sources.includes(i) || it.targets.includes(i)) cap = `mutual#${a}, ${cap}`; }
      else if (it.sources.includes(i)) cap = `source#${a}, ${cap}`;
      else if (it.targets.includes(i)) cap = `target#${a}, ${cap}`;
    }
    return { char_caption: cap, centers: [center(c.center)] };
  });

  const sendDirector = caps.characterReference && (action !== 'infill' || caps.characterReferenceInfill || job.refsInfill) && job.director?.images?.length > 0;
  const sendVibes = model.caps.vibeTransfer && caps.vibeTransfer && !sendDirector && job.vibes?.images?.length > 0;
  const inpaintStrength = action === 'infill' ? Math.round((job.strength ?? 1) * 100) / 100 : null;

  const p = {
    params_version: bodyModel.paramsVersion,
    width: job.width, height: job.height, scale: job.scale, sampler, steps, seed: job.seed, n_samples: 1,
    noise_schedule: caps.noiseSchedule && ['karras', 'exponential', 'polyexponential'].includes(job.noiseSchedule) ? job.noiseSchedule : 'karras',
  };
  if (bodyModel.family !== 'v5') { p.sm = false; p.sm_dyn = false; }
  p.dynamic_thresholding = false;
  if (caps.cfgRescale && !medium) p.cfg_rescale = job.cfgRescale ?? 0;
  if (caps.varietyPlus) p.skip_cfg_above_sigma = job.varietyPlus ? varietySigma(job.width, job.height) : null;
  p.uc = uc;
  if (multi) p.characterPrompts = captions.map((c) => ({ prompt: c.char_caption, uc: '', center: c.centers[0], enabled: true }));
  p.v4_prompt = { caption: { base_caption: input, char_captions: captions }, use_coords: useCoords, use_order: true };
  p.v4_negative_prompt = {
    caption: { base_caption: uc, char_captions: chars.map((c) => ({ char_caption: sanitize(c.uc), centers: [center(c.center)] })) },
    legacy_uc: false,
  };
  if (multi) p.characterPrompts.forEach((cp, i) => { cp.uc = sanitize(chars[i].uc); });
  if (bodyModel.family === 'v5' && sampler === 'k_euler_ancestral') { p.deliberate_euler_ancestral_bug = false; p.prefer_brownian = true; }
  if (transparent) { p.straight_alpha = true; p.tag_hint_transparent_background = true; }

  if (action !== 'generate' && job.image) p.image = job.image;
  if (action === 'infill' && job.mask) p.mask = job.mask;
  if (action !== 'generate' && job.strength != null) p.strength = job.strength;
  if (inpaintStrength != null) {
    p.inpaintImg2ImgStrength = inpaintStrength;
    if (inpaintStrength < 1) p.img2img = { strength: inpaintStrength, color_correct: job.colorCorrect ?? true };
  }
  if (action === 'img2img') { p.noise = job.noise ?? 0; p.extra_noise_seed = job.seed; }
  if (action === 'img2img' && caps.maxEnhance && job.upscaledEnhance) p.upscaled_enhance = true;
  if (action !== 'generate') p.add_original_image = job.addOriginal ?? true;

  if (sendDirector) {
    const d = job.director;
    p.director_reference_images = d.images;
    p.director_reference_descriptions = d.descriptions;
    p.director_reference_strength_values = d.strengths;
    p.director_reference_secondary_strength_values = d.secondary;
    p.director_reference_information_extracted = d.info;
  }
  if (sendVibes) {
    p.reference_image_multiple = job.vibes.images;
    p.reference_strength_multiple = job.vibes.strengths;
    p.reference_information_extracted_multiple = job.vibes.info;
  }

  return { input, model: wireModelId(model, action, job.effort), action, parameters: p };
}
