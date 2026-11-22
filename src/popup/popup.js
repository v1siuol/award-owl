// Popup entry: lays out the views, follows the background's progress, and starts up.
//   ui.js           shared state, preferences and formatting; views call render() after a change
//   dom.js          the element builder, icons and hover hints
//   views/*.js      one file per part of the popup
// Views take what they show from the dashboard and the program adapters (lib/programs.js);
// none of them asks which program an account belongs to.

import { oneClickStatus, progressStatus } from '../lib/one-click-status.js';
import { syncablePrograms } from '../lib/programs.js';
import { h, hideTip, icon } from './dom.js';
import { autoEnabled, programsWithoutPermission } from './permissions.js';
import { applyTheme, refresh, render, savedTheme, send, setMasked, setRenderer, showError, ui } from './ui.js';
import { accountsView } from './views/accounts.js';
import { expirySummaryView } from './views/expiry-summary.js';
import { settingsView } from './views/settings.js';
import { permissionView, statusView } from './views/status.js';
import { syncView } from './views/sync.js';

const app = document.getElementById('app');
applyTheme(savedTheme());

function headerView() {
  return h('header', { class: 'top' },
    h('div', { class: 'brand' }, h('img', { src: '../../icons/icon-32.png', alt: '', width: 20, height: 20 }), 'AwardOwl'),
    h('div', { class: 'row top-actions' },
      h('button', {
        class: `ghost icon-button${ui.masked ? ' on' : ''}`, 'aria-pressed': String(ui.masked), onclick: () => setMasked(!ui.masked),
        'aria-label': ui.masked ? '显示数字' : '隐藏数字',
        'data-tip': ui.masked ? '数字已隐藏（导出也打码）。点一下显示' : '点一下隐藏会员号、余额和金额，方便截图分享',
      }, icon(ui.masked ? 'eye-off' : 'eye')),
      h('button', { class: 'ghost', onclick: () => { ui.showSettings = !ui.showSettings; render(); } }, ui.showSettings ? '收起设置' : '设置'),
    ),
  );
}

async function exportAs(format) {
  const res = await send({ type: 'exportData', format, masked: ui.masked });
  if (!res?.ok) {
    ui.status = { kind: 'error', text: res?.error || '导出失败。' };
    render();
  }
}

function footerView() {
  const masked = ui.masked ? '（已打码）' : '';
  return h('footer', { class: 'bottom' },
    h('span', { class: 'muted small' }, '数据只存在这个浏览器里'),
    h('div', { class: 'row' },
      h('button', { class: 'secondary', onclick: () => exportAs('csv') }, `导出 CSV${masked}`),
      h('button', { class: 'secondary', onclick: () => exportAs('json') }, `导出 JSON${masked}`),
    ),
  );
}

setRenderer(() => {
  hideTip();
  const missing = programsWithoutPermission(syncablePrograms(ui.dashboard?.settings));
  app.replaceChildren(
    ...[
      headerView(),
      expirySummaryView(),
      syncView(),
      ui.status ? statusView() : null,
      autoEnabled(ui.dashboard?.settings) && missing.length ? permissionView(missing) : null,
      ui.showSettings ? settingsView() : null,
      accountsView(),
      footerView(),
    ].filter(Boolean),
  );
});

// Progress comes from the background through session storage, so it also shows in a popup
// opened while a run (from this popup, a closed one, or the schedule) is going.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session') return;
  const progress = changes.progress?.newValue;
  if (progress?.running) {
    ui.busy = true;
    ui.status = progressStatus(progress);
    render();
  } else if (changes.lastOneClick?.newValue && ui.busy) {
    ui.status = oneClickStatus(changes.lastOneClick.newValue);
    ui.busy = false;
    refresh();
  }
});

async function init() {
  // A run may be going, or may have finished while no popup was open.
  const { progress, lastOneClick } = await chrome.storage.session.get(['progress', 'lastOneClick']).catch(() => ({}));
  if (progress?.running) {
    ui.busy = true;
    ui.status = progressStatus(progress);
  } else if (lastOneClick && Date.now() - Date.parse(lastOneClick.finishedAt) < 10 * 60 * 1000) {
    ui.status = oneClickStatus(lastOneClick);
  }
  render();
  await refresh();
}

init().catch((err) => {
  showError(err);
  render();
});
