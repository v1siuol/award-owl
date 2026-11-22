// The account cards in the user's own order, by drag and drop or ↑/↓ on a card's handle.
// Like the theme the order only concerns this popup, so it lives in the popup's localStorage.

import { applyOrder, moveKey, stepKey } from '../../lib/order.js';
import { h, hideTip } from '../dom.js';
import { render, ui, writePref } from '../ui.js';
import { accountView } from './account.js';

function savedOrder() {
  try {
    const order = JSON.parse(localStorage.getItem('accountOrder') || '[]');
    return Array.isArray(order) ? order.filter((key) => typeof key === 'string') : [];
  } catch {
    return [];
  }
}
const shownKeys = () => applyOrder(ui.dashboard?.accounts || [], savedOrder()).map((acc) => acc.accountKey);
function reorder(order, focusKey) {
  writePref('accountOrder', JSON.stringify(order));
  render();
  if (focusKey) document.querySelector(`.account[data-key="${CSS.escape(focusKey)}"] .drag-handle`)?.focus();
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
  const accounts = applyOrder(ui.dashboard?.accounts || [], savedOrder());
  if (!accounts.length) {
    return h('section', { class: 'empty' },
      h('p', null, '还没有数据'),
      h('p', { class: 'muted small' }, '打开要同步的项目，登录对应的网站，然后点「一键抓取」。'),
    );
  }
  return h('section', { class: 'accounts' },
    accounts.map((acc) => (accounts.length > 1 ? draggable(accountView(acc, dragHandle(acc.accountKey)), acc.accountKey) : accountView(acc))));
}
