// Reusable form widgets.
import { h, clamp } from '../util.js';
import { state, setUi } from '../state.js';

export function slider(label, min, max, step, value, onInput, opts = {}) {
  const dec = String(step).includes('.') ? String(step).split('.')[1].length : 0;
  const range = h('input', { type: 'range', min, max, step, value });
  const num = h('input.field.num', { type: 'number', min: opts.numMin ?? min, max: opts.numMax ?? max, step, value: (+value).toFixed(dec) });
  const set = (v, from) => {
    v = clamp(+v, opts.numMin ?? min, opts.numMax ?? max);
    if (from !== range) range.value = v;
    if (from !== num) num.value = (+v).toFixed(dec);
    onInput(+(+v).toFixed(dec));
  };
  range.addEventListener('input', () => set(range.value, range));
  num.addEventListener('change', () => set(num.value, num));
  const el = h('div.slider', { title: opts.title }, h('span.lbl', label), range, num);
  el.setValue = (v) => { range.value = v; num.value = (+v).toFixed(dec); };
  return el;
}

export function switchEl(label, checked, onChange, title) {
  const inp = h('input', { type: 'checkbox', checked });
  inp.addEventListener('change', () => onChange(inp.checked));
  const el = h('label.switch', { title }, inp, h('span', label));
  el.input = inp;
  return el;
}

export function seg(options, value, onPick, cls = '') {
  const el = h('div.seg' + cls);
  const draw = (v) => {
    el.replaceChildren(...options.map(([id, lbl, title]) => h('button' + (id === v ? '.on' : ''), {
      type: 'button', title, on: { click: () => { draw(id); onPick(id); } },
    }, lbl)));
  };
  draw(value);
  el.set = draw;
  return el;
}

export function select(options, value, onChange, cls = '.field') {
  const el = h('select' + cls, ...options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l)));
  el.addEventListener('change', () => onChange(el.value));
  return el;
}

/** Collapsible section; open state remembered in ui.sections[id]. */
export function section(id, title, body, opts = {}) {
  const open = state.ui.sections[id] ?? !opts.closed;
  const count = h('span.count.hidden');
  const head = h('div.sec-head', { role: 'button', tabindex: 0 }, h('span', title), count, opts.extra || null, h('span.chev', '▾'));
  const el = h('section.section' + (open ? '' : '.closed'), head, h('div.sec-body', body));
  const toggle = () => {
    el.classList.toggle('closed');
    setUi({ sections: { ...state.ui.sections, [id]: !el.classList.contains('closed') } });
  };
  head.addEventListener('click', (e) => { if (!e.target.closest('button, input, select')) toggle(); });
  head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  el.setCount = (n) => { count.textContent = n; count.classList.toggle('hidden', !n); };
  el.body = el.querySelector('.sec-body');
  return el;
}

/** Make an element accept dropped image files (and history drags). */
export function dropZone(el, onFiles) {
  el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', (e) => {
    e.preventDefault(); el.classList.remove('over');
    const hid = e.dataTransfer.getData('application/x-ndws-history');
    if (hid) { onFiles(null, hid); return; }
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/') || /\.naiv4vibe(bundle)?$/i.test(f.name));
    if (files.length) onFiles(files);
  });
}
