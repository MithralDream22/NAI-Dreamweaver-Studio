// NAI Dreamweaver Studio — entry point.
import { state, events, setUi, saveAll } from './state.js';
import { applyTheme } from './themes.js';
import { buildSidebar } from './ui/sidebar.js';
import { buildStage } from './ui/stage.js';
import { restoreChunks } from './ui/chunks.js';
import * as gen from './generate.js';
import { toast, isTyping, clamp } from './util.js';
import { initTooltips } from './tooltips.js';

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
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.defaultPrevented) {   // the sidebar routes it to the canvas while that is open
    e.preventDefault();
    events.emit('generate');
  }
});

// subscription / Anlas
if (state.settings.apiKey) gen.refreshSubscription();
else events.emit('subscription', null);
setInterval(() => { if (state.settings.apiKey && document.visibilityState === 'visible') gen.refreshSubscription(); }, 5 * 60 * 1000);

addEventListener('beforeunload', saveAll);
addEventListener('unhandledrejection', (e) => { console.error(e.reason); toast(String(e.reason?.message || e.reason), { kind: 'error' }); });

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
