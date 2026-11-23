// Requests from the popup: { type, ... } → { ok, ... }.

import { todayISO } from '../lib/dates.js';
import { CHASE } from '../lib/chase.js';
import { formatLog, outlineEntries, settingsChanges } from '../lib/debug-log.js';
import { programForOrigin, syncablePrograms } from '../lib/programs.js';
import { pageOutline } from '../page/read-page.js';
import { toCSV, toJSON } from '../lib/export.js';
import { maskRecords } from '../lib/mask.js';
import { cancelChaseLogin, startChaseLogin } from './chase-login.js';
import { armLogin, cancelLogins, disarmLogin, pruneLogins, readLoginNow, startLogin } from './login-wait.js';
import { clearLog, logEvent, readLog, readPageOutlines } from './debug.js';
import { runChecks, runChecksUnlocked, sendTestNotification } from './notify.js';
import { armOneClick, disarmOneClick, oneClick } from './one-click.js';
import { MAX_PROFILES, freeProfileName, isProfileId, profileSlot } from '../lib/profiles.js';
import { clearStorage, dashboardData, editProfiles, exclusive, hasHostPermission, loadSettings, loadState, updateSettings } from './state.js';

const SETTING_KEYS = ['reminderDays', 'staleDays', 'autoCapture', 'autoRefreshDays', 'notifications'];
// An account key from the popup ("hyatt:6789A"), or null.
const expectedAccount = (msg) => (typeof msg.expect === 'string' && /^[a-z]+:[\w-]{1,40}$/i.test(msg.expect) ? msg.expect : null);
// A profile id from the popup (lib/profiles.js), or null. Whether it exists is checked where it is used.
const profileParam = (msg) => (isProfileId(msg.profile) ? msg.profile : null);

async function exportData(format, masked = false) {
  const { records: stored, profiles } = await loadState();
  if (!Object.keys(stored).length) return { ok: false, error: '还没有数据可以导出。' };
  // "Hide numbers" mode in the popup: an export meant for sharing, without member numbers or amounts.
  const records = masked ? maskRecords(stored) : stored;
  const today = todayISO();
  const csv = format === 'csv';
  const body = csv ? toCSV(records, today, profiles) : toJSON(records, undefined, profiles);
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
    notifications: settings.notifications,
  };
}

// The pages AwardOwl reads for these programs, for "open the page to check" links.
const readPages = (programs) => programs.flatMap((program) =>
  program.pages.map((page) => ({ program: program.id, label: `${program.name} · ${page.label}`, url: page.url })));

// The structure of the supported site's page the user is looking at (the tab behind the popup),
// without its text: for fixing a parser after the site changed (read-page.js pageOutline).
// Besides the outline (or why there is none) it says where to look: the pages AwardOwl reads
// (`pages`), and which site permissions are missing (`grant`), since Chrome hides the address of
// a tab on a site AwardOwl may not read.
async function outlineOfCurrentPage() {
  const synced = syncablePrograms(await loadSettings());
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const program = programForOrigin(tab?.url);
  if (!program) {
    const missing = [];
    for (const p of synced) if (!(await hasHostPermission(p.origins))) missing.push(p.id);
    if (tab && tab.url == null && missing.length) {
      return { ok: false, grant: missing,
        error: '插件看不到这个标签页是哪个网站：还没有读取这些网站的权限。授予权限后，再点一次「查看当前页面结构」。' };
    }
    // A sign-in page is usually on another host of the site (Chase's secure.chase.com): it cannot
    // be read, and would not help either; the structure that matters is the signed-in page.
    return { ok: false, pages: readPages(synced),
      error: '当前标签页不是插件读取的网站。网站要你登录的话，先登录，等页面显示出账户数据，再在那一页点开插件（登录页读不了，也用不上）。下面是插件读取的页面。' };
  }
  const [injection] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageOutline }).catch(() => []);
  const outline = injection?.result;
  if (typeof outline !== 'string') return { ok: false, error: '读不到这个页面的结构，刷新页面后再试。' };
  const title = `AwardOwl 页面结构（不含文字内容） · ${program.id} · 版本 ${chrome.runtime.getManifest().version}`;
  const onReadPage = program.pages.some(({ matches }) => matches(tab.url));
  return {
    ok: true, program: program.id, text: `${title}\n${outline}`,
    ...(!onReadPage && {
      note: `这一页不是插件读取的页面。${program.name} 读的是下面几页；数据不对时，登录后到出问题的那一页再复制。`,
      pages: readPages([program]),
    }),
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
  exportData: (msg) => exportData(msg.format, msg.masked === true),
  // Before a permission prompt the popup arms what it is about to start (only one thing at a time),
  // and disarms when the prompt is refused or asks for something else.
  async armOneClick(msg) {
    await disarmLogin();
    return armOneClick(msg.programIds);
  },
  async armLogin(msg) {
    await disarmOneClick();
    await armLogin(String(msg.programId), msg.currentPage === true, expectedAccount(msg), profileParam(msg));
    return { ok: true };
  },
  async disarm(msg) {
    if (Array.isArray(msg.deniedCapture)) logEvent('permission', { denied: msg.deniedCapture });
    await Promise.all([disarmOneClick(), disarmLogin()]);
    return { ok: true };
  },
  // programIds: only these sites (a card's own button); none for every synced site.
  oneClick: (msg) => oneClick(Array.isArray(msg.programIds) ? msg.programIds.map(String) : null),
  // Sign in again, then read: any program (Chase through its own flow).
  // expect: a card's own account (lib/signed-in.js), to wait until the site is signed in as that one;
  // profile: to wait until it is signed in as an account of that profile, or a new one for it.
  startLogin: (msg) => startLogin(String(msg.programId), msg.currentPage === true, expectedAccount(msg), profileParam(msg)),
  startChaseLogin: (msg) => startChaseLogin(msg.currentPage === true, expectedAccount(msg), profileParam(msg)),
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
    await runChecks();
    return { ok: true, dashboard: await dashboardData() };
  },
  // --- Profiles (lib/profiles.js) ---------------------------------------------------------------
  // The profile the popup shows, which new accounts join.
  async setCurrentProfile(msg) {
    const profile = profileParam(msg);
    await editProfiles('switch', profile, (state) => (state.profiles.some(({ id }) => id === profile) ? { currentProfile: profile } : {}));
    return { ok: true, dashboard: await dashboardData() };
  },
  // A new profile becomes the current one, so the accounts read next are its.
  async addProfile(msg) {
    const result = await editProfiles('add', null, ({ profiles }) => {
      const name = freeProfileName(profiles, msg.name);
      if (!name) return { error: '请填写名字。' };
      if (profiles.length >= MAX_PROFILES) return { error: `最多 ${MAX_PROFILES} 个 profile。` };
      const id = `p${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`;
      return { profiles: [...profiles, { id, name }], currentProfile: id, id };
    });
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, profile: result.id, dashboard: await dashboardData() };
  },
  async renameProfile(msg) {
    const profile = profileParam(msg);
    const result = await editProfiles('rename', profile, ({ profiles }) => {
      if (!profiles.some(({ id }) => id === profile)) return { error: '没有这个 profile。' };
      const others = profiles.filter(({ id }) => id !== profile);
      const name = freeProfileName(others, msg.name);
      if (!name) return { error: '请填写名字。' };
      return { profiles: profiles.map((item) => (item.id === profile ? { ...item, name } : item)) };
    });
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, dashboard: await dashboardData() };
  },
  // Deletes the profile and its accounts' data. The last profile stays.
  async deleteProfile(msg) {
    const profile = profileParam(msg);
    const result = await editProfiles('delete', profile, ({ profiles, records }) => {
      if (!profiles.some(({ id }) => id === profile)) return { error: '没有这个 profile。' };
      if (profiles.length === 1) return { error: '至少要留一个 profile。' };
      const kept = Object.fromEntries(Object.entries(records).filter(([, record]) => record.profile !== profile));
      return { profiles: profiles.filter(({ id }) => id !== profile), records: kept };
    });
    if (result.error) return { ok: false, error: result.error };
    await cancelLogins({ profile });
    await cancelChaseLogin(null, profile);
    await runChecks();
    return { ok: true, dashboard: await dashboardData() };
  },
  // Accounts read for the wrong profile (a Chase card's whole group comes along: accountKeys).
  async moveAccounts(msg) {
    const profile = profileParam(msg);
    const keys = Array.isArray(msg.accountKeys) ? msg.accountKeys.map(String) : [];
    const result = await editProfiles('move', profile, ({ profiles, records }) => {
      if (!profiles.some(({ id }) => id === profile)) return { error: '没有这个 profile。' };
      const moved = Object.fromEntries(Object.entries(records).map(([key, record]) => [key, keys.includes(key) ? { ...record, profile } : record]));
      return { records: moved };
    });
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, dashboard: await dashboardData() };
  },
  // Track an account's tier progress or not (lib/store.js progressOff).
  setProgressTracking: (msg) =>
    exclusive(async () => {
      const { records } = await loadState();
      const record = records[msg.accountKey];
      if (!record) return { ok: false, error: '没有这条记录。' };
      if (msg.on === true) delete record.progressOff;
      else record.progressOff = true;
      await chrome.storage.local.set({ records });
      return { ok: true };
    }),
  deleteAccount: (msg) =>
    exclusive(async () => {
      const { records, profiles } = await loadState();
      const removed = records[msg.accountKey];
      delete records[msg.accountKey];
      await chrome.storage.local.set({ records });
      if (removed) logEvent('account.delete', { program: removed.program, owner: profileSlot(profiles, removed.profile) });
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
    if (!['awards.view', 'awards.status', 'hint', 'capture.click'].includes(event)) return { ok: false };
    logEvent(event, { ...fields });
    return { ok: true };
  },
  pageOutline: () => outlineOfCurrentPage(),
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
