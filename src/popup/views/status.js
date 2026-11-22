// The result box: a run's outcome, a save that failed, a permission that was refused.

import { startChaseLogin } from '../actions.js';
import { h } from '../dom.js';
import { render, shownText, ui } from '../ui.js';

// Hides the result box. The last one-click result is dropped too, so reopening the popup
// within 10 minutes doesn't bring it back.
function closeStatus() {
  ui.status = null;
  chrome.storage.session.remove('lastOneClick').catch(() => {});
  render();
}

export function statusView(s) {
  const running = s.progress != null;
  const waiting = ui.chaseLogin?.status === 'waiting' && ui.chaseLogin.expiresAt > Date.now();
  const actions = s.actions?.filter((a) => !waiting || a.type !== 'chase-login');
  if (waiting && s.details?.length === 1 && s.actions?.[0]?.type === 'chase-login') return null;
  return h('section', { class: `status ${s.kind}`, role: 'status' },
    h('div', { class: 'status-head' },
      h('p', null, shownText(s.text)),
      running ? null : h('button', { class: 'status-close', 'aria-label': '关闭', 'data-tip': '关闭', onclick: closeStatus }, '×')),
    running ? h('progress', { class: 'progress', max: 1, value: s.progress }) : null,
    s.details?.length ? h('ul', null, s.details.filter(Boolean).map((detail) =>
      typeof detail === 'string' ? h('li', null, shownText(detail)) : h('li', null,
        h('strong', null, shownText(detail.text)),
        detail.items ? h('ul', { class: 'status-items' }, detail.items.map((text) => h('li', null, shownText(text)))) : null,
      ))) : null,
    actions?.length
      ? h('div', null, actions.map((a) => a.detail ? h('p', { class: 'muted small' }, a.detail) : null),
        h('div', { class: 'row' }, actions.map((a) => h('button', { class: 'secondary',
          onclick: () => a.type === 'chase-login' ? startChaseLogin() : chrome.tabs.create({ url: a.url }) }, a.label))))
      : null,
  );
}
