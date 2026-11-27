// The top of the main page: the start card before any capture, the one-time offer of automatic
// refresh, or one status line with at most one action (see lib/next-step.js for the order).

import { loginText, nextStep } from '../../lib/next-step.js';
import { CHASE } from '../../lib/chase.js';
import { liveWaits } from '../../lib/login-wait.js';
import { canSyncProgram, programById, selectedPrograms } from '../../lib/programs.js';
import { grantPermission, oneClick, startChaseLogin, startLogin } from '../actions.js';
import { reportHint } from '../diagnostics.js';
import { group, h } from '../dom.js';
import { memberText } from '../../lib/mask.js';
import { keyEnding } from '../../lib/member-suffix.js';
import { loginsOf } from '../../lib/signed-in.js';
import { readPref, render, send, shownAccount, shownMember, showError, ui } from '../ui.js';
import { NOTIFY_PROMPT_DONE, notifyPromptView } from './notifications.js';
import { programSwitches } from './programs.js';
import { isEnglish, listText, t } from '../../lib/i18n.js';

// Signed in somewhere else: read the program now instead of waiting for the tab AwardOwl opened.
async function readLoginNow(programId) {
  ui.status = { kind: 'ok', text: t('正在读取…'), reading: true };
  render();
  try {
    const res = await send({ type: 'loginReadNow', programId });
    if (!res?.ok) throw new Error(res?.error || t('没能读取。'));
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
  if (action.type === 'chase-login') return startChaseLogin(false, action.expect ?? null, action.another === true);
  if (action.type === 'chase-current-page') return startChaseLogin(true);
  if (action.type === 'grant') return grantPermission(action.programs);
  if (action.type === 'login') return startLogin(action.programId, false, action.expect ?? null, action.another === true);
  if (action.type === 'login-read-now') return readLoginNow(action.programId);
  return null;
};

// Before the first capture: choose sites, sign in to them, start.
function startView() {
  const chosen = selectedPrograms(ui.dashboard?.settings).length;
  const step = (n, text, note = null) => h('div', { class: 'list-row step' }, h('span', { class: 'step-no', 'aria-hidden': 'true' }, n),
    h('span', null, text, note ? h('span', { class: 'step-note muted small' }, note) : null));
  return group({ title: t('开始使用'), cls: 'start' },
    step('1', t('选择要显示和同步的网站')),
    programSwitches({ indent: true }),
    // Refresh on visit is on by default: say so before it first happens.
    step('2', t('在 Chrome 里登录这些网站'), t('之后你访问这些网站、并且已登录时，插件会顺手刷新数据。可在「设置 › 自动刷新」关闭。')),
    h('div', { class: 'list-row step' },
      h('span', { class: 'step-no', 'aria-hidden': 'true' }, '3'),
      h('button', { class: 'primary', disabled: !chosen || ui.busy || ui.savingPrograms, onclick: () => oneClick(null, 'setup') }, t('开始抓取'))));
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
      if (ui.status?.reading) ui.status = { kind: 'warn', text: t('已取消等待。') };
      try {
        const result = await send({ type: step.cancel || 'cancelChaseLogin' });
        if (!result?.ok) throw new Error(result?.error || t('无法结束登录等待。'));
      } catch (err) {
        showError(err);
        render();
      }
    } }, step.dismiss) : null);
}

// A card's sign-in that waits for its own account while another of the user's accounts is (or
// was) signed in: sign out, sign in as this one. A sign-in to add another account (wait.another)
// waits the same way for any account but the one signed in when it began. readAs: a read that got
// the account still signed in.
function switchWaitLine(wait) {
  const program = programById(wait.programId);
  const suffixOf = (key) => ui.dashboard?.accounts?.find((acc) => acc.accountKey === key)?.account?.memberSuffix ?? key.split(':')[1];
  // As its card names it ("账户 2" with numbers hidden); an account no card names, by its ending.
  const member = (key) => shownAccount(key, suffixOf(key)) ?? memberText(shownMember(suffixOf(key)));
  const wanted = wait.expect ? member(wait.expect) : t('要添加的账户');
  const here = ui.activeTabId != null && ui.activeTabId === wait.tabId;
  const detail = [
    wait.readAs ? (wait.another ? t('刚才读到的还是{who}，已更新那张卡。', { who: member(wait.readAs) })
      : t('刚才读到的还是{who}，已保存到那张卡。', { who: member(wait.readAs) })) : null,
    t('在{where}上退出当前账户，再登录{who}，{then}。', { where: here ? t('这个标签页') : t('打开的网站'), who: wanted,
      then: wait.another ? t('读完自动加到卡片里') : t('登录后会自动读取') }),
  ].filter(Boolean).join(isEnglish() ? ' ' : '');
  const name = program?.name || wait.programId;
  const text = wait.expect ? t('等待切换到 {name} {who}', { name, who: wanted }) : t('等待登录另一个 {name} 账户', { name });
  return statusLine({ kind: 'permission', text, detail,
    ...(here ? { action: { type: 'login-read-now', programId: wait.programId, label: t('已切换') } }
      : { action: { type: 'login', programId: wait.programId, expect: wait.expect ?? null, another: Boolean(wait.another), label: t('回到网站') },
        extra: { type: 'login-read-now', programId: wait.programId, label: t('已切换') } }),
    dismiss: t('取消等待'), cancel: 'cancelLogins' });
}

// Sites AwardOwl opened for signing in again, still waiting (or reading) and still synced.
function loginWaitLine() {
  const waits = liveWaits(ui.loginWaits).filter(({ programId }) => canSyncProgram(ui.dashboard?.settings, programId));
  if (!waits.length) return null;
  const programs = waits.map(({ programId }) => programById(programId)).filter(Boolean);
  const names = listText(programs.map((program) => program.name));
  if (waits.every(({ status }) => status === 'reading')) {
    return statusLine({ kind: 'permission', text: t('已登录，正在读取 {names}', { names }) });
  }
  const [first] = waits.filter(({ status }) => status === 'waiting');
  if (first.expect || first.another) return switchWaitLine(first);
  if (ui.activeTabId != null && ui.activeTabId === first.tabId) {
    return statusLine({ kind: 'permission', text: t('等待登录 {names}', { names }),
      detail: t('就是这个标签页。登录后会自动读取；已经登录了就点「我已登录」。'),
      action: { type: 'login-read-now', programId: first.programId, label: t('我已登录') }, dismiss: t('取消等待'), cancel: 'cancelLogins' });
  }
  return statusLine({ kind: 'permission', text: t('等待登录 {names}', { names }),
    detail: t('在打开的网站上登录，登录后会自动读取。已经在别的标签页登录了？点「我已登录」。'),
    action: { type: 'login', programId: first.programId, label: t('回到网站') },
    extra: { type: 'login-read-now', programId: first.programId, label: t('我已登录') },
    dismiss: t('取消等待'), cancel: 'cancelLogins' });
}

// A Chase sign-in in words, by one of its card keys: "尾号 0075 等 3 张卡".
function chaseLoginText(key) {
  const accounts = ui.dashboard?.accounts || [];
  const login = loginsOf(programById(CHASE.id), accounts).find((cards) => cards.some((acc) => acc.accountKey === key));
  const member = (suffix) => memberText(shownMember(suffix));
  return login ? loginText(login, accounts, member) : member(keyEnding(key));
}

// Chase's wait for one of the user's Chase sign-ins while another is (or was) signed in, or for
// another sign-in than the one signed in when it began, to add it (wait.another).
function chaseSwitchLine(wait) {
  const here = ui.activeTabId != null && ui.activeTabId === wait.tabId;
  const wanted = wait.expect ? t('有{cards}的账号', { cards: chaseLoginText(wait.expect) }) : t('要添加的 Chase 账号');
  const detail = [
    wait.readAs ? (wait.another ? t('刚才读到的还是{who}，已更新它的卡片。', { who: chaseLoginText(wait.readAs) })
      : t('刚才读到的还是{who}，已保存到它的卡片。', { who: chaseLoginText(wait.readAs) })) : null,
    t('在{where}退出，再登录{who}，显示可用积分后会自动读取。', { where: here ? t('这个标签页') : t(' Chase 官网'), who: wanted }),
  ].filter(Boolean).join(isEnglish() ? ' ' : '');
  return statusLine({ kind: 'permission', text: wait.expect ? t('等待切换 Chase 账号') : t('等待登录另一个 Chase 账号'), detail,
    ...(here ? { action: { type: 'chase-current-page', label: t('读取当前页') } }
      : { action: { type: 'chase-login', expect: wait.expect ?? null, another: Boolean(wait.another), label: t('回到 Chase') },
        extra: { type: 'chase-current-page', label: t('读取当前页') } }),
    dismiss: t('取消等待') });
}

export function nextStepViews(result, hasSignInAction) {
  const withResult = (view) => [view, result];
  const status = canSyncProgram(ui.dashboard?.settings, CHASE.id) ? ui.chaseLogin?.status : null;
  if (!ui.busy && status === 'waiting' && ui.chaseLogin.expiresAt > Date.now()) {
    if (ui.chaseLogin.expect || ui.chaseLogin.another) return withResult(chaseSwitchLine(ui.chaseLogin));
    // On the waiting tab itself "回到 Chase" would do nothing: offer the read of this page instead.
    // Elsewhere: back to that tab, or (signed in in another tab) read the Chase page in front.
    if (ui.activeTabId != null && ui.activeTabId === ui.chaseLogin.tabId) {
      return withResult(statusLine({ kind: 'permission', text: t('等待 Chase 显示积分'),
        detail: t('就是这个标签页。登录后显示出可用积分会自动读取；已经显示了就点「读取当前页」。'),
        action: { type: 'chase-current-page', label: t('读取当前页') }, dismiss: t('取消等待') }));
    }
    return withResult(statusLine({ kind: 'permission', text: t('等待 Chase 显示积分'),
      detail: t('在官网登录。Chase 显示可用积分后会自动更新。已经在别的标签页登录了？切到那一页再点开插件，点「读取当前页」。'),
      action: { type: 'chase-login', label: t('回到 Chase') }, extra: { type: 'chase-current-page', label: t('读取当前页') }, dismiss: t('取消等待') }));
  }
  if (!ui.busy && status && (status === 'expired' || ui.chaseLogin.expiresAt <= Date.now())) {
    return withResult(statusLine({ kind: 'attention', text: t('Chase 登录等待已结束'),
      detail: t('如果你已打开 Chase 账户列表或积分首页，可以直接读取这页。'),
      action: { type: 'chase-current-page', label: t('从当前积分页读取'), prominent: true }, dismiss: t('关闭') }));
  }
  const waiting = ui.busy ? null : loginWaitLine();
  if (waiting) return withResult(waiting);
  // A notification check the user started stays until they answer it.
  if (ui.notifyCheck?.scope === 'main') return withResult(notifyPromptView(null));
  const step = nextStep({ dashboard: ui.dashboard, busy: ui.busy, notifyPromptDone: readPref(NOTIFY_PROMPT_DONE) === '1' });
  if (!ui.busy && ui.dashboard) reportHint(step, ui.dashboard);
  if (!step) return withResult(null);
  // A first run blocked by sign-in offers the login buttons above the setup list.
  if (step.kind === 'onboarding') return hasSignInAction ? [result, startView()] : withResult(startView());
  if (step.kind === 'notify-prompt') return withResult(notifyPromptView(step));
  return withResult(statusLine(step));
}
