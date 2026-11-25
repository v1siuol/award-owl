// The result box: a run's outcome, a save that failed, a permission that was refused.

import { liveWait } from '../../lib/login-wait.js';
import { regrant, startChaseLogin, startLogin } from '../actions.js';
import { h } from '../dom.js';
import { render, shownText, ui } from '../ui.js';
import { t } from '../../lib/i18n.js';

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
  if (waiting && s.details?.length === 1 && s.actions?.[0]?.type === 'chase-login') return null;
  // A site already open for signing in keeps its button, marked: it brings that tab back.
  const isWaiting = (a) => (a.type === 'chase-login' && waiting) || (a.type === 'login' && liveWait(ui.loginWaits?.[a.programId]));
  const actions = s.actions?.map((a) => (isWaiting(a) ? { ...a, label: `${a.label}${t('（等待中）')}` } : a));
  const notes = [...new Set((actions || []).map((a) => a.detail).filter(Boolean))];
  // A program's name in bold, then what happened to it; plain lines as they are.
  // A program's changes fold under its name; the user's own unfolding or folding is kept while the
  // popup is open (ui.statusOpen), else the line comes as the status says.
  const changes = (detail) => {
    const open = ui.statusOpen[detail.name] ?? detail.open;
    return h('li', null, h('details', { open, ontoggle: (event) => { ui.statusOpen[detail.name] = event.currentTarget.open; } },
      h('summary', null, h('strong', null, detail.name), t('：{n} 项变化', { n: detail.items.length })),
      h('ul', { class: 'status-items' }, detail.items.map((text) => h('li', null, shownText(text))))));
  };
  const line = (detail) => {
    if (typeof detail === 'string') return h('li', null, shownText(detail));
    if (detail.items) return changes(detail);
    return h('li', null, h('strong', null, detail.name), detail.text ? t('：{text}', { text: shownText(detail.text) }) : null);
  };
  return h('section', { class: `status ${s.kind}`, role: 'status' },
    h('div', { class: 'status-head' },
      h('p', null, shownText(s.text)),
      running ? null : h('button', { class: 'status-close', 'aria-label': t('关闭'), onclick: closeStatus }, '×')),
    running ? h('progress', { class: 'progress', max: 1, value: s.progress }) : null,
    s.details?.length ? h('ul', null, s.details.filter(Boolean).map(line)) : null,
    actions?.length
      ? h('div', { class: 'status-actions' }, notes.map((note) => h('p', { class: 'muted small' }, note)),
        h('div', { class: 'row' }, actions.map((a) => h('button', { class: 'secondary small',
          onclick: () => (a.type === 'chase-login' ? startChaseLogin(false, a.expect ?? null) : a.type === 'login' ? startLogin(a.programId, false, a.expect ?? null)
            : a.type === 'regrant' ? regrant(a.programIds) : chrome.tabs.create({ url: a.url })) }, a.label))))
      : null,
  );
}
