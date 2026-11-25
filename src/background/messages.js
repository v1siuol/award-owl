// Requests from the popup: { type, ... } → { ok, ... }. And the visit script's word that a supported
// site's page has loaded (src/page/visit.js), the only message taken from a tab.

import { todayISO } from '../lib/dates.js';
import { CHASE } from '../lib/chase.js';
import { formatLog, outlineEntries, settingsChanges } from '../lib/debug-log.js';
import { programForOrigin, syncablePrograms } from '../lib/programs.js';
import { pageOutline } from '../page/read-page.js';
import { toCSV, toJSON } from '../lib/export.js';
import { maskRecords } from '../lib/mask.js';
import { onPageVisit, syncVisitScript } from './auto.js';
import { cancelChaseLogin, startChaseLogin } from './chase-login.js';
import { armLogin, cancelLogins, disarmLogin, pruneLogins, readLoginNow, startLogin } from './login-wait.js';
import { clearLog, logChange, logEvent, readLog, readPageOutlines } from './debug.js';
import { runChecks, runChecksUnlocked, sendTestNotification } from './notify.js';
import { armOneClick, disarmOneClick, oneClick } from './one-click.js';
import { clearStorage, dashboardData, exclusive, hasHostPermission, loadSettings, loadState, updateSettings } from './state.js';
import { languageLoaded, languageSettled as settledLanguage, t } from '../lib/i18n.js';

const SETTING_KEYS = ['reminderDays', 'staleDays', 'autoCapture', 'notifications'];
// An account key from the popup ("hyatt:6789A"), or null.
const expectedAccount = (msg) => (typeof msg.expect === 'string' && /^[a-z]+:[\w-]{1,40}$/i.test(msg.expect) ? msg.expect : null);

async function exportData(format, masked = false) {
  const { records: stored } = await loadState();
  if (!Object.keys(stored).length) return { ok: false, error: t('还没有数据可以导出。') };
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
        error: t('插件看不到这个标签页是哪个网站：还没有读取这些网站的权限。授予权限后，再点一次「查看当前页面结构」。') };
    }
    // A sign-in page is usually on another host of the site (Chase's secure.chase.com): it cannot
    // be read, and would not help either; the structure that matters is the signed-in page.
    return { ok: false, pages: readPages(synced),
      error: t('当前标签页不是插件读取的网站。网站要你登录的话，先登录，等页面显示出账户数据，再在那一页点开插件（登录页读不了，也用不上）。下面是插件读取的页面。') };
  }
  const [injection] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageOutline }).catch(() => []);
  const outline = injection?.result;
  if (typeof outline !== 'string') return { ok: false, error: t('读不到这个页面的结构，刷新页面后再试。') };
  const title = t('AwardOwl 页面结构（不含文字内容） · {program} · 版本 {version}', { program: program.id, version: chrome.runtime.getManifest().version });
  const onReadPage = program.pages.some(({ matches }) => matches(tab.url));
  return {
    ok: true, program: program.id, text: `${title}\n${outline}`,
    ...(!onReadPage && {
      note: t('这一页不是插件读取的页面。{name} 读的是下面几页；数据不对时，登录后到出问题的那一页再复制。', { name: program.name }),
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
      const record = records[msg.accountKey];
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
      const { records } = await loadState();
      const keys = Array.isArray(msg.accountKeys) ? msg.accountKeys.map(String).filter((key) => Object.hasOwn(records, key)) : [];
      const programs = [...new Set(keys.map((key) => records[key].program))];
      for (const key of keys) delete records[key];
      await chrome.storage.local.set({ records });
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
    await syncVisitScript();
    // The last run's result box lists balance changes and card endings.
    await chrome.storage.session.remove('lastOneClick');
    await chrome.action.setBadgeText({ text: '' });
    return { ok: true };
  },
};

export function onMessage(msg, sender, sendResponse) {
  if (sender.id !== chrome.runtime.id) return false;
  // From a page (the visit script): a visit, nothing else; the reading goes on after the answer.
  if (sender.tab) {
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
