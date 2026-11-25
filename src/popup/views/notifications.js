// Whether reminders reach the user: the one-time question on the main page, and the check behind
// it (also in settings). The worker can only say whether Chrome lets AwardOwl notify; whether the
// system then shows it, no API tells. So the check sends a test notification and asks.
//
// ui.notifyCheck stages: checking → sent (asks "did you see it?") → seen / missing (how to turn
// them on, then test again); denied when Chrome itself blocks AwardOwl; failed when the request failed.

import { saveSettings } from '../actions.js';
import { h } from '../dom.js';
import { render, send, ui, writePref } from '../ui.js';
import { t } from '../../lib/i18n.js';

export const NOTIFY_PROMPT_DONE = 'notifyPromptDone';

// Where to turn notifications on, per system (chrome.runtime.getPlatformInfo().os). Written in
// Chinese: t() each where it is shown.
const HOW_TO = {
  mac: [
    '打开「系统设置 › 通知」，在应用列表里找到「Google Chrome」（有两个同名的，都要打开）。',
    '打开「允许通知」，提醒样式选「横幅」或「提醒」，不要选「无」。',
    '在控制中心确认没开「专注」（勿扰）。',
    '改完后按 ⌘Q 完全退出 Chrome 再打开，然后发一条测试通知。',
  ],
  win: [
    '打开「设置 › 系统 › 通知」，打开「通知」总开关。',
    '在下面的应用列表里打开「Google Chrome」。',
    '确认没开「请勿打扰」（Windows 10 叫「专注助手」）。',
    '然后发一条测试通知。',
  ],
  other: [
    '在系统的通知设置里允许「Google Chrome」显示通知。',
    '确认没开勿扰模式，然后发一条测试通知。',
  ],
};

export async function checkNotifications(scope) {
  ui.notifyCheck = { scope, stage: 'checking' };
  render();
  try {
    const res = await send({ type: 'testNotification' });
    if (!res?.ok) throw new Error(res?.error || t('没能发出测试通知。'));
    ui.notifyCheck = { scope, stage: res.level === 'granted' ? 'sent' : 'denied', os: res.os };
  } catch (err) {
    ui.notifyCheck = { scope, stage: 'failed', error: err?.message || String(err) };
  }
  render();
}

// The main page has no switch, so the outcome goes in its status box (marked, so a later change
// of the switch can take it back down). In settings the switch itself says it: nothing is added.
function finish(scope, text) {
  ui.notifyCheck = null;
  writePref(NOTIFY_PROMPT_DONE, '1');
  if (text && scope === 'main') ui.status = { kind: 'ok', text, notify: true };
  render();
}

const button = (label, onclick, cls = 'link') => h('button', { type: 'button', class: cls, onclick }, label);

// The check's current stage, as a few lines with its buttons.
export function notifyCheckBody(check) {
  const { scope, stage } = check;
  const again = button(t('再发一条测试通知'), () => checkNotifications(scope), 'secondary');
  if (stage === 'checking') return [h('p', null, t('正在发测试通知…'))];
  if (stage === 'sent') {
    return [
      h('p', null, t('已发出一条「AwardOwl 测试通知」，看到了吗？')),
      h('div', { class: 'row' },
        button(t('看到了'), () => finish(scope, t('通知已开启。')), 'secondary'),
        button(t('没看到'), () => { ui.notifyCheck = { ...check, stage: 'missing' }; render(); })),
    ];
  }
  if (stage === 'missing') {
    return [
      h('p', null, t('Chrome 已经发出，但系统没有显示。按下面打开：')),
      h('ol', { class: 'notify-steps' }, (HOW_TO[check.os] || HOW_TO.other).map((line) => h('li', null, t(line)))),
      h('div', { class: 'row' }, again, button(t('先不管'), () => finish(scope))),
    ];
  }
  if (stage === 'denied') {
    return [
      h('p', null, t('Chrome 关闭了 AwardOwl 的通知，系统设置里改不回来。')),
      h('p', { class: 'muted small' }, t('先在「设置 › 数据」导出 JSON 备份，然后在 chrome://extensions 移除 AwardOwl 再重新添加，通知会恢复（本地数据会清空）。')),
      h('div', { class: 'row' }, again, button(t('先不管'), () => finish(scope))),
    ];
  }
  return [
    h('p', null, t('没能发出测试通知：{error}', { error: check.error })),
    h('div', { class: 'row' }, again, button(t('先不管'), () => finish(scope))),
  ];
}

// Main page: the one-time question, or the check it started.
export function notifyPromptView(step) {
  if (ui.notifyCheck?.scope === 'main') {
    return h('section', { class: 'next-step notify-check', 'aria-label': t('检查通知') }, notifyCheckBody(ui.notifyCheck));
  }
  const no = async () => {
    if (await saveSettings({ notifications: false })) finish('main', t('已关闭通知。需要时可在「设置 › 提醒」打开。'));
  };
  return h('section', { class: 'next-step prompt', 'aria-label': step.text },
    h('div', { class: 'prompt-text' }, h('p', { class: 'prompt-title' }, step.text), h('p', { class: 'muted small' }, step.detail)),
    h('div', { class: 'row' },
      button(t('不用了'), no),
      button(t('需要'), () => checkNotifications('main'), 'secondary')));
}

// Settings › 提醒: the switch, a test button, and the check under them. The switch only saves;
// a test notification is sent only when the user asks for one.
export function notifySettingsRows(settings) {
  const on = settings.notifications !== false;
  const toggle = h('input', { type: 'checkbox', role: 'switch', checked: on });
  // The switch shows the state; only a failed save says something. Whatever an earlier check said
  // ("通知已开启。" on the main page) no longer holds, so it is taken down.
  toggle.addEventListener('change', () => {
    writePref(NOTIFY_PROMPT_DONE, '1');
    ui.notifyCheck = null;
    if (ui.notice?.scope === 'reminders') ui.notice = null;
    if (ui.status?.notify) ui.status = null;
    saveSettings({ notifications: toggle.checked }, 'reminders');
  });
  const check = ui.notifyCheck?.scope === 'reminders' ? ui.notifyCheck : null;
  return [
    h('label', { class: 'list-row check' }, h('span', null, t('系统通知')), toggle),
    on && !check ? h('div', { class: 'list-row' }, button(t('发一条测试通知'), () => checkNotifications('reminders'))) : null,
    check ? h('div', { class: 'list-row notify-check' }, h('div', null, notifyCheckBody(check))) : null,
  ];
}

