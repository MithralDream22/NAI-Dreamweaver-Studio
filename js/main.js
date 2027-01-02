// NAI Dreamweaver Studio — entry point.
import { state, events, setUi, saveAll } from './state.js';
import { applyTheme } from './themes.js';
import { buildSidebar } from './ui/sidebar.js';
import { buildStage } from './ui/stage.js';
import { restoreChunks } from './ui/chunks.js';
import * as gen from './generate.js';
import { toast, isTyping, clamp } from './util.js';
import { initTooltips } from './tooltips.js';
import * as hotkeys from './hotkeys.js';

applyTheme();
initTooltips();

const sidebarEl = document.getElementById('sidebar');
const stageEl = document.getElementById('stage');
const historyEl = document.getElementById('history');
document.documentElement.style.setProperty('--sidebar-w', state.ui.sidebarWidth + 'px');

buildSidebar(sidebarEl);
buildStage(stageEl, historyEl);
restoreChunks();

// sidebar resize
const rz = document.getElementById('sidebar-resizer');
rz.addEventListener('pointerdown', (e) => {
  e.preventDefault(); rz.classList.add('drag'); rz.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const w = clamp(ev.clientX, 320, innerWidth * 0.7);
    document.documentElement.style.setProperty('--sidebar-w', w + 'px');
    state.ui.sidebarWidth = Math.round(w);
  };
  rz.addEventListener('pointermove', move);
  rz.addEventListener('pointerup', () => { rz.removeEventListener('pointermove', move); rz.classList.remove('drag'); setUi({}); }, { once: true });
});

// global shortcuts
// Generate (Ctrl+Enter by default, rebindable): in the canvas the editor handles it first
hotkeys.on('generate', () => events.emit('generate'));
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return;   // the canvas editor (capture phase) handled it
  // in a prompt box only Ctrl/Alt combinations count (plain keys are typing)
  if (isTyping() && !(e.ctrlKey || e.metaKey || e.altKey)) return;
  hotkeys.dispatch(e, ['global']);
});

// subscription / Anlas
if (state.settings.apiKey) gen.refreshSubscription();
else events.emit('subscription', null);
setInterval(() => { if (state.settings.apiKey && document.visibilityState === 'visible') gen.refreshSubscription(); }, 5 * 60 * 1000);

addEventListener('beforeunload', () => { if (!window.__ndwsSkipSave) saveAll(); });
addEventListener('unhandledrejection', (e) => { console.error('Unhandled:', e.reason?.stack || e.reason); toast(String(e.reason?.message || e.reason), { kind: 'error' }); });
addEventListener('error', (e) => { if (e.error) console.error('Uncaught:', e.error.stack || e.message); });

// desktop app: the window came back after a crash — say so, and where the log is
window.desktop?.lastCrash?.().then((c) => {
  if (!c) return;
  const what = c.gpu ? 'The graphics process crashed' : `The window crashed (${c.reason})`;
  // ran out of memory: make room in the history right away, so it doesn't happen again on the next image
  if (c.reason === 'oom') setTimeout(() => gen.cullHistory('memory').catch(() => {}), 1500);
  toast(`${what} and the app was reloaded — unsaved canvas changes are lost. A log of what happened is in Settings → About → Open log; please send it along with what you were doing.`, { kind: 'error', ms: 20000 });
}).catch(() => {});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
