// NovelAI image model registry and per-model capability table.
// Parts adapted from NAIWeaver (https://github.com/ststoryweaver/NAIWeaver), MIT License,
// Copyright (c) 2026 NAIWeaver Contributors — see LICENSES/NAIWeaver-MIT.txt.
// Capability data follows NAIWeaver's research of NovelAI's own frontend
// (nai_model.dart, MIT) plus the V5 Full effort toggle (2026-10-08) and V4.

const CAPS_V4 = {
  vibeTransfer: true, characterReference: false, preciseReferenceV5: false, characterReferenceInfill: false,
  varietyPlus: true, noiseSchedule: true, cfgRescale: true, transparency: false, freeformPosition: false,
  canPositionOneCharacter: false, autoText: false, maxEnhance: false, opusUsageLimit: false, maxCharacters: 6,
};
const CAPS_V45 = { ...CAPS_V4, characterReference: true, characterReferenceInfill: true };
const CAPS_V5 = {
  vibeTransfer: false, characterReference: true, preciseReferenceV5: true, characterReferenceInfill: false,
  varietyPlus: false, noiseSchedule: false, cfgRescale: true, transparency: true, freeformPosition: true,
  canPositionOneCharacter: true, autoText: true, maxEnhance: true, opusUsageLimit: true, maxCharacters: 32,
};

const Q_V5 = [
  { id: 'standard', label: 'Standard', suffix: 'very aesthetic, masterpiece, no text' },
  { id: 'light', label: 'Light', suffix: 'very aesthetic, amazing quality, no text' },
];
const UC_HEAVY_45 = 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page';
const UC_LIGHT_45 = 'lowres, bad hands, bad anatomy, artistic error, sepia, white haze, worst quality, very displeasing, jpeg artifacts, 0::ai-generated::';
const UC_FURRY = '{worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic';
const UC_45 = [
  { id: 'heavy', label: 'Heavy', text: UC_HEAVY_45 },
  { id: 'light', label: 'Light', text: UC_LIGHT_45 },
  { id: 'human', label: 'Human Focus', text: UC_HEAVY_45 + ', @_@, mismatched pupils, glowing eyes, bad anatomy' },
  { id: 'furry', label: 'Furry Focus', text: UC_FURRY },
  { id: 'none', label: 'None', text: '' },
];
const UC_V4 = [
  { id: 'heavy', label: 'Heavy', text: 'blurry, lowres, error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, multiple views, logo, too many watermarks, white blank page, blank page' },
  { id: 'light', label: 'Light', text: 'blurry, lowres, error, worst quality, bad quality, jpeg artifacts, very displeasing, white blank page, blank page' },
  { id: 'none', label: 'None', text: '' },
];
const UC_V4C = [
  { id: 'heavy', label: 'Heavy', text: 'blurry, lowres, error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, logo, dated, signature, multiple views, gigantic breasts, white blank page, blank page' },
  { id: 'light', label: 'Light', text: 'blurry, lowres, error, worst quality, bad quality, jpeg artifacts, very displeasing, logo, dated, signature, white blank page, blank page' },
  { id: 'none', label: 'None', text: '' },
];

export const SAMPLERS = [
  ['k_euler_ancestral', 'Euler Ancestral'], ['k_euler', 'Euler'], ['k_dpmpp_2s_ancestral', 'DPM++ 2S Ancestral'],
  ['k_dpmpp_2m_sde', 'DPM++ 2M SDE'], ['k_dpmpp_2m', 'DPM++ 2M'], ['k_dpmpp_sde', 'DPM++ SDE'],
];
export const NOISE_SCHEDULES = ['karras', 'exponential', 'polyexponential'];

/** family: 'v5' | 'v45' | 'v4' */
export const MODELS = [
  {
    key: 'v5', id: 'nai-diffusion-5-full', inpaintId: 'nai-diffusion-5-full-inpainting',
    mediumId: 'nai-diffusion-5-full-medium', mediumInpaintId: 'nai-diffusion-5-full-medium-inpainting',
    label: 'NAI Diffusion V5 Full', short: 'V5', family: 'v5', curated: false, caps: CAPS_V5, paramsVersion: 4,
    defaults: { steps: 23, scale: 7, sampler: 'k_euler_ancestral', cfgRescale: 0 }, quality: Q_V5, uc: UC_45, effort: true,
  },
  {
    key: 'v45', id: 'nai-diffusion-4-5-full', inpaintId: 'nai-diffusion-4-5-full-inpainting',
    label: 'NAI Diffusion V4.5 Full', short: 'V4.5', family: 'v45', curated: false, caps: CAPS_V45, paramsVersion: 3,
    defaults: { steps: 23, scale: 5, sampler: 'k_euler_ancestral', cfgRescale: 0 },
    quality: [{ id: 'standard', label: 'Standard', suffix: 'very aesthetic, masterpiece, no text' }], uc: UC_45,
  },
  {
    key: 'v4', id: 'nai-diffusion-4-full', inpaintId: 'nai-diffusion-4-full-inpainting',
    label: 'NAI Diffusion V4 Full', short: 'V4', family: 'v4', curated: false, caps: CAPS_V4, paramsVersion: 3,
    defaults: { steps: 23, scale: 5, sampler: 'k_euler_ancestral', cfgRescale: 0 },
    quality: [{ id: 'standard', label: 'Standard', suffix: 'no text, best quality, very aesthetic, absurdres' }], uc: UC_V4,
  },
  // ---- curated (hidden unless enabled in Settings)
  {
    key: 'v5c', id: 'nai-diffusion-5-curated', inpaintId: 'nai-diffusion-4-5-curated-inpainting', inpaintBodyKey: 'v45c',
    label: 'NAI Diffusion V5 Curated', short: 'V5C', family: 'v5', curated: true, caps: CAPS_V5, paramsVersion: 4,
    defaults: { steps: 23, scale: 7, sampler: 'k_euler_ancestral', cfgRescale: 0 }, quality: Q_V5, uc: UC_45,
  },
  {
    key: 'v45c', id: 'nai-diffusion-4-5-curated', inpaintId: 'nai-diffusion-4-5-curated-inpainting',
    label: 'NAI Diffusion V4.5 Curated', short: 'V4.5C', family: 'v45', curated: true, caps: CAPS_V45, paramsVersion: 3,
    defaults: { steps: 23, scale: 5, sampler: 'k_euler_ancestral', cfgRescale: 0 },
    quality: [{ id: 'standard', label: 'Standard', suffix: 'very aesthetic, masterpiece, no text, -0.8::feet::, rating:general' }], uc: UC_45,
  },
  {
    key: 'v4c', id: 'nai-diffusion-4-curated-preview', inpaintId: 'nai-diffusion-4-curated-inpainting',
    label: 'NAI Diffusion V4 Curated', short: 'V4C', family: 'v4', curated: true, caps: CAPS_V4, paramsVersion: 3,
    defaults: { steps: 23, scale: 5, sampler: 'k_euler_ancestral', cfgRescale: 0 },
    quality: [{ id: 'standard', label: 'Standard', suffix: 'rating:general, amazing quality, very aesthetic, absurdres' }], uc: UC_V4C,
  },
];

export const MEDIUM_EFFORT = { steps: 14, sampler: 'k_euler_ancestral', ucPreset: 'heavy' };

export function modelByKey(key) { return MODELS.find((m) => m.key === key) || MODELS[1]; }
export function modelById(id) {
  if (!id) return null;
  const s = String(id).toLowerCase();
  return MODELS.find((m) => [m.id, m.inpaintId, m.mediumId, m.mediumInpaintId].includes(s))
    || (s.includes('4-5') ? MODELS.find((m) => m.key === (s.includes('curated') ? 'v45c' : 'v45'))
      : s.includes('diffusion-5') ? MODELS.find((m) => m.key === (s.includes('curated') ? 'v5c' : 'v5'))
        : s.includes('diffusion-4') ? MODELS.find((m) => m.key === (s.includes('curated') ? 'v4c' : 'v4')) : null);
}
export function visibleModels(showCurated) { return MODELS.filter((m) => showCurated || !m.curated); }

/** Wire model id for an action, honouring the V5 Full effort toggle. */
export function wireModelId(model, action, effort = 'high') {
  const medium = model.effort && effort === 'medium';
  if (action === 'infill') return medium ? model.mediumInpaintId : model.inpaintId;
  return medium ? model.mediumId : model.id;
}

// ------------------------------------------------------------------ resolutions

export const RESOLUTIONS = [
  { group: 'Normal', items: [['Portrait', 832, 1216], ['Landscape', 1216, 832], ['Square', 1024, 1024]] },
  { group: 'Large', items: [['Portrait', 1024, 1536], ['Landscape', 1536, 1024], ['Square', 1472, 1472]] },
  { group: 'Wallpaper', items: [['Portrait', 1088, 1920], ['Landscape', 1920, 1088]] },
  { group: 'Small', items: [['Portrait', 512, 768], ['Landscape', 768, 512], ['Square', 640, 640]] },
];
/** The free (Opus) NovelAI shapes; used by Extend Canvas. */
export const FREE_SHAPES = [
  { id: 'portrait', label: 'Portrait', w: 832, h: 1216 },
  { id: 'landscape', label: 'Landscape', w: 1216, h: 832 },
  { id: 'square', label: 'Square', w: 1024, h: 1024 },
];
export const MAX_PIXELS = 3145728;
export const snap64 = (v) => Math.max(64, Math.round(v / 64) * 64);

// ------------------------------------------------------------------ Anlas estimate (NovelAI frontend formula)

export function estimateAnlas({ width, height, steps, isOpus = false, strength = 1, upscaledEnhance = false, preciseRefs = 0, vibes = 0, medium = false, v5 = false }) {
  const area = Math.max(1, width) * Math.max(1, height);
  // Medium effort: the unrounded 23-step price divided by 1.75 (per NovelAI's client).
  let raw = 2.951823174884865e-6 * area + 5.753298233447344e-7 * area * (medium ? 23 : steps);
  raw = medium ? raw / 1.75 : Math.ceil(raw);
  // V5 costs 1.5× (NovelAI's web client). Enhance "Max" uses NAIWeaver's factor fitted to live V5 charges.
  const factor = upscaledEnhance ? 1.46 : v5 ? 1.5 : 1;
  let per = Math.max(Math.ceil(raw * strength * factor), 2);
  const free = isOpus && !upscaledEnhance && area <= 1048576 && steps <= 28;
  const base = free ? 0 : per;
  return { total: base + preciseRefs * 5 + Math.max(0, vibes - 4) * 2, base, free, per };
}

/**
 * Director Tools (augment-image), as NovelAI's web client prices them (via novelai-python): the image is
 * scaled into 1–3 MP and priced as a 28-step generation, free on Opus at ≤ 1 MP; background removal is
 * 3× that + 5 and never free.
 */
export function estimateToolAnlas(tool, width, height, isOpus = false) {
  let w = width, h = height;
  if (w * h > MAX_PIXELS) { const f = Math.sqrt(MAX_PIXELS / (w * h)); w = Math.floor(w * f); h = Math.floor(h * f); }
  if (w * h < 1048576) { const f = Math.sqrt(1048576 / (w * h)); w = Math.floor(w * f); h = Math.floor(h * f); }
  const area = w * h, bg = tool === 'bg-removal';
  const price = Math.max(Math.ceil(2.951823174884865e-6 * area + 5.753298233447344e-7 * area * 28), 2);
  if (bg) return 3 * price + 5;
  return isOpus && area <= 1048576 ? 0 : price;
}
