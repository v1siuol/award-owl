// Requests from the popup: { type, ... } → { ok, ... }. And the visit script's word that a supported
// site's page has loaded (src/page/visit.js), the only message taken from a tab.

import { todayISO } from '../lib/dates.js';
import { CHASE } from '../lib/chase.js';
import { formatLog, outlineEntries, settingsChanges } from '../lib/debug-log.js';
import { popupPrefs, readBackup, restoredState, toBackup } from '../lib/backup.js';
import { isAccountKey } from '../lib/member-suffix.js';
import { withoutSpan } from '../lib/series.js';
import { normalizeSettings } from '../lib/store.js';
import { onPageVisit, syncVisitScript } from './auto.js';
import { cancelChaseLogin, startChaseLogin } from './chase-login.js';
import { armLogin, cancelLogins, disarmLogin, pruneLogins, readLoginNow, startLogin } from './login-wait.js';
import { clearLog, logChange, logEvent, readLog, readPageOutlines } from './debug.js';
import { runChecks, runChecksUnlocked, sendTestNotification } from './notify.js';
import { armOneClick, disarmOneClick, oneClick } from './one-click.js';
import { clearStorage, dashboardData, exclusive, loadSettings, loadState, updateSettings } from './state.js';
import { LANGUAGE_KEY, languageLoaded, languageSettled as settledLanguage, t } from '../lib/i18n.js';

const SETTING_KEYS = ['reminderDays', 'staleDays', 'autoCapture', 'notifications'];
// An account key from the popup ("hyatt:6789A"), or null.
const expectedAccount = (msg) => (isAccountKey(msg.expect) ? msg.expect : null);

// The backup (lib/backup.js), always whole. popup: the popup's own preferences, for it to carry.
async function exportBackup(popup = {}) {
  const state = await loadState();
  if (!Object.keys(state.records).length) return { ok: false, error: t('还没有数据可以导出。') };
  const { [LANGUAGE_KEY]: language } = await chrome.storage.local.get(LANGUAGE_KEY);
  const body = toBackup({ ...state, language, popup: popupPrefs(popup) });
  await chrome.downloads.download({
    url: `data:application/json;charset=utf-8,${encodeURIComponent(body)}`,
    filename: `award-owl-backup-${todayISO()}.json`,
    saveAs: true,
  });
  return { ok: true };
}

// A backup the user picked (src/popup/import.js). preview: what restoring it would do, saving
// nothing. The popup's preferences come back for the page to write, on a restore into an empty browser.
async function importData(text, preview) {
  if (typeof text !== 'string') return { ok: false, error: t('没能读取这个文件。') };
  const read = readBackup(text);
  if (!read.ok) return read;
  return exclusive(async () => {
    const state = await loadState();
    const restored = restoredState(state, read.backup);
    const { mode, added, updated, kept } = restored;
    const summary = { ok: true, mode, added, updated, kept, accounts: Object.keys(read.backup.records).length,
      localAccounts: Object.keys(state.records).length, exportedAt: read.backup.exportedAt };
    if (preview) return summary;
    await chrome.storage.local.set({
      records: restored.records, series: restored.series, notified: restored.notified,
      ...(restored.settings && { settings: normalizeSettings(restored.settings) }),
      ...(restored.language && { [LANGUAGE_KEY]: restored.language }),
    });
    logEvent('data.import', { mode, added, updated, kept });
    await runChecksUnlocked();
    return { ...summary, ...(mode === 'replace' && { popup: restored.popup, language: restored.language }) };
  });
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
    notifications: settings.notifications,
  };
}

// Saves a settings edit and notes in the debug log what changed.
async function changeSettings(edit) {
  const { previous, settings } = await updateSettings(edit);
  const changes = settingsChanges(previous, settings);
  if (changes) logEvent('settings', changes);
  return settings;
}

const handlers = {
  async dashboard() {
    return { ok: true, dashboard: await dashboardData() };
  },
  exportBackup: (msg) => exportBackup(msg.popup),
  importData: (msg) => importData(msg.text, msg.preview === true),
  // The passport page (src/popup/passport.js): the accounts and their history.
  async passportData() {
    const { records, series } = await loadState();
    return { ok: true, records, series, today: todayISO() };
  },
  // The user deleting a value read wrong from an account's history (lib/series.js withoutSpan).
  deleteSpan: (msg) =>
    exclusive(async () => {
      const { series } = await loadState();
      const key = String(msg.accountKey || '');
      if (!Object.hasOwn(series, key) || typeof msg.metric !== 'string' || typeof msg.from !== 'string') {
        return { ok: false, error: t('没有这条记录。') };
      }
      const account = withoutSpan(series[key], msg.metric, msg.from);
      if (account === series[key]) return { ok: false, error: t('没有这条记录。') };
      await chrome.storage.local.set({ series: { ...series, [key]: account } });
      logEvent('series.delete', { metric: msg.metric.startsWith('credit:') ? 'credit' : msg.metric });
      return { ok: true };
    }),
  // Before a permission prompt the popup arms what it is about to start (only one thing at a time),
  // and disarms when the prompt is refused or asks for something else.
  async armOneClick(msg) {
    await disarmLogin();
    return armOneClick(msg.programIds, { skipFresh: msg.skipFresh === true });
  },
  async armLogin(msg) {
    await disarmOneClick();
    await armLogin(String(msg.programId), msg.currentPage === true, expectedAccount(msg), msg.another === true);
    return { ok: true };
  },
  async disarm(msg) {
    if (Array.isArray(msg.deniedCapture)) logEvent('permission', { denied: msg.deniedCapture });
    await Promise.all([disarmOneClick(), disarmLogin()]);
    return { ok: true };
  },
  // programIds: only these sites (a card's own button); none for every synced site. skipFresh: the
  // toolbar's run of every site, which passes over sites read in full a moment ago.
  oneClick: (msg) => oneClick(Array.isArray(msg.programIds) ? msg.programIds.map(String) : null, { skipFresh: msg.skipFresh === true }),
  // Sign in again, then read: any program (Chase through its own flow).
  // expect: a card's own account (lib/signed-in.js), to wait until the site is signed in as that one;
  // another: to wait until it is signed in as another account than now, to add it (login-wait.js).
  startLogin: (msg) => startLogin(String(msg.programId), msg.currentPage === true, expectedAccount(msg), msg.another === true),
  startChaseLogin: (msg) => startChaseLogin(msg.currentPage === true, expectedAccount(msg), msg.another === true),
  loginReadNow: (msg) => readLoginNow(String(msg.programId)),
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
    const settings = await changeSettings((current) => ({ ...current, ...patch }));
    if (Object.hasOwn(patch, 'autoCapture')) await syncVisitScript();
    await runChecks();
    return { ok: true, settings };
  },
  async setSyncProgram(msg) {
    await disarmOneClick();
    await changeSettings((current) => ({
      ...current,
      syncPrograms: msg.enabled === true
        ? [...current.syncPrograms, msg.programId]
        : current.syncPrograms.filter((id) => id !== msg.programId),
    }));
    if (msg.programId === CHASE.id && msg.enabled !== true) await cancelChaseLogin();
    if (msg.enabled !== true) await pruneLogins();
    await syncVisitScript();
    await runChecks();
    return { ok: true, dashboard: await dashboardData() };
  },
  // Several sites at once (the list's 全选 / 全不选): programIds is the whole new selection.
  async setSyncPrograms(msg) {
    await disarmOneClick();
    const ids = Array.isArray(msg.programIds) ? msg.programIds.map(String) : [];
    const settings = await changeSettings((current) => ({ ...current, syncPrograms: ids }));
    if (!settings.syncPrograms.includes(CHASE.id)) await cancelChaseLogin();
    await pruneLogins();
    await syncVisitScript();
    await runChecks();
    return { ok: true, dashboard: await dashboardData() };
  },
  // Show a part of an account's card or turn it off (lib/sections.js): the summary, the toolbar
  // count and reminders follow at once.
  setSectionShown: (msg) =>
    exclusive(async () => {
      const { records } = await loadState();
      const record = Object.hasOwn(records, String(msg.accountKey)) ? records[msg.accountKey] : null;
      if (!record) return { ok: false, error: t('没有这条记录。') };
      const section = String(msg.section || '').slice(0, 64);
      if (!section) return { ok: false, error: t('没能保存。') };
      const hidden = new Set(record.hidden || []);
      if (msg.shown === true) hidden.delete(section);
      else hidden.add(section);
      if (hidden.size) record.hidden = [...hidden].sort();
      else delete record.hidden;
      await chrome.storage.local.set({ records });
      await runChecksUnlocked();
      return { ok: true };
    }),
  // Only the user deletes an account: a card's own record, or a Chase sign-in's cards (accountKeys).
  deleteAccounts: (msg) =>
    exclusive(async () => {
      const { records, series } = await loadState();
      const keys = Array.isArray(msg.accountKeys) ? msg.accountKeys.map(String).filter((key) => Object.hasOwn(records, key)) : [];
      const programs = [...new Set(keys.map((key) => records[key].program))];
      // Its history goes with it.
      for (const key of keys) {
        delete records[key];
        delete series[key];
      }
      await chrome.storage.local.set({ records, series });
      for (const program of programs) logEvent('account.delete', { program, count: keys.filter((key) => key.startsWith(`${program}:`)).length });
      await runChecksUnlocked();
      return { ok: true };
    }),
  testNotification: () => sendTestNotification(),
  // The log, ending with the structure of the pages reads reached (debug.js keepPageOutline).
  // outlines: how many such pages.
  async debugLog() {
    const events = await readLog();
    const pages = await readPageOutlines();
    return { ok: true, count: events.length, outlines: outlineEntries(pages).length, text: formatLog(events, await debugEnv(), pages) };
  },
  // The popup's own counts (fields.program says whose); cleanEvent keeps only what its schema allows.
  async popupDiagnostic({ event, fields }) {
    if (!['awards.view', 'awards.status', 'hint', 'capture.click', 'error'].includes(event)) return { ok: false };
    // What the popup shows is logged when it changed; a click or an error it showed, every time.
    if (event === 'capture.click') logEvent(event, { ...fields });
    else if (event === 'error') logEvent(event, { ...fields, where: 'popup' });
    else await logChange(event, { ...fields });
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
    await syncVisitScript();
    // The last run's result box lists balance changes and card endings.
    await chrome.storage.session.remove('lastOneClick');
    await chrome.action.setBadgeText({ text: '' });
    return { ok: true };
  },
};

export function onMessage(msg, sender, sendResponse) {
  if (sender.id !== chrome.runtime.id) return false;
  // From a site's page (the visit script): a visit, nothing else; the reading goes on after the answer.
  // AwardOwl's own pages in a tab (the backup restore page) ask like the popup.
  if (sender.tab && !sender.url?.startsWith(chrome.runtime.getURL(''))) {
    if (msg?.type === 'pageVisit' && sender.frameId === 0) languageLoaded().then(() => onPageVisit(sender.tab)).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }
  const handler = handlers[msg?.type];
  if (!handler) return false;
  (settledLanguage() ? handler(msg) : languageLoaded().then(() => handler(msg))).then(sendResponse, (err) => {
    logEvent('error', { where: 'message', request: msg.type, message: err?.message || String(err) });
    sendResponse({ ok: false, error: err?.message || String(err) });
  });
  return true; // keep the channel open for the async response
}
