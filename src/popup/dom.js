// DOM helpers shared by the popup views: the element builder, line icons and hover hints.

// Tiny element builder. Text always goes in as text nodes, never as HTML,
// because award labels come from the web page.
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

// With numbers hidden, each run of "•" on the page is drawn as a grey bar (.mask), so a hidden value
// never reads as the "…" menu beside it. The dots stay as its text, for copying and screen readers.
// Text boxes are left alone: a textarea shows only its own text, so a bar in it would drop the
// dots (the debug log's page structure has plenty, Amex writes card endings as "•••• •12345").
const TEXT_BOXES = 'textarea, input, option';
export function markMasks(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.data.includes('•') && !node.parentElement?.closest(TEXT_BOXES)) nodes.push(node);
  }
  for (const node of nodes) {
    node.replaceWith(...node.data.split(/(•+)/).filter(Boolean)
      .map((part) => (part[0] === '•' ? h('span', { class: 'mask' }, part) : part)));
  }
}

// A grouped list in the system style: an optional title above an inset card of rows, and an
// optional note under it. `head` can replace the title with a whole header row.
export function group({ title = null, head = null, note = null, cls = '', label = null } = {}, ...rows) {
  return h('section', { class: `group${cls ? ` ${cls}` : ''}`, 'aria-label': label },
    head || (title ? h('h2', { class: 'group-title' }, title) : null),
    rows.flat().filter(Boolean).length ? h('div', { class: 'card' }, rows) : null,
    note ? (Array.isArray(note) ? note : [note]).map((n) => (typeof n === 'string' ? h('p', { class: 'group-note' }, n) : n)) : null);
}

// Line icons (24×24, stroked like the text around them), drawn as SVG.
const ICONS = {
  eye: [
    ['path', { d: 'M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0' }],
    ['circle', { cx: 12, cy: 12, r: 3 }],
  ],
  chevron: [['path', { d: 'm9 6 6 6-6 6' }]],
  refresh: [['path', { d: 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8' }], ['path', { d: 'M21 3v5h-5' }]],
  back: [['path', { d: 'm15 18-6-6 6-6' }]],
  more: [['circle', { cx: 5, cy: 12, r: 1 }], ['circle', { cx: 12, cy: 12, r: 1 }], ['circle', { cx: 19, cy: 12, r: 1 }]],
  gear: [
    ['path', { d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z' }],
    ['circle', { cx: 12, cy: 12, r: 3 }],
  ],
  copy: [['rect', { x: 8, y: 8, width: 13, height: 13, rx: 2 }], ['path', { d: 'M5 16H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v1' }]],
  check: [['path', { d: 'M20 6 9 17l-5-5' }]],
  // Share: an arrow up out of a tray.
  share: [['path', { d: 'M12 3v12' }], ['path', { d: 'm8 7 4-4 4 4' }], ['path', { d: 'M8 11H6a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-2' }]],
  // The passport: a booklet with a globe.
  passport: [['rect', { x: 5, y: 2, width: 14, height: 20, rx: 2 }], ['circle', { cx: 12, cy: 10, r: 3 }], ['path', { d: 'M9 17h6' }]],
  close: [['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]],
  'eye-off': [
    ['path', { d: 'M10.73 5.08a10.74 10.74 0 0 1 11.2 6.57 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-1.44 2.49' }],
    ['path', { d: 'M14.08 14.16a3 3 0 0 1-4.24-4.24' }],
    ['path', { d: 'M17.48 17.5a10.75 10.75 0 0 1-15.42-5.15 1 1 0 0 1 0-.7 10.75 10.75 0 0 1 4.45-5.14' }],
    ['path', { d: 'm2 2 20 20' }],
  ],
};
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', stroke: 'currentColor',
    'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
  for (const [tag, attrs] of ICONS[name]) {
    const shape = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, value);
    svg.append(shape);
  }
  return svg;
}

// Hover hints: shown after a short pause (the browser's own title tooltip waits about a second,
// showing at once flickers while the mouse passes over), above the element and kept inside the
// popup. Elements opt in with data-tip. Keyboard focus shows them straight away.
const tip = document.body.appendChild(h('div', { class: 'tip', role: 'tooltip', hidden: true }));
function showTip(target) {
  tip.textContent = target.dataset.tip;
  tip.hidden = false;
  const box = target.getBoundingClientRect();
  const width = tip.offsetWidth;
  const left = Math.min(Math.max(8, box.left + box.width / 2 - width / 2), document.documentElement.clientWidth - width - 8);
  const above = box.top - tip.offsetHeight - 6;
  tip.style.left = `${left}px`;
  tip.style.top = `${above >= 4 ? above : box.bottom + 6}px`;
}
const TIP_DELAY_MS = 350;
let tipTimer = null;
let tipTarget = null;
export const hideTip = () => {
  clearTimeout(tipTimer);
  tipTarget = null;
  tip.hidden = true;
};
for (const type of ['mouseover', 'focusin']) {
  document.addEventListener(type, (event) => {
    const target = event.target.closest?.('[data-tip]');
    if (target === tipTarget) return;
    hideTip();
    if (!target) return;
    tipTarget = target;
    tipTimer = setTimeout(() => showTip(target), type === 'focusin' ? 0 : TIP_DELAY_MS);
  });
}
document.addEventListener('mouseleave', hideTip);
// A hint shown at once, for what a click just did ("已复制"); it goes as any other when the pointer leaves.
export function flashTip(target, text) {
  clearTimeout(tipTimer);
  target.dataset.tip = text;
  tipTarget = target;
  showTip(target);
}
document.addEventListener('scroll', hideTip, true);
