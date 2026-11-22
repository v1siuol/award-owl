// The result box under the sync card, and the prompt for missing site permissions.

import { h } from '../dom.js';
import { requestHostPermission, siteNames } from '../permissions.js';
import { refresh, render, send, shownText, ui } from '../ui.js';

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

export function permissionView(programs) {
  return h('section', { class: 'status warn', role: 'status' },
    h('p', null, `自动刷新需要读取 ${siteNames(programs)} 的权限。`),
    h('div', { class: 'row' },
      h('button', {
        class: 'primary',
        onclick: async () => {
          send({ type: 'disarmOneClick' });
          const granted = await requestHostPermission(programs);
          ui.status = granted ? { kind: 'ok', text: `已授予读取 ${siteNames(programs)} 的权限。` } : { kind: 'error', text: '没有授权。' };
          await refresh();
        },
      }, '授予权限'),
    ),
  );
}
