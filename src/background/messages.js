// Requests from the popup: { type, ... } → { ok, ... }.

import { todayISO } from '../lib/dates.js';
import { CHASE } from '../lib/chase.js';
import { formatLog } from '../lib/debug-log.js';
import { toCSV, toJSON } from '../lib/export.js';
import { maskRecords } from '../lib/mask.js';
import { cancelChaseLogin, startChaseLogin } from './chase-login.js';
import { armLogin, cancelLogins, disarmLogin, pruneLogins, startLogin } from './login-wait.js';
import { clearLog, logEvent, readLog } from './debug.js';
import { runChecks, runChecksUnlocked, sendTestNotification } from './notify.js';
import { armOneClick, disarmOneClick, oneClick } from './one-click.js';
import { clearStorage, dashboardData, exclusive, loadSettings, loadState, updateSettings } from './state.js';

const SETTING_KEYS = ['reminderDays', 'staleDays', 'autoCapture', 'autoRefreshDays', 'notifications'];

async function exportData(format, masked = false) {
  const { records: stored } = await loadState();
  if (!Object.keys(stored).length) return { ok: false, error: '还没有数据可以导出。' };
  // "Hide numbers" mode in the popup: an export meant for sharing, without member numbers or amounts.
  const records = masked ? maskRecords(stored) : stored;
  const today = todayISO();
  const csv = format === 'csv';
  const body = csv ? toCSV(records, today) : toJSON(records);
  await chrome.downloads.download({
    url: `data:${csv ? 'text/csv' : 'application/json'};charset=utf-8,${encodeURIComponent(body)}`,
    filename: `award-owl-${today}${masked ? '-masked' : ''}.${csv ? 'csv' : 'json'}`,
    saveAs: true,
  });
  return { ok: true };
}

// The setup the debug log's header describes; formatLog keeps only what passes its checks.
async function debugEnv() {
  const settings = await loadSettings();
  const platform = await chrome.runtime.getPlatformInfo().catch(() => ({}));
  return {
    version: chrome.runtime.getManifest().version,
    chrome: globalThis.navigator?.userAgent?.match(/Chrome\/(\d+)/)?.[1] ?? null,
    os: platform.os ?? null,
    programs: settings.syncPrograms,
    autoCapture: settings.autoCapture,
    autoRefreshDays: settings.autoRefreshDays,
  };
}

const handlers = {
  async dashboard() {
    return { ok: true, dashboard: await dashboardData() };
  },
  exportData: (msg) => exportData(msg.format, msg.masked === true),
  // Before a permission prompt the popup arms what it is about to start (only one thing at a time),
  // and disarms when the prompt is refused or asks for something else.
  async armOneClick(msg) {
    await disarmLogin();
    return armOneClick(msg.programIds);
  },
  async armLogin(msg) {
    await disarmOneClick();
    await armLogin(String(msg.programId), msg.currentPage === true);
    return { ok: true };
  },
  async disarm() {
    await Promise.all([disarmOneClick(), disarmLogin()]);
    return { ok: true };
  },
  oneClick: () => oneClick(),
  // Sign in again, then read: any program (Chase through its own flow).
  startLogin: (msg) => startLogin(String(msg.programId), msg.currentPage === true),
  startChaseLogin: (msg) => startChaseLogin(msg.currentPage === true),
  async cancelChaseLogin() {
    await cancelChaseLogin();
    return { ok: true };
  },
  async cancelLogins() {
    await cancelLogins();
    return { ok: true };
  },
  // The host permission is kept after saving even with both automatic options off,
  // because the one-click button needs it too. Settings has a button to give it back.
  // msg.settings holds only what changed: two quick changes (a field losing focus to a switch's
  // click) each start from the popup's last copy, so sending every setting would undo the first.
  async saveSettings(msg) {
    const input = msg.settings && typeof msg.settings === 'object' ? msg.settings : {};
    const patch = Object.fromEntries(SETTING_KEYS.filter((key) => Object.hasOwn(input, key)).map((key) => [key, input[key]]));
    const settings = await updateSettings((current) => ({ ...current, ...patch }));
    await runChecks();
    return { ok: true, settings };
  },
  async setSyncProgram(msg) {
    await disarmOneClick();
    await updateSettings((current) => ({
      ...current,
      syncPrograms: msg.enabled === true
        ? [...current.syncPrograms, msg.programId]
        : current.syncPrograms.filter((id) => id !== msg.programId),
    }));
    if (msg.programId === CHASE.id && msg.enabled !== true) await cancelChaseLogin();
    if (msg.enabled !== true) await pruneLogins();
    await runChecks();
    return { ok: true, dashboard: await dashboardData() };
  },
  deleteAccount: (msg) =>
    exclusive(async () => {
      const { records } = await loadState();
      delete records[msg.accountKey];
      await chrome.storage.local.set({ records });
      await runChecksUnlocked();
      return { ok: true };
    }),
  testNotification: () => sendTestNotification(),
  async debugLog() {
    const events = await readLog();
    return { ok: true, count: events.length, text: formatLog(events, await debugEnv()) };
  },
  async popupDiagnostic({ event, fields }) {
    if (event !== 'awards.view' && event !== 'awards.status') return { ok: false };
    logEvent(event, { ...fields, program: 'hilton' });
    return { ok: true };
  },
  async clearDebugLog() {
    await clearLog();
    return { ok: true };
  },
  async clearAll() {
    await cancelChaseLogin();
    await cancelLogins();
    await clearLog();
    await clearStorage();
    // The last run's result box lists balance changes and card endings.
    await chrome.storage.session.remove('lastOneClick');
    await chrome.action.setBadgeText({ text: '' });
    return { ok: true };
  },
};

export function onMessage(msg, sender, sendResponse) {
  const handler = sender.id === chrome.runtime.id && handlers[msg?.type];
  if (!handler) return false;
  handler(msg).then(sendResponse, (err) => {
    logEvent('error', { where: 'message', request: msg.type, message: err?.message || String(err) });
    sendResponse({ ok: false, error: err?.message || String(err) });
  });
  return true; // keep the channel open for the async response
}
