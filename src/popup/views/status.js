// The result box: a run's outcome, a save that failed, a permission that was refused.

import { h } from '../dom.js';
import { render, shownText, ui } from '../ui.js';

// Hides the result box. The last one-click result is dropped too, so reopening the popup
// within 10 minutes doesn't bring it back.
function closeStatus() {
  ui.status = null;
  chrome.storage.session.remove('lastOneClick').catch(() => {});
  render();
}

export function statusView() {
  const s = ui.status;
  const running = s.progress != null;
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
    s.actions?.length
      ? h('div', { class: 'row' }, s.actions.map((a) =>
        h('button', { class: 'secondary', onclick: () => chrome.tabs.create({ url: a.url }) }, a.label)))
      : null,
  );
}
