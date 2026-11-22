// The top of the main page: the start card before any capture, the one-time offer of automatic
// refresh, or one status line with at most one action (see lib/next-step.js for the order).

import { AUTO_PROMPT_DAYS, nextStep } from '../../lib/next-step.js';
import { CHASE } from '../../lib/chase.js';
import { liveWaits } from '../../lib/login-wait.js';
import { canSyncProgram, programById, selectedPrograms } from '../../lib/programs.js';
import { grantPermission, oneClick, saveSettings, startChaseLogin, startLogin } from '../actions.js';
import { reportHint } from '../diagnostics.js';
import { group, h } from '../dom.js';
import { readPref, render, send, showError, ui, writePref } from '../ui.js';
import { NOTIFY_PROMPT_DONE, notifyPromptView } from './notifications.js';
import { programSwitches } from './programs.js';

// Signed in somewhere else: read the program now instead of waiting for the tab AwardOwl opened.
async function readLoginNow(programId) {
  ui.status = { kind: 'ok', text: '正在读取…', reading: true };
  render();
  try {
    const res = await send({ type: 'loginReadNow', programId });
    if (!res?.ok) throw new Error(res?.error || '没能读取。');
    if (ui.status?.reading) ui.status = null;
  } catch (err) {
    showError(err);
  }
  render();
}

// Runs a status action: the top line's, or a card's (siteIssue), which is for that site alone.
export const act = (action) => {
  if (action.type === 'one-click') return oneClick(action.programIds);
  if (action.type === 'open') return chrome.tabs.create({ url: action.url });
  if (action.type === 'chase-login') return startChaseLogin();
  if (action.type === 'chase-current-page') return startChaseLogin(true);
  if (action.type === 'grant') return grantPermission(action.programs);
  if (action.type === 'login') return startLogin(action.programId);
  if (action.type === 'login-read-now') return readLoginNow(action.programId);
  return null;
};

// Before the first capture: choose sites, sign in to them, start.
function startView() {
  const chosen = selectedPrograms(ui.dashboard?.settings).length;
  const step = (n, text, note = null) => h('div', { class: 'list-row step' }, h('span', { class: 'step-no', 'aria-hidden': 'true' }, n),
    h('span', null, text, note ? h('span', { class: 'step-note muted small' }, note) : null));
  return group({ title: '开始使用', cls: 'start' },
    step('1', '选择要显示和同步的网站'),
    programSwitches({ indent: true }),
    // Refresh on visit is on by default: say so before it first happens.
    step('2', '在 Chrome 里登录这些网站', '之后你访问这些网站、并且已登录时，插件会顺手刷新数据（不点也不滚动你正在看的页面）。可在「设置 › 自动刷新」关闭。'),
    h('div', { class: 'list-row step' },
      h('span', { class: 'step-no', 'aria-hidden': 'true' }, '3'),
      h('button', { class: 'primary', disabled: !chosen || ui.busy || ui.savingPrograms, onclick: () => oneClick() }, '开始抓取')));
}

// After the first capture, once: keep the data fresh on its own?
function autoPromptView(step) {
  const done = () => {
    writePref('autoPromptDone', '1');
    render();
  };
  return h('section', { class: 'next-step prompt', 'aria-label': step.text },
    h('div', { class: 'prompt-text' }, h('p', { class: 'prompt-title' }, step.text), h('p', { class: 'muted small' }, step.detail)),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'link', onclick: done }, '不用了'),
      h('button', { type: 'button', class: 'secondary', onclick: async () => {
        if (await saveSettings({ autoRefreshDays: AUTO_PROMPT_DAYS })) done();
      } }, step.action.label)));
}

function statusLine(step) {
  const { action } = step;
  const button = action && h('button', { type: 'button', class: action.prominent ? 'primary' : 'link', disabled: ui.busy,
    onclick: () => act(action) }, action.label);
  return h('section', { class: `next-step ${step.kind}`, role: 'status' },
    h('div', { class: 'next-step-line' },
      h('span', { class: 'dot', 'aria-hidden': 'true' }),
      h('p', null, step.text),
      action && !action.prominent ? button : null),
    step.detail || action?.detail ? h('p', { class: 'muted small' }, step.detail || action.detail) : null,
    action?.prominent ? button : null,
    step.extra ? h('button', { type: 'button', class: 'link', disabled: ui.busy, onclick: () => act(step.extra) }, step.extra.label) : null,
    step.dismiss ? h('button', { class: 'link', type: 'button', onclick: async () => {
      // A read still going finishes in the background without saving; the box stops waiting for it.
      if (ui.status?.reading) ui.status = { kind: 'warn', text: '已取消等待。' };
      try {
        const result = await send({ type: step.cancel || 'cancelChaseLogin' });
        if (!result?.ok) throw new Error(result?.error || '无法结束登录等待。');
      } catch (err) {
        showError(err);
        render();
      }
    } }, step.dismiss) : null);
}

// Sites AwardOwl opened for signing in again, still waiting (or reading) and still synced.
function loginWaitLine() {
  const waits = liveWaits(ui.loginWaits).filter(({ programId }) => canSyncProgram(ui.dashboard?.settings, programId));
  if (!waits.length) return null;
  const programs = waits.map(({ programId }) => programById(programId)).filter(Boolean);
  const names = programs.map((program) => program.name).join('、');
  if (waits.every(({ status }) => status === 'reading')) {
    return statusLine({ kind: 'permission', text: `已登录，正在读取 ${names}` });
  }
  const [first] = waits.filter(({ status }) => status === 'waiting');
  if (ui.activeTabId != null && ui.activeTabId === first.tabId) {
    return statusLine({ kind: 'permission', text: `等待登录 ${names}`,
      detail: '就是这个标签页。登录后会自动读取；已经登录了就点「我已登录」。',
      action: { type: 'login-read-now', programId: first.programId, label: '我已登录' }, dismiss: '取消等待', cancel: 'cancelLogins' });
  }
  return statusLine({ kind: 'permission', text: `等待登录 ${names}`,
    detail: '在打开的网站上登录，登录后会自动读取。已经在别的标签页登录了？点「我已登录」。',
    action: { type: 'login', programId: first.programId, label: '回到网站' },
    extra: { type: 'login-read-now', programId: first.programId, label: '我已登录' },
    dismiss: '取消等待', cancel: 'cancelLogins' });
}

export function nextStepViews(result, hasSignInAction) {
  const withResult = (view) => [view, result];
  const status = canSyncProgram(ui.dashboard?.settings, CHASE.id) ? ui.chaseLogin?.status : null;
  if (!ui.busy && status === 'waiting' && ui.chaseLogin.expiresAt > Date.now()) {
    // On the waiting tab itself "回到 Chase" would do nothing: offer the read of this page instead.
    // Elsewhere: back to that tab, or (signed in in another tab) read the Chase page in front.
    if (ui.activeTabId != null && ui.activeTabId === ui.chaseLogin.tabId) {
      return withResult(statusLine({ kind: 'permission', text: '等待 Chase 显示积分',
        detail: '就是这个标签页。登录后显示出可用积分会自动读取；已经显示了就点「读取当前页」。',
        action: { type: 'chase-current-page', label: '读取当前页' }, dismiss: '取消等待' }));
    }
    return withResult(statusLine({ kind: 'permission', text: '等待 Chase 显示积分',
      detail: '在官网登录。Chase 显示可用积分后会自动更新。已经在别的标签页登录了？切到那一页再点开插件，点「读取当前页」。',
      action: { type: 'chase-login', label: '回到 Chase' }, extra: { type: 'chase-current-page', label: '读取当前页' }, dismiss: '取消等待' }));
  }
  if (!ui.busy && status && (status === 'expired' || ui.chaseLogin.expiresAt <= Date.now())) {
    return withResult(statusLine({ kind: 'attention', text: 'Chase 登录等待已结束',
      detail: '如果你已打开 Chase 账户列表或积分首页，可以直接读取这页。',
      action: { type: 'chase-current-page', label: '从当前积分页读取', prominent: true }, dismiss: '关闭' }));
  }
  const waiting = ui.busy ? null : loginWaitLine();
  if (waiting) return withResult(waiting);
  // A notification check the user started stays until they answer it.
  if (ui.notifyCheck?.scope === 'main') return withResult(notifyPromptView(null));
  const step = nextStep({ dashboard: ui.dashboard, busy: ui.busy, autoPromptDone: readPref('autoPromptDone') === '1',
    notifyPromptDone: readPref(NOTIFY_PROMPT_DONE) === '1' });
  if (!ui.busy && ui.dashboard) reportHint(step);
  if (!step) return withResult(null);
  // A first run blocked by sign-in offers the login buttons above the setup list.
  if (step.kind === 'onboarding') return hasSignInAction ? [result, startView()] : withResult(startView());
  if (step.kind === 'notify-prompt') return withResult(notifyPromptView(step));
  if (step.kind === 'auto-prompt') return withResult(autoPromptView(step));
  return withResult(statusLine(step));
}
