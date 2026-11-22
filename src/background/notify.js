// System notifications and the toolbar badge.
// Ids carry the account key ("award|marriott:1234|...") or the program ("relogin|hyatt"),
// so a click can open the right site.

import { CAPTURE_TIMEOUT_ERROR } from '../lib/capture-policy.js';
import { CHASE } from '../lib/chase.js';
import { todayISO } from '../lib/dates.js';
import { PROGRAMS } from '../lib/programs.js';
import { dueReminders } from '../lib/reminders.js';
import { notificationFields } from '../lib/debug-log.js';
import { buildDashboard } from '../lib/store.js';
import { logEvent } from './debug.js';
import { exclusive, loadSettings, loadState } from './state.js';

const ICON_URL = () => chrome.runtime.getURL('icons/icon-128.png');
// Each notification goes in the debug log by kind and site (never its text): handed to Chrome, or
// why not. Chrome takes a notification it may not show, so its permission level is logged too.
const logNotify = (id, shown, reason) => logEvent('notify', { ...notificationFields(id), shown, reason });
async function show(id, title, message, priority = 0) {
  const level = await chrome.notifications.getPermissionLevel().catch(() => null);
  try {
    await chrome.notifications.create(id, { type: 'basic', iconUrl: ICON_URL(), title, message, priority });
  } catch (err) {
    logNotify(id, false, 'create-failed');
    logEvent('error', { where: 'notify', message: err?.message || String(err) });
    throw err;
  }
  logNotify(id, level !== 'denied', level === 'denied' ? 'chrome-denied' : undefined);
}
// Every notification except the test respects settings.notifications.
const notify = (id, title, message, priority = 0) =>
  loadSettings().then((settings) => (settings.notifications ? show(id, title, message, priority) : logNotify(id, false, 'setting-off')))
    .catch(() => {});

// Reminders due today and the badge count. Call inside `exclusive`, or use runChecks.
// With notifications off, due reminders still count as sent: turning them back on does not
// bring a burst of old ones.
export async function runChecksUnlocked() {
  const state = await loadState();
  const today = todayISO();
  const { notifications, notified } = dueReminders({ ...state, today });
  for (const n of notifications) {
    if (state.settings.notifications) show(n.id, n.title, n.message, 1).catch(() => {});
    else logNotify(n.id, false, 'setting-off');
  }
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

// A click opens the site and, once the user has signed in, AwardOwl reads it (login-wait.js).
export const notifyRelogin = (program) => notify(`relogin|${program.id}`, `${program.name}：需要重新登录`,
  program.id === CHASE.id ? `点这里打开 ${program.site}。在 Chase 官网登录后，AwardOwl 会继续本次抓取。`
    : `后台刷新时发现 ${program.name} 登录已失效。点这里打开 ${program.site}，登录后会自动读取。`, 1);


// A sign-in started from a permission grant, after the popup had closed, could not start.
export const notifyLoginFailed = (program, error) => notify(`login-failed|${program.id}`, `AwardOwl：没能继续读取 ${program.name}`, error);

export const notifyOneClick = (title, message) => notify('one-click', title, message);

// The popup's check: whether Chrome lets AwardOwl notify at all and, if so, a test notification
// the user can look for (whether the system shows it, no API can tell). Chrome only updates a
// notification whose id is still showing, without popping it up again, so each test gets a new id.
const TEST_ID = 'notify-test|';
export async function sendTestNotification() {
  const [level, platform] = await Promise.all([
    chrome.notifications.getPermissionLevel(),
    chrome.runtime.getPlatformInfo().catch(() => ({})),
  ]);
  const os = platform.os ?? null;
  if (level !== 'granted') return { ok: true, level, os };
  const shown = await chrome.notifications.getAll().catch(() => ({}));
  await Promise.all(Object.keys(shown).filter((id) => id.startsWith(TEST_ID)).map((id) => chrome.notifications.clear(id)));
  await show(`${TEST_ID}${crypto.randomUUID()}`, 'AwardOwl 测试通知', '看到这条，说明到期提醒能正常弹出。', 1);
  return { ok: true, level, os };
}

export function openFromNotification(id) {
  const program = PROGRAMS.find((p) => id.includes(`|${p.id}:`) || id.endsWith(`|${p.id}`));
  if (program) {
    const page = id.startsWith('dialog-blocked|') ? program.pages.find((p) => id === `dialog-blocked|${program.id}:${p.page}`) : null;
    chrome.tabs.create({ url: page?.url || program.openUrl });
  }
  chrome.notifications.clear(id);
}
