// Settings dialog.
import { folderLabel, chooseFolder, resetFolder, canPickFolder } from '../downloads.js';
import { h, clear, modal, toast, confirmDialog, downloadBlob, pickFiles, lsGet } from '../util.js';
import { state, setSettings, events, saveAll } from '../state.js';
import { THEMES, activeTheme, pickTheme, drawBackdrop, applyTheme } from '../themes.js';
import { switchEl, slider, seg } from './widgets.js';
import { openHotkeys } from './hotkeysEditor.js';
import { refreshEditors } from './promptEditor.js';
import * as gen from '../generate.js';
import * as db from '../db.js';

function downloadsSection() {
  const s = state.settings;
  const where = h('b.ellipsis', '…');
  const resetBtn = h('button.btn.small.hidden', { title: 'Back to the default folder', on: { click: async () => { await resetFolder(); refresh(); } } }, '↺ Default');
  async function refresh() { const f = await folderLabel(); where.textContent = f.label; where.title = f.label; resetBtn.classList.toggle('hidden', !f.custom); }
  refresh();
  return h('div.col',
    h('div.row', h('span.small.muted', 'Folder'), where),
    h('div.row.wrap',
      canPickFolder() ? h('button.btn.small', { on: { click: async () => { if (await chooseFolder()) refresh(); } } }, '📁 Choose folder…') : h('span.small.muted', 'This browser saves into its own download folder.'),
      resetBtn,
      window.desktop ? h('button.btn.small', { on: { click: () => window.desktop.openImagesFolder() } }, '📂 Open') : null),
    h('p.small.muted', 'Every ⬇️ download, export and project save goes straight into this folder; existing files are never overwritten.' + (window.desktop ? '' : ' In the browser, Chrome and Edge may ask once per session to allow writing there.')),
    switchEl('Ask where to save each time', s.askWhereToSave, (v) => setSettings({ askWhereToSave: v })),
    switchEl('Also save every new image automatically', s.autoDownload, (v) => setSettings({ autoDownload: v })),
    switchEl('Ask for an AI Atelier status & project when downloading', s.askDownloadTags !== false, (v) => setSettings({ askDownloadTags: v }), 'Off: ⬇️ uses the status and projects chosen last time without asking. Automatic saves never get tags.'),
    h('p.small.muted', 'The status, ★ and projects go into the PNG, so AI Atelier sorts the image as soon as it sees it' + (window.desktop ? ' — and right away when it is running.' : '.')));
}

export function openSettings() {
  const s = state.settings;
  const body = h('div.col');

  // API key
  const key = h('input.field', { type: 'password', value: s.apiKey, placeholder: 'pst-…', autocomplete: 'off', spellcheck: false });
  const keyStatus = h('span.small.muted');
  const test = async () => {
    setSettings({ apiKey: key.value.trim() });
    keyStatus.textContent = 'Checking…';
    const sub = await gen.refreshSubscription();
    keyStatus.textContent = !sub ? 'Could not reach NovelAI.' : sub.error ? 'Key rejected.' : `OK · ${sub.anlas.toLocaleString()} Anlas · tier ${sub.tier}${sub.isOpus ? ' (Opus)' : ''}`;
  };
  key.addEventListener('change', test);

  // Themes
  const themeGrid = h('div.theme-grid');
  const drawThemes = () => {
    clear(themeGrid);
    const cur = activeTheme();
    for (const t of THEMES) {
      const cv = h('canvas');
      const b = h('button.theme-sw' + (t.id === cur.id ? '.on' : ''), { title: t.name, on: { click: () => { pickTheme(t); drawThemes(); } } }, cv, h('span', t.name));
      themeGrid.append(b);
      requestAnimationFrame(() => drawBackdrop(cv, t, true));
    }
  };
  drawThemes();

  const sec = (title, ...kids) => h('div.card.col', h('div.label', title), ...kids);
  body.append(
    sec('NovelAI API key',
      h('p.small.muted', 'Use a persistent API token from NovelAI (Account Settings → Get Persistent API Token). It is stored only in this browser.'),
      h('div.row', key, h('button.btn', { on: { click: () => { key.type = key.type === 'password' ? 'text' : 'password'; } } }, '👁'), h('button.btn.primary', { on: { click: test } }, 'Check')),
      keyStatus),
    sec('Appearance',
      switchEl('Follow system dark mode (pairs a day theme with a night theme)', s.followSystem, (v) => { setSettings({ followSystem: v }); applyTheme(); drawThemes(); }),
      themeGrid),
    sec('Models',
      switchEl('Show Curated models', s.showCurated, (v) => setSettings({ showCurated: v })),
      h('p.small.muted', 'Full models V5, V4.5 and V4 are always available. Curated models are hidden unless this is on.'),
      switchEl('Ignore Precise References when inpainting with V5', s.v5InpaintIgnoreRefs, (v) => setSettings({ v5InpaintIgnoreRefs: v }),
        'V5 inpainting does not support Precise Reference yet, so references are left out of V5 inpaints (no 5 Anlas each, Medium effort stays available). Turn this off once NovelAI supports it.'),
      h('p.small.muted', 'V5 inpainting currently can’t use Precise Reference. While this is on, your references are simply not sent with V5 inpaints; switch it off if NovelAI adds support.')),
    sec('Enhance',
      h('p.small.muted', 'Enhance upscales with V5 Full · High effort · strength 0.2 · noise 0 · Max by default, whatever model made the image. Change it with the ▾ next to the Enhance button.'),
      h('button.btn.small', { on: { click: () => { setSettings({ enhance: { modelKey: 'v5', effort: 'high', strength: 0.2, noise: 0, scale: 'max' } }); toast('Enhance defaults restored.', { kind: 'ok' }); } } }, 'Reset Enhance to defaults')),
    sec('Prompt editor',
      switchEl('Tag autocomplete', s.autocomplete, (v) => setSettings({ autocomplete: v })),
      h('div.row', h('span.small', 'Tag sources'),
        switchEl('Danbooru', s.tagSources.danbooru, (v) => setSettings({ tagSources: { ...state.settings.tagSources, danbooru: v } })),
        switchEl('e621', s.tagSources.e621, (v) => setSettings({ tagSources: { ...state.settings.tagSources, e621: v } }))),
      switchEl('Tag order assistant: group related tags and check the order of character prompts', s.tagAssist, (v) => { setSettings({ tagAssist: v }); refreshEditors(); }),
      switchEl('Put new tags in their place in character prompts (autocomplete and Tag Library)', s.tagAutoPlace, (v) => setSettings({ tagAutoPlace: v })),
      switchEl('Insert tags with spaces instead of underscores', s.underscoreToSpace, (v) => setSettings({ underscoreToSpace: v })),
      slider('Scroll step', 0.01, 0.25, 0.01, s.weightStep, (v) => setSettings({ weightStep: v }), { title: 'How much one wheel notch changes a weight group' }),
      h('p.small.muted', h('kbd', 'Ctrl+B'), ' weights the selection as 1::text::. Hover a weighted part and scroll to change it (Shift = fine). ', h('kbd', 'Ctrl+↑/↓'), ' changes the part at the caret, ', h('kbd', 'Ctrl+Shift+B'), ' removes the weight.')),
    sec('Canvas',
      h('div.row.wrap', h('span.grow', 'Touch on the canvas'), seg([['auto', 'Auto'], ['pan', 'Fingers pan'], ['paint', 'Fingers paint']], s.touchMode || (s.penOnly ? 'pan' : 'auto'), (v) => setSettings({ touchMode: v }))),
      h('p.small.muted', 'Mouse and stylus always use the tool and never get in each other’s way: a stroke ignores other devices until it ends, so you can switch between them at any time. Auto: fingers paint until a stylus is used, then they pan and pinch-zoom. The canvas top bar has the same switch.'),
      switchEl('Mouse wheel zooms', s.wheelZoom, (v) => setSettings({ wheelZoom: v }))),
    sec('Hotkeys',
      h('p.small.muted', 'Every keyboard shortcut can be changed. The 8BitDo Micro view plans the controller as a sideways remote (keyboard mode) and can learn the keys its buttons send.'),
      h('div.row.wrap',
        h('button.btn', { on: { click: () => openHotkeys('list') } }, '⌨️ Edit hotkeys…'),
        h('button.btn', { on: { click: () => openHotkeys('remote') } }, '🎮 8BitDo Micro remote…'))),
    sec('Downloads', downloadsSection()),
    sec('History',
      slider('Keep up to', 100, 5000, 100, s.historyLimit, (v) => setSettings({ historyLimit: v }), { title: 'Older images are removed (favourites are kept)' }),
      h('div.row',
        h('button.btn.small', { on: { click: exportSettings } }, '⤓ Export settings'),
        h('button.btn.small', { on: { click: importSettings } }, '⤒ Import'),
        h('span.grow'),
        h('button.btn.small.danger', { on: { click: async () => { if (await confirmDialog('Delete all history images (favourites too)?', 'Delete all', true)) { await db.clearStore('images'); location.reload(); } } } }, 'Clear history'))),
    sec('About',
      h('p.small', 'NAI Dreamweaver Studio is free and open-source software (GPL-3.0). Not affiliated with NovelAI / Anlatan. Built on NAIWeaver (MIT) and NovelAI Creative Studio; tag data from Danbooru and e621. See README for credits.'),
      h('p.small.muted', 'Everything stays in this browser: your key, images, stamps and settings.'),
      window.desktop?.openLog ? h('div.row', h('button.btn.small', { title: 'Shows the app’s log file (errors, crashes and a short line per generation — no prompts, no key)', on: { click: () => window.desktop.openLog() } }, '📄 Open log'), h('span.small.muted', 'Errors and crashes are written there.')) : null),
  );
  modal('Settings', body);
}

function exportSettings() {
  const withKey = switchEl('Include my NovelAI key', true, () => {});
  const m = modal('Export settings', h('div.col',
    h('p.small', 'One file with everything you need on another device: settings, prompt and characters, chunks, hotkeys and the remote, tool settings, stamps, saved vibes and precise references. The image history is not included.'),
    withKey,
    h('p.small.muted', 'With the key, anyone who has the file can use your NovelAI account. Keep it private.'),
    h('div.row', h('span.grow'), h('button.btn.primary', { on: { click: async (e) => {
      e.currentTarget.disabled = true;
      try {
        const { makeBackup } = await import('../backup.js');
        const blob = await makeBackup({ withKey: withKey.querySelector('input')?.checked !== false });
        const d = new Date(), p = (n) => String(n).padStart(2, '0');
        await downloadBlob(blob, `dreamweaver-settings-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.json`, { ask: true });
        m.close?.();
      } catch (err) { toast(err.message, { kind: 'error' }); }
      e.currentTarget.disabled = false;
    } } }, '⤓ Export'))));
}
async function importSettings() {
  const [f] = await pickFiles('application/json,.json');
  if (!f) return;
  try {
    const { describe, restoreBackup } = await import('../backup.js');
    const d = JSON.parse(await f.text());
    const info = describe(d);
    const what = info.old ? 'settings and chunks' : `settings, chunks, ${info.stamps} stamp${info.stamps === 1 ? '' : 's'} and ${info.assets} saved vibe / reference image${info.assets === 1 ? '' : 's'}${info.withKey ? ', and the NovelAI key' : ''}`;
    if (!(await confirmDialog(`Load the ${what} from this file? They replace what this device has now (your image history stays).`, 'Load', true))) return;
    await restoreBackup(d);
    toast('Loaded. Restarting…');
    setTimeout(() => location.reload(), 400);
  } catch (e) { toast(e.message, { kind: 'error' }); }
}
