// App tooltips in place of the browser's: they never cover the control they belong to and are placed on
// the side with more room (above controls in the lower half of the window, below the others), so bars of
// buttons stay usable. They ignore the pointer and disappear on any click, key or scroll.

import { h } from './util.js';

let tip = null, cur = null, timer = 0;

function hide() {
  clearTimeout(timer);
  tip?.classList.remove('on');
  if (cur && !cur.hasAttribute('title') && cur.dataset.tip) cur.setAttribute('title', cur.dataset.tip);
  cur = null;
}

function place(el) {
  const r = el.getBoundingClientRect(), W = innerWidth, H = innerHeight;
  tip.style.left = '0px'; tip.style.top = '0px';
  const t = tip.getBoundingClientRect();
  const gap = 8;
  const above = r.top + r.height / 2 > H / 2;
  let y = above ? r.top - t.height - gap : r.bottom + gap;
  if (y < 4) y = r.bottom + gap;
  if (y + t.height > H - 4) y = Math.max(4, r.top - t.height - gap);
  let x = r.left + r.width / 2 - t.width / 2;
  x = Math.max(6, Math.min(x, W - t.width - 6));
  tip.style.left = Math.round(x) + 'px';
  tip.style.top = Math.round(y) + 'px';
}

export function initTooltips() {
  tip = h('div.app-tip', { role: 'tooltip' });
  document.body.append(tip);
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const el = e.target.closest?.('[title]');
    if (!el || el === cur) return;
    hide();
    const text = el.getAttribute('title');
    if (!text) return;
    cur = el;
    el.dataset.tip = text;
    el.removeAttribute('title');   // no browser tooltip on top of ours
    timer = setTimeout(() => {
      if (cur !== el || !el.isConnected) return;
      tip.textContent = el.dataset.tip;
      place(el);
      tip.classList.add('on');
    }, 450);
  }, true);
  document.addEventListener('pointerout', (e) => {
    if (!cur) return;
    if (e.relatedTarget && cur.contains(e.relatedTarget)) return;
    hide();
  }, true);
  for (const ev of ['pointerdown', 'keydown', 'wheel']) document.addEventListener(ev, hide, true);
  addEventListener('blur', hide);
  addEventListener('scroll', hide, true);
}
