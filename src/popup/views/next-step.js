// The top of the main page: the start card before any capture, the one-time offer of automatic
// refresh, or one status line with at most one action (see lib/next-step.js for the order).

import { AUTO_PROMPT_DAYS, loginText, nextStep } from '../../lib/next-step.js';
import { CHASE } from '../../lib/chase.js';
import { liveWaits } from '../../lib/login-wait.js';
import { canSyncProgram, programById, selectedPrograms } from '../../lib/programs.js';
import { grantPermission, oneClick, saveSettings, startChaseLogin, startLogin } from '../actions.js';
import { reportHint } from '../diagnostics.js';
import { group, h } from '../dom.js';
import { memberText } from '../../lib/mask.js';
import { loginsOf } from '../../lib/signed-in.js';
import { profileName } from '../../lib/profiles.js';
import { readPref, render, send, shownMember, showError, ui, writePref } from '../ui.js';
import { NOTIFY_PROMPT_DONE, notifyPromptView } from './notifications.js';
import { programSwitches } from './programs.js';
import { whoseKey } from './profiles.js';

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
export const act = (action, entry = 'account') => {
  if (action.type === 'one-click') return oneClick(action.programIds, entry);
  if (action.type === 'open') return chrome.tabs.create({ url: action.url });
  if (action.type === 'chase-login') return startChaseLogin(false, action.expect ?? null, action.profile ?? null);
  if (action.type === 'chase-current-page') return startChaseLogin(true);
  if (action.type === 'grant') return grantPermission(action.programs);
  if (action.type === 'login') return startLogin(action.programId, false, action.expect ?? null, action.profile ?? null);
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
      h('button', { class: 'primary', disabled: !chosen || ui.busy || ui.savingPrograms, onclick: () => oneClick(null, 'setup') }, '开始抓取')));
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
    onclick: () => act(action, 'hint') }, action.label);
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

// A card's sign-in that waits for its own account while another of the user's accounts is (or
// was) signed in: sign out, sign in as this one. A profile's sign-in waits the same way for any
// account of that profile (wait.profile). readAs: a read that got another account still.
function switchWaitLine(wait) {
  const program = programById(wait.programId);
  const suffixOf = (key) => ui.dashboard?.allAccounts?.find((acc) => acc.accountKey === key)?.account?.memberSuffix ?? key.split(':')[1];
  const member = (key) => `${whoseKey(key)}${memberText(shownMember(suffixOf(key)))}`;
  const wanted = wait.expect ? member(wait.expect) : `${profileName(ui.dashboard?.profiles, wait.profile) ?? ''}的账户`;
  const here = ui.activeTabId != null && ui.activeTabId === wait.tabId;
  const detail = [
    wait.readAs ? `刚才读到的还是${member(wait.readAs)}，已保存到那张卡。` : null,
    `在${here ? '这个标签页' : '打开的网站'}上退出当前账户，再登录${wanted}，登录后会自动读取。`,
  ].filter(Boolean).join('');
  const text = wait.expect ? `等待切换到 ${program?.name || wait.programId} ${wanted}` : `等待登录 ${program?.name || wait.programId}（${wanted}）`;
  return statusLine({ kind: 'permission', text, detail,
    ...(here ? { action: { type: 'login-read-now', programId: wait.programId, label: '已切换' } }
      : { action: { type: 'login', programId: wait.programId, expect: wait.expect ?? null, profile: wait.profile ?? null, label: '回到网站' },
        extra: { type: 'login-read-now', programId: wait.programId, label: '已切换' } }),
    dismiss: '取消等待', cancel: 'cancelLogins' });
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
  if (first.expect || first.profile) return switchWaitLine(first);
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

// A Chase sign-in in words, by one of its card keys: "尾号 0075 等 3 张卡".
function chaseLoginText(key) {
  const accounts = ui.dashboard?.allAccounts || [];
  const login = loginsOf(programById(CHASE.id), accounts).find((cards) => cards.some((acc) => acc.accountKey === key));
  const member = (suffix) => memberText(shownMember(suffix));
  return `${whoseKey(key)}${login ? loginText(login, accounts, member) : member(key.split(':')[1]?.split('-')[0])}`;
}

// Chase's wait for one of the user's Chase sign-ins (or a profile's) while another is (or was) signed in.
function chaseSwitchLine(wait) {
  const here = ui.activeTabId != null && ui.activeTabId === wait.tabId;
  const wanted = wait.expect ? `有${chaseLoginText(wait.expect)}的账号` : `${profileName(ui.dashboard?.profiles, wait.profile) ?? ''}的 Chase 账号`;
  const detail = [
    wait.readAs ? `刚才读到的还是${chaseLoginText(wait.readAs)}，已保存到它的卡片。` : null,
    `在${here ? '这个标签页' : ' Chase 官网'}退出，再登录${wanted}，显示可用积分后会自动读取。`,
  ].filter(Boolean).join('');
  return statusLine({ kind: 'permission', text: wait.expect ? '等待切换 Chase 账号' : `等待登录${wanted}`, detail,
    ...(here ? { action: { type: 'chase-current-page', label: '读取当前页' } }
      : { action: { type: 'chase-login', expect: wait.expect ?? null, profile: wait.profile ?? null, label: '回到 Chase' },
        extra: { type: 'chase-current-page', label: '读取当前页' } }),
    dismiss: '取消等待' });
}

export function nextStepViews(result, hasSignInAction) {
  const withResult = (view) => [view, result];
  const status = canSyncProgram(ui.dashboard?.settings, CHASE.id) ? ui.chaseLogin?.status : null;
  if (!ui.busy && status === 'waiting' && ui.chaseLogin.expiresAt > Date.now()) {
    if (ui.chaseLogin.expect || ui.chaseLogin.profile) return withResult(chaseSwitchLine(ui.chaseLogin));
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
  if (!ui.busy && ui.dashboard) reportHint(step, ui.dashboard);
  if (!step) return withResult(null);
  // A first run blocked by sign-in offers the login buttons above the setup list.
  if (step.kind === 'onboarding') return hasSignInAction ? [result, startView()] : withResult(startView());
  // The profile's list of sites to sign in to stands in for the line (views/profiles.js).
  if (step.kind === 'profile-empty') return withResult(null);
  if (step.kind === 'notify-prompt') return withResult(notifyPromptView(step));
  if (step.kind === 'auto-prompt') return withResult(autoPromptView(step));
  return withResult(statusLine(step));
}
