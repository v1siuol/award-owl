// System notifications and the toolbar badge.
// Ids carry the account key ("award|marriott:1234|...") or the program ("relogin|hyatt"),
// so a click can open the right site.

import { CAPTURE_TIMEOUT_ERROR } from '../lib/capture-policy.js';
import { CHASE } from '../lib/chase.js';
import { todayISO } from '../lib/dates.js';
import { PROGRAMS } from '../lib/programs.js';
import { dueReminders } from '../lib/reminders.js';
import { buildDashboard } from '../lib/store.js';
import { exclusive, loadState } from './state.js';

const ICON_URL = () => chrome.runtime.getURL('icons/icon-128.png');
const notify = (id, title, message, priority = 0) =>
  chrome.notifications.create(id, { type: 'basic', iconUrl: ICON_URL(), title, message, priority });

// Reminders due today and the badge count. Call inside `exclusive`, or use runChecks.
export async function runChecksUnlocked() {
  const state = await loadState();
  const today = todayISO();
  const { notifications, notified } = dueReminders({ ...state, today });
  for (const n of notifications) notify(n.id, n.title, n.message, 1);
  await chrome.storage.local.set({ notified });
  const { expiringSoon } = buildDashboard(state.records, state.settings, today);
  await chrome.action.setBadgeBackgroundColor({ color: '#b91c1c' });
  await chrome.action.setBadgeText({ text: expiringSoon ? String(expiringSoon) : '' });
}
export const runChecks = () => exclusive(runChecksUnlocked);

// step: the run's timeout step, when there is one, says which page and where it stopped.
export function notifyCaptureTimeout(program, step = null) {
  const label = step && program.pages.find(({ page }) => page === step.page)?.label;
  const where = step?.detail ? ` ${label ? `${label}：` : ''}${step.detail}` : '';
  notify(`capture-timeout|${program.id}`, program.name, `${CAPTURE_TIMEOUT_ERROR}${where}`);
}

export const notifyDialogBlock = (program, step) => notify(`dialog-blocked|${program.id}:${step.page}`,
  `${program.name}：网页弹窗挡住了抓取`, `${step.error} 点这里打开账户页，处理弹窗后再抓一次。`);

export const notifyRelogin = (program) => notify(`relogin|${program.id}`, `${program.name}：需要重新登录`,
  program.id === CHASE.id ? `点这里打开 ${program.site}。在 Chase 官网登录后，AwardOwl 会继续本次抓取。`
    : `后台刷新时发现 ${program.name} 登录已失效。点这里打开 ${program.site}，登录后再抓一次。`, 1);

export const notifyChaseCaptured = () => notify('chase-captured', 'AwardOwl：Chase 积分已更新', '打开 AwardOwl 查看可用积分。');

export const notifyOneClick = (title, message) => notify('one-click', title, message);

export function openFromNotification(id) {
  const program = PROGRAMS.find((p) => id.includes(`|${p.id}:`) || id.endsWith(`|${p.id}`));
  if (program) {
    const page = id.startsWith('dialog-blocked|') ? program.pages.find((p) => id === `dialog-blocked|${program.id}:${p.page}`) : null;
    chrome.tabs.create({ url: page?.url || program.openUrl });
  }
  chrome.notifications.clear(id);
}
