// The account cards in the user's own order, by drag and drop or ↑/↓ on a card's handle.
// Like the theme the order only concerns this popup, so it lives in the popup's localStorage.

import { applyOrder, moveKey, stepKey } from '../../lib/order.js';
import { accountGroupsForDisplay } from '../../lib/store.js';
import { h, hideTip } from '../dom.js';
import { render, ui, writePref } from '../ui.js';
import { accountView, chaseGroupView } from './account.js';

function savedOrder() {
  try {
    const order = JSON.parse(localStorage.getItem('accountOrder') || '[]');
    return Array.isArray(order) ? order.filter((key) => typeof key === 'string') : [];
  } catch {
    return [];
  }
}
const shownGroups = () => accountGroupsForDisplay(applyOrder(ui.dashboard?.accounts || [], savedOrder()));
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

// Dragging starts only from the handle, so text in a card can still be selected.
let dragKey = null;
const clearDropMarks = () => document.querySelectorAll('.drop-before, .drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
const dropAfter = (card, event) => event.clientY > card.getBoundingClientRect().top + card.offsetHeight / 2;

function dragHandle(key) {
  return h('button', {
    type: 'button', class: 'drag-handle', 'aria-label': '调整顺序：拖动，或按上下方向键', 'data-tip': '拖动调整顺序',
    onpointerdown: (event) => event.currentTarget.closest('.account')?.setAttribute('draggable', 'true'),
    onkeydown: (event) => {
      const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      if (!step) return;
      event.preventDefault();
      reorder(stepKey(shownKeys(), key, step), key);
    },
  }, '⠿');
}

function draggable(card, key) {
  card.dataset.key = key;
  card.addEventListener('dragstart', (event) => {
    dragKey = key;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', key);
    hideTip();
    requestAnimationFrame(() => card.classList.add('dragging'));
  });
  card.addEventListener('dragover', (event) => {
    if (!dragKey || dragKey === key) return;
    event.preventDefault();
    clearDropMarks();
    card.classList.add(dropAfter(card, event) ? 'drop-after' : 'drop-before');
  });
  card.addEventListener('drop', (event) => {
    if (!dragKey || dragKey === key) return;
    event.preventDefault();
    reorder(moveKey(shownKeys(), dragKey, key, dropAfter(card, event)));
  });
  // A press on the handle that never became a drag: the card stops being draggable again.
  card.addEventListener('pointerup', () => {
    if (!dragKey) card.removeAttribute('draggable');
  });
  card.addEventListener('dragend', () => {
    dragKey = null;
    card.removeAttribute('draggable');
    card.classList.remove('dragging');
    clearDropMarks();
  });
  return card;
}

export function accountsView() {
  const groups = shownGroups();
  // Before the first capture the start card says what to do.
  if (!groups.length) return null;
  const movable = groups.length > 1;
  return h('section', { class: 'accounts' }, groups.map((group) => {
    const [first] = group;
    const key = first.accountKey;
    const handle = movable ? dragHandle(key) : null;
    const card = group.length > 1 ? chaseGroupView(group, handle) : accountView(first, handle);
    return movable ? draggable(card, key) : card;
  }));
}
