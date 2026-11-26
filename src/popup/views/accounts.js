// The account cards in the user's own order, by drag and drop or ↑/↓ on a card's handle.
// Like the theme the order only concerns this popup, so it lives in the popup's localStorage.

import { applyOrder, moveKey, stepKey } from '../../lib/order.js';
import { accountGroupsForDisplay } from '../../lib/store.js';
import { h, hideTip } from '../dom.js';
import { render, savedOrder, ui, writePref } from '../ui.js';
import { accountView, canChooseSections, groupView, sectionsHintDue } from './account.js';
import { t } from '../../lib/i18n.js';

export const shownGroups = () => accountGroupsForDisplay(applyOrder(ui.dashboard?.accounts || [], savedOrder()));
const shownKeys = () => shownGroups().map(([first]) => first.accountKey);
function reorder(order, focusKey) {
  const groups = new Map(shownGroups().map((group) => [group[0].accountKey, group]));
  writePref('accountOrder', JSON.stringify(order.flatMap((key) => groups.get(key).map((acc) => acc.accountKey))));
  render();
  if (focusKey) document.querySelector(`.account[data-key="${CSS.escape(focusKey)}"] .drag-handle`)?.focus();
}

// Scrolls to an account's card (and the award in it, when given) and flashes it, for a line in
// the summary at the top. Motion follows the reduced-motion setting.
export function revealAccount(accountKey, awardId = null) {
  const card = document.querySelector(`.account[data-key="${CSS.escape(accountKey)}"]`);
  if (!card) return;
  const award = awardId && card.querySelector(`.award[data-id="${CSS.escape(awardId)}"]`);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  (award || card).scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: award ? 'center' : 'start' });
  for (const el of [card, award].filter(Boolean)) {
    el.classList.remove('flash');
    void el.offsetWidth; // restart the animation when the same line is clicked again
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 1600);
  }
  card.querySelector('.drag-handle, button')?.focus({ preventScroll: true });
}

// Dragging starts only from the handle, so text in a card can still be selected. It runs on
// pointer events rather than HTML drag and drop: a popup doesn't scroll itself during a native
// drag, so a card couldn't be carried past what fits on screen. Near the top or bottom edge the
// page scrolls, faster the closer the pointer gets, and Esc puts the card back.
const DRAG_START_PX = 4;
const EDGE_PX = 64;
const MAX_SCROLL_PX = 22; // per frame, at the very edge or beyond it

let drag = null; // { key, handle, pointerId, startY, y, active, target, after, frame }

const cardOf = (key) => document.querySelector(`.account[data-key="${CSS.escape(key)}"]`);
const clearDropMarks = () => document.querySelectorAll('.drop-before, .drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));

// Where the dragged card would land for the pointer at `y`: before the first other card whose
// middle is below the pointer, else after the last one. Marks it unless the order wouldn't change.
function markDrop() {
  const keys = shownKeys();
  const others = keys.filter((k) => k !== drag.key).map(cardOf).filter(Boolean);
  let target = others.find((card) => {
    const r = card.getBoundingClientRect();
    return drag.y < r.top + r.height / 2;
  });
  const after = !target;
  target ||= others.at(-1);
  const order = target ? moveKey(keys, drag.key, target.dataset.key, after) : keys;
  const changed = order.some((k, i) => k !== keys[i]);
  drag.target = changed ? target.dataset.key : null;
  drag.after = after;
  clearDropMarks();
  if (changed) target.classList.add(after ? 'drop-after' : 'drop-before');
}

// The speed to scroll at for the pointer at `y`: negative near the top (under the sticky title
// bar), positive near the bottom, 0 in between. It ramps up so a slow approach stays fine-grained.
function edgeSpeed(y) {
  const top = document.querySelector('.top')?.getBoundingClientRect().bottom ?? 0;
  const bottom = window.innerHeight;
  const ramp = (depth) => Math.round(MAX_SCROLL_PX * Math.min(1, depth / EDGE_PX) ** 2);
  if (y < top + EDGE_PX) return -ramp(top + EDGE_PX - y);
  if (y > bottom - EDGE_PX) return ramp(y - (bottom - EDGE_PX));
  return 0;
}

function autoScroll() {
  if (!drag?.active) return;
  const speed = edgeSpeed(drag.y);
  const page = document.scrollingElement;
  const before = page.scrollTop;
  if (speed) page.scrollTop += speed;
  if (page.scrollTop !== before) markDrop(); // the cards moved under a still pointer
  drag.frame = requestAnimationFrame(autoScroll);
}

function endDrag(commit) {
  if (!drag) return;
  const { key, handle, pointerId, active, target, after, frame } = drag;
  drag = null;
  cancelAnimationFrame(frame);
  if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
  document.removeEventListener('keydown', onDragKey, true);
  document.body.classList.remove('sorting');
  cardOf(key)?.classList.remove('dragging');
  clearDropMarks();
  if (commit && active && target) reorder(moveKey(shownKeys(), key, target, after));
}

function onDragKey(event) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  endDrag(false);
}

function dragHandle(key) {
  return h('button', {
    type: 'button', class: 'drag-handle', 'aria-label': t('调整顺序：拖动，或按上下方向键'),
    onpointerdown: (event) => {
      if (event.button !== 0 || drag) return;
      const handle = event.currentTarget;
      handle.setPointerCapture(event.pointerId);
      drag = { key, handle, pointerId: event.pointerId, startY: event.clientY, y: event.clientY, active: false, target: null, after: false, frame: 0 };
    },
    onpointermove: (event) => {
      if (drag?.pointerId !== event.pointerId) return;
      drag.y = event.clientY;
      if (!drag.active) {
        if (Math.abs(drag.y - drag.startY) < DRAG_START_PX) return;
        drag.active = true;
        hideTip();
        getSelection()?.removeAllRanges();
        document.body.classList.add('sorting');
        cardOf(key)?.classList.add('dragging');
        document.addEventListener('keydown', onDragKey, true);
        drag.frame = requestAnimationFrame(autoScroll);
      }
      markDrop();
    },
    onpointerup: (event) => { if (drag?.pointerId === event.pointerId) endDrag(true); },
    onpointercancel: () => endDrag(false),
    onlostpointercapture: () => endDrag(false), // e.g. the list was redrawn under the drag
    onkeydown: (event) => {
      const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      if (!step) return;
      event.preventDefault();
      reorder(stepKey(shownKeys(), key, step), key);
    },
  }, '⠿');
}

export function accountsView() {
  const groups = shownGroups();
  // Before the first capture the start card says what to do.
  if (!groups.length) return null;
  const movable = groups.length > 1;
  // The one-time hint about choosing what a card shows goes on the first card that can.
  const hintKey = sectionsHintDue() ? groups.find(canChooseSections)?.[0].accountKey : null;
  return h('section', { class: 'accounts' }, groups.map((group) => {
    const [first] = group;
    const key = first.accountKey;
    const handle = movable ? dragHandle(key) : null;
    const hint = key === hintKey;
    return group.length > 1 ? groupView(group, handle, { hint }) : accountView(first, handle, { hint });
  }));
}
