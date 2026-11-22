// The top of the main page: the start card before any capture, the one-time offer of automatic
// refresh, or one status line with at most one action (see lib/next-step.js for the order).

import { AUTO_PROMPT_DAYS, nextStep } from '../../lib/next-step.js';
import { CHASE } from '../../lib/chase.js';
import { liveWaits } from '../../lib/login-wait.js';
import { canSyncProgram, programById, selectedPrograms } from '../../lib/programs.js';
import { grantPermission, oneClick, saveSettings, startChaseLogin, startLogin } from '../actions.js';
import { group, h } from '../dom.js';
import { readPref, render, send, showError, ui, writePref } from '../ui.js';
import { NOTIFY_PROMPT_DONE, notifyPromptView } from './notifications.js';
import { programSwitches } from './programs.js';

const act = (action) => {
  if (action.type === 'one-click') return oneClick();
  if (action.type === 'open') return chrome.tabs.create({ url: action.url });
  if (action.type === 'chase-login') return startChaseLogin();
  if (action.type === 'chase-current-page') return startChaseLogin(true);
  if (action.type === 'grant') return grantPermission(action.programs);
  if (action.type === 'login') return startLogin(action.programId);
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
      h('button', { class: 'primary', disabled: !chosen || ui.busy || ui.savingPrograms, onclick: oneClick }, '开始抓取')));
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
    step.dismiss ? h('button', { class: 'link', type: 'button', onclick: async () => {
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
  return statusLine({ kind: 'permission', text: `等待登录 ${names}`,
    detail: '在打开的网站上登录，登录后会自动读取。', action: { type: 'login', programId: first.programId, label: '回到网站' },
    dismiss: '取消等待', cancel: 'cancelLogins' });
}

export function nextStepView(captureStatus) {
  const status = canSyncProgram(ui.dashboard?.settings, CHASE.id) ? ui.chaseLogin?.status : null;
  if (!ui.busy && status === 'waiting' && ui.chaseLogin.expiresAt > Date.now()) {
    return statusLine({ kind: 'permission', text: '等待 Chase 显示积分',
      detail: '在官网登录。Chase 显示可用积分后会自动更新。', action: { type: 'chase-login', label: '回到 Chase' }, dismiss: '取消等待' });
  }
  if (!ui.busy && status && (status === 'expired' || ui.chaseLogin.expiresAt <= Date.now())) {
    return statusLine({ kind: 'attention', text: 'Chase 登录等待已结束',
      detail: '如果你已打开 Chase 账户列表或积分首页，可以直接读取这页。',
      action: { type: 'chase-current-page', label: '从当前积分页读取', prominent: true }, dismiss: '关闭' });
  }
  const waiting = ui.busy ? null : loginWaitLine();
  if (waiting) return waiting;
  // A notification check the user started stays until they answer it.
  if (ui.notifyCheck?.scope === 'main') return notifyPromptView(null);
  const step = nextStep({ dashboard: ui.dashboard, busy: ui.busy, autoPromptDone: readPref('autoPromptDone') === '1',
    notifyPromptDone: readPref(NOTIFY_PROMPT_DONE) === '1' });
  if (!step) return null;
  if (step.action?.type === 'chase-login' && captureStatus?.actions?.some((action) => action.type === 'chase-login')) return null;
  if (step.kind === 'onboarding') return startView();
  if (step.kind === 'notify-prompt') return notifyPromptView(step);
  if (step.kind === 'auto-prompt') return autoPromptView(step);
  return statusLine(step);
}
