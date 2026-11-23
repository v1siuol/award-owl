// Popup entry: two pages, follows the background's progress, and starts up.
//   main      what to do next (or the start card), the expiry summary, the account cards
//   settings  sites, automatic refresh, reminders, appearance, debug log, data
// ui.js keeps the shared state, preferences and formatting; views call render() after a change.
// actions.js sends requests to the background; dom.js builds elements; views/*.js one part each.

import { CHASE_LOGIN_KEY } from '../lib/chase.js';
import { LOGIN_WAIT_KEY } from '../lib/login-wait.js';
import { progressStatus } from '../lib/one-click-status.js';
import { syncablePrograms } from '../lib/programs.js';
import { oneClick } from './actions.js';
import { reportAwardsRender } from './diagnostics.js';
import { h, hideTip, icon } from './dom.js';
import { applyTheme, refresh, render, savedTheme, setMasked, setRenderer, showError, statusForDisplay, ui } from './ui.js';
import { placeAccountMenu } from './views/account.js';
import { accountsView } from './views/accounts.js';
import { expirySummaryView } from './views/expiry-summary.js';
import { nextStepViews } from './views/next-step.js';
import { profileCaptureView, profileTabs } from './views/profiles.js';
import { settingsView } from './views/settings.js';
import { statusView } from './views/status.js';

const app = document.getElementById('app');
applyTheme(savedTheme());

function go(page) {
  ui.page = page;
  ui.renamingProfile = null;
  ui.debugLog = null;
  ui.pageOutline = null;
  ui.outlineHelp = null;
  ui.notice = null;
  ui.notifyCheck = null;
  render();
  window.scrollTo(0, 0);
  document.querySelector(page === 'settings' ? '.nav-back' : '.nav-settings')?.focus();
}

function headerView() {
  if (ui.page === 'settings') {
    return h('header', { class: 'top nav' },
      h('button', { type: 'button', class: 'ghost nav-back', onclick: () => go('main') }, icon('back'), '返回'),
      h('h1', { class: 'nav-title' }, '设置'),
      h('span', { class: 'nav-spacer', 'aria-hidden': 'true' }));
  }
  // One-click always has its place at the top once there is something to refresh, whatever the
  // line under it offers (a question, a sign-in): hints on the page can point to it by name.
  const canRefresh = ui.dashboard && (ui.dashboard.accounts.length || ui.dashboard.anySavedAccounts) &&
    syncablePrograms(ui.dashboard.settings).length > 0;
  const allRun = ui.busy && !(ui.runPrograms?.length < syncablePrograms(ui.dashboard?.settings).length);
  return h('header', { class: 'top' },
    h('div', { class: 'brand' }, h('img', { src: '../../icons/icon-32.png', alt: '', width: 20, height: 20 }), 'AwardOwl'),
    h('div', { class: 'row top-actions' },
      // One-click: every synced site. The icon turns while a run of every site is going (a card's own
      // run turns that card's icon).
      canRefresh ? h('button', {
        type: 'button', class: `ghost icon-button refresh-button${allRun ? ' spinning' : ''}`, disabled: ui.busy || ui.savingPrograms,
        onclick: () => oneClick(), 'aria-label': ui.busy ? '正在抓取' : '一键抓取全部网站', 'data-tip': ui.busy ? '正在抓取…' : '一键抓取全部网站',
      }, icon('refresh')) : null,
      // While numbers are hidden the eye says so in words, so the state is clear in a screenshot.
      h('button', {
        type: 'button', class: `ghost icon-button${ui.masked ? ' on' : ''}`, 'aria-pressed': String(ui.masked), onclick: () => setMasked(!ui.masked),
        'aria-label': ui.masked ? '显示数字' : '隐藏数字',
        'data-tip': ui.masked ? '数字已隐藏（导出也打码）。点一下显示' : '点一下隐藏会员号、余额和金额，方便截图分享',
      }, icon(ui.masked ? 'eye-off' : 'eye'), ui.masked ? '已隐藏' : null),
      h('button', { type: 'button', class: 'ghost icon-button nav-settings', 'aria-label': '设置', 'data-tip': '设置', onclick: () => go('settings') }, icon('gear')),
    ),
  );
}

let showingOnboardingLogin = false;
setRenderer(() => {
  hideTip();
  const status = statusForDisplay();
  const result = ui.page === 'main' && status ? statusView(status) : null;
  const hasSignInAction = status?.actions?.some(({ type }) => type === 'login' || type === 'chase-login');
  const lead = ui.page === 'main' ? nextStepViews(result, hasSignInAction) : [];
  const onboardingLogin = Boolean(result && lead[0] === result);
  // Settings report under the group that was used (ui.notice); the status box is the main page's.
  const page = ui.page === 'settings'
    ? [headerView(), settingsView()]
    : [headerView(), profileTabs(), ...lead, profileCaptureView(), expirySummaryView(), accountsView()];
  app.replaceChildren(...page.filter(Boolean));
  // The "开始抓取" button sits below the site list, so its click may have left the popup scrolled down.
  if (onboardingLogin && !showingOnboardingLogin) window.scrollTo(0, 0);
  showingOnboardingLogin = onboardingLogin;
  placeAccountMenu();
  if (ui.page === 'main') reportAwardsRender(app, ui.dashboard, status);
});

// Progress comes from the background through session storage, so it also shows in a popup
// opened while a run (from this popup, a closed one, or the schedule) is going.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session') return;
  const login = changes[CHASE_LOGIN_KEY];
  if (login) ui.chaseLogin = login.newValue;
  const waits = changes[LOGIN_WAIT_KEY];
  if (waits) ui.loginWaits = waits.newValue ?? null;
  const progress = changes.progress?.newValue;
  const finished = changes.lastOneClick?.newValue;
  if (progress?.running) {
    ui.busy = true;
    ui.status = progressStatus(progress);
    render();
  } else if (finished && (ui.busy || finished.resumedLogin || finished.background)) {
    ui.status = { captureResult: finished };
    ui.statusOpen = {}; // a new result unfolds as it says
    if (!finished.resumedLogin && !finished.background) ui.busy = false;
    refresh().catch((err) => { showError(err); render(); });
  } else if (progress?.reset && ui.busy && !ui.ownRun) {
    // The worker was stopped mid-run and has started again: the run this popup was showing will
    // not report back. (A run this popup starts may itself wake the worker; it answers its request.)
    ui.busy = false;
    ui.status = { kind: 'warn', text: '抓取被中断，请再点一次右上角的刷新。' };
    refresh().catch((err) => { showError(err); render(); });
  } else if (login || waits) {
    render();
  }
});

async function init() {
  // A run may be going, or may have finished while no popup was open.
  const { progress, lastOneClick, [CHASE_LOGIN_KEY]: chaseLogin, [LOGIN_WAIT_KEY]: loginWaits } = await chrome.storage.session
    .get(['progress', 'lastOneClick', CHASE_LOGIN_KEY, LOGIN_WAIT_KEY]).catch(() => ({}));
  ui.chaseLogin = chaseLogin;
  ui.loginWaits = loginWaits ?? null;
  // Whether the user is already on the tab a sign-in waits on ("回到 …" would do nothing there).
  ui.activeTabId = (await chrome.tabs?.query?.({ active: true, currentWindow: true }).catch(() => []))?.[0]?.id ?? null;
  if (progress?.running) {
    ui.busy = true;
    ui.status = progressStatus(progress);
  } else if (lastOneClick && Date.now() - Date.parse(lastOneClick.finishedAt) < 10 * 60 * 1000) {
    ui.status = { captureResult: lastOneClick };
  }
  render();
  await refresh();
}

init().catch((err) => {
  showError(err);
  render();
});
