// Service worker: captures pages, stores records, sends reminders, and runs the
// one-click and optional automatic captures for every supported program.

import { captureChanges, trackCapture } from './lib/capture-changes.js';
import { maskRecords } from './lib/mask.js';
import { todayISO } from './lib/dates.js';
import { toCSV, toJSON } from './lib/export.js';
import { MARRIOTT_BALANCE_MISSING } from './lib/marriott.js';
import { PROGRAMS, canSyncProgram, programFor, selectedPrograms, syncablePrograms } from './lib/programs.js';
import { UNITED_TRACKERS, trackedUnitedRecord, unitedTrackers } from './lib/united-tracking.js';
import { dueReminders } from './lib/reminders.js';
import { blockedFields, stepSummary, unblockStep, withoutBlockedAwards } from './lib/dialog-block.js';
import { shouldAutoRefresh, shouldRefreshOnVisit } from './lib/schedule.js';
import { applyCapture, buildDashboard, normalizeSettings } from './lib/store.js';
import { isSignedIn, readPage } from './page/read-page.js';

const ALARM = 'perk-check';
const STARTUP_ALARM = 'perk-startup';
const CHECK_EVERY_MINUTES = 6 * 60;
const VISIT_DEBOUNCE_MS = 2 * 60 * 1000;
const CAPTURE_TIMEOUT_MS = 60 * 1000;
const CAPTURE_TIMEOUT_ERROR = '抓取超时（1 分钟）。';
const ICON_URL = () => chrome.runtime.getURL('icons/icon-128.png');

const refreshTabs = new Set(); // tabs opened by a background refresh
const recentVisits = new Map(); // tabId -> last auto-capture time
let refreshTabWrites = Promise.resolve();

// --- Staying awake during a run -----------------------------------------------------------
// Chrome stops an idle service worker after about 30 seconds, and waiting on a long
// executeScript (reading Hyatt's activity pages can take that long) does not count as
// activity. A stopped worker never closes its background tab. So while a run is going,
// call a cheap extension API every 20 seconds, which resets the idle timer.
let awakeRuns = 0;
let awakeTimer = null;
function holdAwake() {
  awakeRuns += 1;
  if (!awakeTimer) awakeTimer = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20 * 1000);
}
function releaseAwake() {
  awakeRuns = Math.max(0, awakeRuns - 1);
  if (!awakeRuns && awakeTimer) {
    clearInterval(awakeTimer);
    awakeTimer = null;
  }
}

// Background tab ids are also kept in session storage. If the worker is stopped anyway, the
// next start finds them there and closes them: a fresh worker has no run that could own them.
function saveRefreshTabs() {
  refreshTabWrites = refreshTabWrites.then(() => chrome.storage.session.set({ refreshTabIds: [...refreshTabs] })).catch(() => {});
  return refreshTabWrites;
}

function trackRefreshTab(tabId, open) {
  if (open) refreshTabs.add(tabId);
  else refreshTabs.delete(tabId);
  return saveRefreshTabs();
}
async function closeOrphanTabs() {
  const { refreshTabIds = [] } = await chrome.storage.session.get('refreshTabIds');
  for (const id of refreshTabIds) {
    if (refreshTabs.has(id)) continue;
    await closeInactiveTab(id);
  }
  await saveRefreshTabs();
  await setProgress({ running: false });
}

async function closeInactiveTab(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab && !tab.active) await chrome.tabs.remove(tabId).catch(() => {});
}

// Progress of a one-click run, for the popup (it listens to session storage).
const setProgress = (progress) => chrome.storage.session.set({ progress }).catch(() => {});
const recoveredTabs = closeOrphanTabs().catch(() => {});

// Storage updates are read-modify-write, so run them one at a time.
let queue = Promise.resolve();
function exclusive(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

// Refresh status per program: { hyatt: { lastAttemptAt, lastResult, lastSuccessAt }, marriott: ... }.
// Before Marriott support it was one flat object for Hyatt.
function autoByProgram(raw) {
  if (!raw) return {};
  if (raw.lastAttemptAt || raw.lastResult) return { hyatt: raw };
  return raw;
}

async function loadState() {
  const s = await chrome.storage.local.get(['records', 'history', 'settings', 'notified', 'autoRefresh']);
  return {
    records: s.records || {},
    history: s.history || [],
    settings: normalizeSettings(s.settings),
    notified: s.notified || {},
    auto: autoByProgram(s.autoRefresh),
  };
}

async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return normalizeSettings(settings);
}

const updateSettings = (edit) => exclusive(async () => {
  const settings = normalizeSettings(edit(await loadSettings()));
  await chrome.storage.local.set({ settings });
  return settings;
});

const updateAuto = (programId, patch, deadline = Infinity) =>
  exclusive(async () => {
    const { auto } = await loadState();
    checkCaptureDeadline(deadline);
    const previous = auto[programId] || {};
    await chrome.storage.local.set({ autoRefresh: { ...auto, [programId]: { ...previous, ...patch } } });
    return previous;
  });

const hasHostPermission = (origins) => chrome.permissions.contains({ origins });
const hasRecordFor = (records, program) => Object.values(records).some((r) => r.program === program.id);

async function dashboardData() {
  const [s, granted] = await Promise.all([
    loadState(),
    Promise.all(PROGRAMS.map(async (program) => (await hasHostPermission(program.origins)) ? program.id : null)),
  ]);
  return {
    ...buildDashboard(s.records, s.settings, todayISO()),
    auto: s.auto,
    grantedPrograms: granted.filter(Boolean),
  };
}

async function ensureAlarm() {
  if (!(await chrome.alarms.get(ALARM))) {
    await chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: CHECK_EVERY_MINUTES });
  }
}

async function runChecksUnlocked() {
  const state = await loadState();
  const today = todayISO();
  const { notifications, notified } = dueReminders({ ...state, today });
  for (const n of notifications) {
    chrome.notifications.create(n.id, { type: 'basic', iconUrl: ICON_URL(), title: n.title, message: n.message, priority: 1 });
  }
  await chrome.storage.local.set({ notified });
  const { expiringSoon } = buildDashboard(state.records, state.settings, today);
  await chrome.action.setBadgeBackgroundColor({ color: '#b91c1c' });
  await chrome.action.setBadgeText({ text: expiringSoon ? String(expiringSoon) : '' });
}
const runChecks = () => exclusive(runChecksUnlocked);

class CaptureTimeout extends Error {
  constructor() {
    super(CAPTURE_TIMEOUT_ERROR);
  }
}

function checkCaptureDeadline(deadline) {
  if (Date.now() >= deadline) throw new CaptureTimeout();
}

function syncDisabled(program) {
  const error = program.id === 'united' ? `请启用 ${program.name} 和要同步的追踪项。` : `请先选择同步 ${program.name}。`;
  return { ok: false, reason: 'not-selected', error };
}

async function withCaptureTimeout(captureTask) {
  const deadline = Date.now() + CAPTURE_TIMEOUT_MS;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CaptureTimeout()), CAPTURE_TIMEOUT_MS);
  });
  holdAwake();
  try {
    const result = await Promise.race([captureTask(deadline), timeout]);
    checkCaptureDeadline(deadline);
    return result;
  } finally {
    clearTimeout(timer);
    releaseAwake();
  }
}

/**
 * Reads a program tab and saves what it finds.
 * source: 'auto-visit' (user opened an account page),
 * 'one-click' / 'auto-refresh' (background tab opened by readAccountPages).
 */
async function capture(tabId, source, deadline, { readOnly = false, expectedMember = null, overviewMember = null, overviewTier = null } = {}) {
  const tab = await chrome.tabs.get(tabId);
  checkCaptureDeadline(deadline);
  const program = programFor(tab.url);
  if (!program) {
    const sites = PROGRAMS.map((p) => p.site).join(' 或 ');
    return { ok: false, reason: 'not-supported', error: `当前标签页不是 ${sites}。` };
  }
  const settings = await loadSettings();
  checkCaptureDeadline(deadline);
  if (!canSyncProgram(settings, program.id)) return syncDisabled(program);
  const tracker = program.pages.find(({ matches }) => matches(tab.url))?.tracker;
  if (tracker && !unitedTrackers(settings).includes(tracker)) return syncDisabled(program);

  // A page the user is looking at is already loaded; a page we just opened may still be rendering.
  const options = { readyMs: 20000, expand: true, maxClicks: 8, ...program.readOptions(tab.url, settings) };
  if (readOnly) Object.assign(options, { readOnly: true, expand: false, open: [] });
  let page;
  try {
    const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func: readPage, args: [{ ...options, deadline }] });
    page = injection?.result;
  } catch (err) {
    checkCaptureDeadline(deadline);
    return { ok: false, reason: 'inject-failed', error: `读不到页面内容（${err.message}）。刷新页面后重新点开插件再试。` };
  }
  checkCaptureDeadline(deadline);
  if (!page?.html) return { ok: false, reason: 'empty', error: '页面还没加载出内容，稍等再试。' };

  const pageInfo = { ready: page.ready, opened: page.opened, expandClicks: page.expandClicks, lazyLoaded: page.lazyLoaded, waitedMs: page.waitedMs };
  const parsed = program.parse({ ...page, capturedAt: new Date().toISOString(), today: todayISO(), overviewMember, overviewTier, settings });
  const onAccountPage = program.pages.some(({ matches }) => matches(page.url));
  const blocked = blockedFields(page.blocked, parsed, onAccountPage);
  if (!parsed.ok) {
    const error = onAccountPage ? parsed.error : '这个页面上没有积分和券的信息。点「一键抓取」，插件会自己去账户页面读。';
    return { ...parsed, error, blocked, reason: onAccountPage ? parsed.reason || 'no-data' : 'not-account-page', diagnostics: { ...parsed.diagnostics, ...pageInfo } };
  }
  const record = withoutBlockedAwards({ ...parsed.record, captureSource: source }, blocked);
  if (readOnly) {
    const member = record.account.memberLast4;
    if (record.points.balance == null || !member || (expectedMember && member !== expectedMember)) {
      return { ok: false, reason: 'no-balance' };
    }
    record.sourcePage = 'other';
    record.awards = [];
  }

  // Never replace a saved award list with an empty one from a page that had not finished rendering.
  if (record.sourcePage === 'awards' && !record.awards.length && !page.ready) {
    return { ok: false, reason: 'no-data', error: '券列表还没加载出来，等页面加载完再试。', diagnostics: { ...parsed.diagnostics, ...pageInfo } };
  }
  if (!onAccountPage) {
    return { ok: false, reason: 'not-account-page', error: '不在账户页面。' };
  }

  return exclusive(async () => {
    const state = await loadState();
    checkCaptureDeadline(deadline);
    if (!canSyncProgram(state.settings, program.id) || (tracker && !unitedTrackers(state.settings).includes(tracker))) return syncDisabled(program);
    const selectedRecord = trackedUnitedRecord(record, state.settings);
    const { records, history, saved } = applyCapture(state.records, state.history, selectedRecord);
    checkCaptureDeadline(deadline);
    await chrome.storage.local.set({ records, history });
    await runChecksUnlocked();
    return { ok: true, record: selectedRecord, saved, blocked, diagnostics: { ...parsed.diagnostics, ...pageInfo }, dashboard: await dashboardData() };
  });
}

async function captureCurrentPage(tabId, source) {
  try {
    const { saved, ...result } = await withCaptureTimeout((deadline) => capture(tabId, source, deadline));
    return saved ? { ...result, changes: captureChanges(saved, todayISO(), result.dashboard.settings) } : result;
  } catch (err) {
    if (!(err instanceof CaptureTimeout)) throw err;
    return { ok: false, reason: 'timeout', error: err.message };
  }
}

// --- Reading a program's account pages in a background tab --------------------------------
// Used by the popup's one-click button, the scheduled refresh, and refresh-on-visit.

// Waits until the tab has finished loading a page other than `fromUrl` (the page it was on
// before we navigated it), so a stale "complete" from the previous page does not count.
async function waitForTabLoad(tabId, deadline, fromUrl, allowReturn = false) {
  const startedAt = Date.now();
  let wasLoading = false;
  while (true) {
    checkCaptureDeadline(deadline);
    const tab = await chrome.tabs.get(tabId);
    checkCaptureDeadline(deadline);
    if (tab.status === 'loading') wasLoading = true;
    const returned = allowReturn && !tab.pendingUrl && (wasLoading || Date.now() - startedAt >= 2000);
    if (tab.status === 'complete' && (!fromUrl || tab.url !== fromUrl || returned)) return tab;
    await new Promise((resolve) => setTimeout(resolve, Math.min(1000, deadline - Date.now())));
  }
}

function notifyDialogBlock(program, step) {
  chrome.notifications.create(`dialog-blocked|${program.id}:${step.page}`, {
    type: 'basic',
    iconUrl: ICON_URL(),
    title: `${program.name}：网页弹窗挡住了抓取`,
    message: `${step.error} 点这里打开账户页，处理弹窗后再抓一次。`,
    priority: 0,
  });
}

async function captureOpenBalance(program, refreshTabId, source, deadline, expectedMember) {
  if (!program.readOptions(program.openUrl).pointsBalance) return null;
  const tabs = await chrome.tabs.query({ url: program.origins, status: 'complete' });
  tabs.sort((a, b) => Number(b.active) - Number(a.active));
  for (const tab of tabs) {
    if (tab.id === refreshTabId || refreshTabs.has(tab.id) || !program.isAccountPage(tab.url)) continue;
    try {
      const result = await capture(tab.id, source, deadline, { readOnly: true, expectedMember });
      if (result.ok) return result;
      if (result.reason === 'not-selected') return null;
    } catch (err) {
      if (err instanceof CaptureTimeout) throw err;
    }
  }
  return null;
}

async function readAccountPagesOnce(program, source, onPage) {
  const startedAt = new Date().toISOString();
  const steps = [];
  const updates = new Map();
  let previous;
  let tabId = null;
  let accountRecord;
  let currentPage = 'error';
  let timedOut = false;
  // Some sites load account data only in a visible tab. For a one-click run the user just
  // asked for, such a program is read in a foreground tab, and the user's tab is brought back after.
  const foreground = Boolean(program.foregroundRead) && source === 'one-click';
  let returnTo = null;
  try {
    // A program's pages and data updates share one deadline.
    await withCaptureTimeout(async (deadline) => {
      for (const [index, { page, label, url, matches, requiresOverviewMember, tracker, shouldVisit, foregroundOnly }] of program.pages.entries()) {
        if (foregroundOnly && !foreground) continue;
        currentPage = page;
        const settings = await loadSettings();
        checkCaptureDeadline(deadline);
        if (!canSyncProgram(settings, program.id)) {
          steps.push(stepSummary(page, syncDisabled(program)));
          break;
        }
        if ((tracker && !unitedTrackers(settings).includes(tracker)) || (shouldVisit && !shouldVisit(accountRecord))) continue;
        const overviewMember = requiresOverviewMember ? accountRecord?.account?.memberLast4 : null;
        if (requiresOverviewMember && !overviewMember) {
          steps.push({ page, ok: false, reason: 'missing-member', error: `未核对到 ${program.name} 会员号。` });
          continue;
        }
        onPage?.(label);
        let fromUrl = null;
        if (tabId == null) {
          previous = await updateAuto(program.id, { lastAttemptAt: startedAt, lastResult: 'running' }, deadline);
          checkCaptureDeadline(deadline);
          let id;
          if (foreground) {
            const [current] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
            returnTo = current?.id ?? null;
            ({ id } = await chrome.tabs.create({ url, active: true, ...(current && { windowId: current.windowId }) }));
          } else {
            ({ id } = await chrome.tabs.create({ url, active: false }));
          }
          // Tab creation can finish after the timeout handler has run.
          if (Date.now() >= deadline) {
            await closeInactiveTab(id);
            throw new CaptureTimeout();
          }
          tabId = id;
          await trackRefreshTab(tabId, true);
        } else {
          fromUrl = (await chrome.tabs.get(tabId)).url;
          checkCaptureDeadline(deadline);
          await chrome.tabs.update(tabId, { url });
        }
        const loaded = await waitForTabLoad(tabId, deadline, fromUrl, page === 'plus-points');
        if (!matches(loaded.url || '')) {
          if (page === 'plus-points' && program.isAccountPage(loaded.url)) {
            steps.push({ page, ok: true, warnings: ['United 未显示此账户的 PlusPoints 明细。'] });
            continue;
          }
          const destination = (loaded.url || '').split(/[?#]/, 1)[0];
          const signIn = /\/(?:sign-?in|log-?in)(?:[./]|$)/i.test(destination);
          const error = signIn ? '新开的后台页面要求重新登录。' : '新开的后台页面跳转到了其他页面，请检查登录状态。';
          steps.push({ page, ok: false, reason: 'login-needed', error });
          break;
        }
        const overviewTier = requiresOverviewMember ? accountRecord?.account?.tier : null;
        const res = await capture(tabId, source, deadline, { overviewMember, overviewTier });
        checkCaptureDeadline(deadline);
        if (index === 0) accountRecord = res.record;
        if (res.saved) trackCapture(updates, res.saved);
        steps.push(stepSummary(page, res));
        if (steps.length === 1 && !res.ok) break; // the first page carries the account header; no point going on
      }
      if (steps[0]?.reason !== 'not-selected' && accountRecord?.points?.balance == null) {
        const backup = await captureOpenBalance(program, tabId, source, deadline, accountRecord?.account?.memberLast4);
        checkCaptureDeadline(deadline);
        if (backup) {
          trackCapture(updates, backup.saved);
          const note = '本次积分来自你已打开的 Marriott 账户页。';
          const [first] = steps;
          if (first?.ok) {
            first.warnings = [...first.warnings.filter((warning) => warning !== MARRIOTT_BALANCE_MISSING), note];
            steps[0] = unblockStep(first, 'points-balance');
          } else {
            first.error = `${first.error} ${note}`;
            steps.unshift({ ...stepSummary(currentPage, backup), warnings: [] });
          }
        }
      }
    });
  } catch (err) {
    timedOut = err instanceof CaptureTimeout;
    steps.push({ page: timedOut ? currentPage : 'error', ok: false, reason: timedOut ? 'timeout' : 'failed', error: err?.message || String(err) });
  } finally {
    if (tabId != null) {
      // Give the user their tab back, unless they have moved on from ours themselves.
      const handBack = foreground && returnTo != null
        ? chrome.tabs.get(tabId).then((tab) => tab.active && chrome.tabs.update(returnTo, { active: true })).catch(() => {})
        : Promise.resolve();
      const cleanup = handBack.then(() => closeInactiveTab(tabId)).then(() => trackRefreshTab(tabId, false));
      if (timedOut) cleanup.catch(() => {});
      else await cleanup;
    }
  }

  const [first] = steps;
  if (first?.reason === 'not-selected' && !previous) return { result: 'not-selected', steps, changes: [] };
  const blocker = steps.find(({ reason }) => reason === 'blocked-by-dialog');
  let result = 'failed';
  if (timedOut) result = 'timeout';
  else if (blocker) result = 'blocked-by-dialog';
  else if (first?.ok) result = steps.every((step) => step.ok) ? 'ok' : 'partial';
  else if (first?.reason === 'login-needed' || first?.reason === 'no-data') result = 'login-needed';
  const updateStatus = updateAuto(program.id, {
    lastAttemptAt: startedAt,
    lastResult: result,
    lastBlockedPage: blocker?.page ?? null,
    ...(first?.ok && { lastSuccessAt: new Date().toISOString() }),
  });
  // Report the timeout even if a storage operation from the capture is still settling.
  if (timedOut) updateStatus.catch(() => {});
  else await updateStatus;
  if (timedOut && source !== 'one-click') notifyCaptureTimeout(program);
  if (blocker && source !== 'one-click' && previous?.lastBlockedPage !== blocker.page) notifyDialogBlock(program, blocker);
  const today = todayISO();
  const settings = await loadSettings();
  const changes = [...updates.values()].flatMap((saved) => {
    const lines = captureChanges(saved, today, settings);
    const member = saved.after.account?.memberLast4;
    return updates.size > 1 && member ? lines.map((line) => `··${member} ${line}`) : lines;
  });
  return { result, steps, changes, previousResult: previous?.lastResult ?? null };
}

// One run per program at a time: the button, the schedule and visits share an in-flight run.
const runs = new Map();
function readAccountPages(program, source, onPage) {
  const existing = runs.get(program.id);
  if (existing) {
    if (onPage) {
      existing.onPage = onPage;
      if (existing.label) onPage(existing.label);
    }
    return existing.promise;
  }
  const run = { onPage, label: null, promise: null };
  runs.set(program.id, run);
  run.promise = readAccountPagesOnce(program, source, (label) => {
    run.label = label;
    run.onPage?.(label);
  }).finally(() => runs.delete(program.id));
  return run.promise;
}

// --- Auto-capture when the user opens a supported site (opt-in) ---------------------------

// Account pages that can be read in place need no background tab.
async function onAccountPageVisit(tabId, program) {
  if (refreshTabs.has(tabId)) return;
  if (Date.now() - (recentVisits.get(tabId) || 0) < VISIT_DEBOUNCE_MS) return;
  const { settings } = await loadState();
  if (!settings.autoCapture || !canSyncProgram(settings, program.id) || !(await hasHostPermission(program.origins))) return;
  recentVisits.set(tabId, Date.now());
  const res = await captureCurrentPage(tabId, 'auto-visit');
  if (res.reason === 'timeout') notifyCaptureTimeout(program);
}

function notifyCaptureTimeout(program) {
  chrome.notifications.create(`capture-timeout|${program.id}`, {
    type: 'basic',
    iconUrl: ICON_URL(),
    title: program.name,
    message: CAPTURE_TIMEOUT_ERROR,
    priority: 0,
  });
}

// Any other page of the site: if the user is signed in and this program was not refreshed
// today, read its account pages in a background tab (same as one-click).
async function onSiteVisit(tabId, program) {
  if (refreshTabs.has(tabId) || runs.has(program.id)) return;
  if (Date.now() - (recentVisits.get(tabId) || 0) < VISIT_DEBOUNCE_MS) return;
  const state = await loadState();
  const visit = shouldRefreshOnVisit({ records: state.records, settings: state.settings, auto: state.auto[program.id], program: program.id });
  if (!visit.due || !(await hasHostPermission(program.origins))) return;
  recentVisits.set(tabId, Date.now());
  const { selector, text, attribute } = program.signedIn;
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId }, func: isSignedIn, args: [selector, 8000, text ?? null, attribute ?? null],
  });
  if (!probe?.result) return;
  await readAccountPages(program, 'auto-visit');
}

// tab.url is only visible here for hosts we have permission for, so without the optional
// host permission this listener never sees a program URL and does nothing.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete' && !info.url) return;
  const program = programFor(tab.url);
  if (!program) return;
  const readInPlace = program.isAccountPage(tab.url) && !program.readOptions(tab.url).open &&
    !program.pages.some((page) => page.requiresOverviewMember);
  const visit = readInPlace ? onAccountPageVisit : onSiteVisit;
  visit(tabId, program).catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => recentVisits.delete(tabId));

// --- One-click capture from the popup -----------------------------------------------------
// The first click asks for the host permission. On some platforms that prompt closes the
// popup, so the popup "arms" the run before asking, and granting the permission starts it here.

const ARM_KEY = 'oneClickArmedAt';
const ARM_FOR_MS = 2 * 60 * 1000;

async function popupIsOpen() {
  try {
    return (await chrome.runtime.getContexts({ contextTypes: ['POPUP'] })).length > 0;
  } catch {
    return false;
  }
}

// One line per program for the popup and the notification. A signed-out site is skipped,
// not an error, and comes with a sign-in link.
function programSummary(program, res) {
  const { changes, result, steps } = res;
  const base = { programId: program.id, programName: program.name, result, steps, changes };
  const blocker = steps.find(({ reason }) => reason === 'blocked-by-dialog');
  const login = { label: `登录 ${program.site}`, url: program.openUrl };
  if (res.result === 'login-needed') {
    return {
      ...base,
      ok: false,
      skipped: true,
      text: `${program.name}：没登录，已跳过。登录 ${program.site} 后再点「一键抓取」。`,
      action: login,
    };
  }
  const first = res.steps[0];
  if (blocker) {
    const summary = [result === 'timeout' && CAPTURE_TIMEOUT_ERROR, blocker.error, ...changes].filter(Boolean).join(' · ');
    return { ...base, ok: Boolean(first?.ok), text: `${program.name}：${summary}`,
      action: { label: `打开 ${program.name} 账户页`, url: program.pages.find(({ page }) => page === blocker.page)?.url || program.openUrl } };
  }
  if (res.result === 'timeout') {
    const saved = changes.length ? changes.join(' · ') : '';
    return { ...base, ok: Boolean(first?.ok), text: `${program.name}：${CAPTURE_TIMEOUT_ERROR}${saved}` };
  }
  if (!first?.ok) {
    return { ...base, ok: false, text: `${program.name}：抓取失败${first?.error ? `：${first.error}` : '。'}` };
  }
  const needsLogin = steps.some((step) => step.reason === 'login-needed');
  return { ...base, ok: true, ...(needsLogin && { action: login }), text: `${program.name}：${changes.join(' · ') || '本次无变化'}` };
}

// The permission event and popup can both request the same one-click run.
let oneClickRun = null;
function oneClick() {
  oneClickRun ??= runOneClick().finally(() => { oneClickRun = null; });
  return oneClickRun;
}

async function runOneClick() {
  await chrome.storage.session.remove(ARM_KEY);
  const programs = syncablePrograms(await loadSettings());
  if (!programs.length) {
    return { ok: false, result: 'no-selection', results: [], message: '请先选择要同步的项目。' };
  }
  if (!(await hasHostPermission(programs.flatMap((program) => program.origins)))) {
    return { ok: false, result: 'no-permission', results: [], message: '请授予所选项目的网站读取权限。' };
  }
  await recoveredTabs;
  const total = programs.length;
  const statuses = new Map(programs.map((program) => [program.id, { text: `${program.name}：准备抓取` }]));
  let progressWrites = Promise.resolve();
  let foregroundReads = Promise.resolve();
  function reportProgress() {
    const sites = [...statuses.values()];
    const progress = {
      running: true,
      total,
      done: sites.filter((site) => site.done).length,
      details: sites.map((site) => site.text),
      warn: sites.some((site) => site.warn),
    };
    progressWrites = progressWrites.then(() => setProgress(progress));
  }

  let results;
  try {
    results = await Promise.all(programs.map(async (program) => {
      const onPage = (label) => {
        statuses.set(program.id, { text: `${program.name}：正在读 ${label}` });
        reportProgress();
      };
      const read = () => readAccountPages(program, 'one-click', onPage);
      // Each foreground read must restore its tab before another one switches tabs.
      const pending = program.foregroundRead ? (foregroundReads = foregroundReads.then(read, read)) : read();
      const res = await pending.catch((err) => ({
        result: 'failed',
        steps: [{ page: 'error', ok: false, error: err?.message || String(err) }],
        changes: [],
      }));
      const result = programSummary(program, res);
      statuses.set(program.id, { text: result.text, done: true, warn: !result.ok || ['timeout', 'blocked-by-dialog'].includes(result.result) });
      reportProgress();
      return result;
    }));
  } finally {
    await progressWrites;
    await setProgress({ running: false, done: total, total });
  }
  const ok = results.some((r) => r.ok);
  const timedOut = results.some((r) => r.result === 'timeout');
  const changed = results.some((r) => r.changes.length);
  const message = results.map((r) => r.text).join('\n');
  const finished = { ok, results, message, finishedAt: new Date().toISOString() };
  // Kept for a popup opened after the run (e.g. the permission prompt closed the one that started it).
  await chrome.storage.session.set({ lastOneClick: finished }).catch(() => {});
  if (!(await popupIsOpen())) {
    chrome.notifications.create('one-click', {
      type: 'basic',
      iconUrl: ICON_URL(),
      title: changed ? 'AwardOwl：已更新' : timedOut ? 'AwardOwl：抓取超时' : ok ? 'AwardOwl：抓取完成' : 'AwardOwl：没抓到',
      message,
      priority: 0,
    });
  }
  return { ...finished, dashboard: await dashboardData() };
}

chrome.permissions.onAdded.addListener(async (added) => {
  if (!added.origins?.length) return;
  const { [ARM_KEY]: armed } = await chrome.storage.session.get(ARM_KEY);
  if (!armed?.at || !Array.isArray(armed.programIds) || Date.now() - armed.at >= ARM_FOR_MS) return;
  const settings = await loadSettings();
  const programs = syncablePrograms(settings);
  if (programs.map((program) => program.id).join(',') !== armed.programIds.join(',')) return;
  const origins = programs.flatMap((program) => program.origins);
  if (added.origins.some((origin) => origins.includes(origin)) && await hasHostPermission(origins)) {
    oneClick().catch(() => {});
  }
});

// --- Scheduled background refresh (opt-in) ------------------------------------------------
// Only programs the user has captured before: a program they don't use is never opened.

async function backgroundRefresh() {
  const state = await loadState();
  await Promise.allSettled(syncablePrograms(state.settings).map(async (program) => {
    if (!hasRecordFor(state.records, program)) return;
    const plan = shouldAutoRefresh({ records: state.records, settings: state.settings, auto: state.auto[program.id], program: program.id });
    if (!plan.due || !(await hasHostPermission(program.origins))) return;
    const { result, previousResult } = await readAccountPages(program, 'auto-refresh');
    if (result === 'login-needed' && previousResult !== 'login-needed') {
      chrome.notifications.create(`relogin|${program.id}`, {
        type: 'basic',
        iconUrl: ICON_URL(),
        title: `${program.name}：需要重新登录`,
        message: `后台刷新时发现 ${program.name} 登录已失效。点这里打开 ${program.site}，登录后再抓一次。`,
        priority: 1,
      });
    }
  }));
}

// --- Export -------------------------------------------------------------------------------

async function exportData(format, masked = false) {
  const { records: stored, settings } = await loadState();
  const tracked = Object.fromEntries(Object.entries(stored)
    .filter(([, record]) => record.program !== 'united' || unitedTrackers(settings).length)
    .map(([key, record]) => [key, trackedUnitedRecord(record, settings)]));
  if (!Object.keys(tracked).length) return { ok: false, error: '还没有数据可以导出。' };
  // "Hide numbers" mode in the popup: an export meant for sharing, without member numbers or amounts.
  const records = masked ? maskRecords(tracked) : tracked;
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

// --- Messages from the popup --------------------------------------------------------------

const handlers = {
  async dashboard() {
    return { ok: true, dashboard: await dashboardData() };
  },
  exportData: (msg) => exportData(msg.format, msg.masked === true),
  async armOneClick(msg) {
    const programs = selectedPrograms({ syncPrograms: msg.programIds });
    if (!programs.length) return { ok: false };
    await chrome.storage.session.set({ [ARM_KEY]: { at: Date.now(), programIds: programs.map((program) => program.id) } });
    return { ok: true };
  },
  async disarmOneClick() {
    await chrome.storage.session.remove(ARM_KEY);
    return { ok: true };
  },
  oneClick: () => oneClick(),
  // The host permission is kept after saving even with both automatic options off,
  // because the one-click button needs it too. Settings has a button to give it back.
  async saveSettings(msg) {
    const { reminderDays, staleDays, autoCapture, autoRefreshDays } = msg.settings || {};
    const settings = await updateSettings((current) => ({ ...current, reminderDays, staleDays, autoCapture, autoRefreshDays }));
    await runChecks();
    return { ok: true, settings };
  },
  async setSyncProgram(msg) {
    await chrome.storage.session.remove(ARM_KEY);
    await updateSettings((current) => ({
      ...current,
      syncPrograms: msg.enabled === true
        ? [...current.syncPrograms, msg.programId]
        : current.syncPrograms.filter((id) => id !== msg.programId),
    }));
    return { ok: true, dashboard: await dashboardData() };
  },
  async setUnitedTracker(msg) {
    if (!UNITED_TRACKERS.some(({ id }) => id === msg.trackerId) || typeof msg.enabled !== 'boolean') {
      return { ok: false, error: '无法识别此追踪项。' };
    }
    await updateSettings((current) => ({
      ...current,
      unitedTrackers: msg.enabled
        ? [...current.unitedTrackers, msg.trackerId]
        : current.unitedTrackers.filter((id) => id !== msg.trackerId),
    }));
    await chrome.storage.session.remove('lastOneClick');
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
  async clearAll() {
    await exclusive(() => chrome.storage.local.clear());
    await chrome.action.setBadgeText({ text: '' });
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = sender.id === chrome.runtime.id && handlers[msg?.type];
  if (!handler) return false;
  handler(msg).then(sendResponse, (err) => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true; // keep the channel open for the async response
});

// --- Lifecycle ----------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  runChecks();
});
chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  runChecks();
  // Give the browser a couple of minutes to settle before any background tab opens.
  chrome.alarms.create(STARTUP_ALARM, { delayInMinutes: 2 });
});
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM && alarm.name !== STARTUP_ALARM) return;
  await runChecks();
  await backgroundRefresh().catch(() => {});
});
// Reminder ids carry the account key ("award|marriott:1234|...") or the program ("relogin|hyatt").
chrome.notifications.onClicked.addListener((id) => {
  const program = PROGRAMS.find((p) => id.includes(`|${p.id}:`) || id.endsWith(`|${p.id}`));
  if (program) {
    const page = id.startsWith('dialog-blocked|') ? program.pages.find((p) => id === `dialog-blocked|${program.id}:${p.page}`) : null;
    chrome.tabs.create({ url: page?.url || program.openUrl });
  }
  chrome.notifications.clear(id);
});
