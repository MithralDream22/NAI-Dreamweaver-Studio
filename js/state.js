// Application state: settings (app preferences) and gen (the current generation setup).
// Both persist to localStorage. Large binary data (images) lives in IndexedDB (db.js).

import { Emitter, persisted, uid } from './util.js';

export const events = new Emitter();

const settings = {
  apiKey: '',
  // appearance (TrueScribe themes)
  followSystem: false, lightId: 'peach', darkId: 'novelai', fixedId: 'novelai', themeVersion: 1,
  // models
  showCurated: false,
  // enhance (upscale) defaults: V5 High effort, strength 0.2, noise 0, Max
  enhance: { modelKey: 'v5', effort: 'high', strength: 0.2, noise: 0, scale: 'max' },
  showEnhanceControls: false,
  // prompt editor
  autocomplete: true, tagSources: { danbooru: true, e621: true }, weightStep: 0.05, underscoreToSpace: true,
  tagAssist: true, tagAutoPlace: true,
  // canvas
  touchMode: null, wheelZoom: true,   // touchMode: 'auto' | 'pan' | 'paint' (null: from the old penOnly switch)
  // generation
  autoDownload: false, askWhereToSave: false, askDownloadTags: true, v5InpaintIgnoreRefs: true, keepMaskAfterInpaint: false, historyLimit: 1500,
  layoutHistoryRight: true,
};

const gen = {
  modelKey: 'v45', effort: 'high',
  prompt: '', uc: '', quality: true, qualityId: 'standard', ucPreset: 'heavy',
  width: 832, height: 1216,
  steps: 23, scale: 5, sampler: 'k_euler_ancestral', noiseSchedule: 'karras', cfgRescale: 0, varietyPlus: false,
  seed: '', transparent: false, furry: false, resGroup: 'Normal',
  characters: [],
  interactions: [],
  useCoords: false,
  vibes: [], refs: [],
  i2i: { strength: 0.7, inpaintStrength: 1, noise: 0, colorCorrect: true, restitch: false, focusRes: 'free', focusShape: true, focusCap: false, focusBorderOn: false, focusBorder: 32 },
  perFamily: {},
};

const ui = {
  sections: { characters: true, vibes: false, refs: false, settings: true, resolution: true },
  sidebarWidth: 420, historyWidth: 132, promptTab: 'prompt',
};

const chunks = { list: [] };

export const state = { settings, gen, ui, chunks };

const saveSettings = persisted('ndws.settings.v1', settings);
const saveGen = persisted('ndws.gen.v1', gen);
const saveUi = persisted('ndws.ui.v1', ui);
const saveChunks = persisted('ndws.chunks.v1', chunks);
// merge nested defaults that may be missing in older saves
// one-time repair: Reuse / import used to take Medium effort's fixed 14 steps over as the Steps setting
if (!gen.stepsFix14) {
  if (gen.steps === 14) gen.steps = 23;
  for (const f of Object.values(gen.perFamily || {})) if (f && f.steps === 14) f.steps = 23;
  gen.stepsFix14 = true;
}
settings.enhance = { modelKey: 'v5', effort: 'high', strength: 0.2, noise: 0, scale: 'max', ...settings.enhance };
gen.i2i = { strength: 0.7, inpaintStrength: 1, noise: 0, colorCorrect: true, restitch: false, focusRes: 'free', focusShape: true, focusCap: false, focusBorderOn: false, focusBorder: 32, ...gen.i2i };

// one-time switch to the NovelAI theme as the new default
if ((settings.themeVersion || 1) < 2) {
  Object.assign(settings, { followSystem: false, fixedId: 'novelai', darkId: 'novelai', themeVersion: 2 });
  saveSettings();
}

export function saveAll() { saveSettings(); saveGen(); saveUi(); saveChunks(); }

/** Change a gen field and notify. */
export function setGen(patch, source) {
  Object.assign(gen, patch);
  saveGen();
  events.emit('gen', patch, source);
}
export function setSettings(patch) {
  Object.assign(settings, patch);
  saveSettings();
  events.emit('settings', patch);
}
export function setUi(patch) { Object.assign(ui, patch); saveUi(); }
export function saveChunkList() { saveChunks(); events.emit('chunks'); }
export const touchGen = (what) => { saveGen(); events.emit('gen', { [what]: true }); };

export function newCharacter(prompt = '', name = '') {
  return { id: uid(), name, prompt, uc: '', x: 0.5, y: 0.5, enabled: true };
}
