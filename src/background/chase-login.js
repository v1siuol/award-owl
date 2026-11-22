// A Chase login continues only the capture the user requested, in the tab they opened for it.
import { CHASE, CHASE_LOGIN_ALARM, CHASE_LOGIN_KEY, isChaseAccountPage } from '../lib/chase.js';
import { canSyncProgram } from '../lib/programs.js';
import { recordFound } from '../lib/capture-policy.js';
import { captureCurrentPage } from './capture.js';
import { showTab } from './tabs.js';
import { logEvent } from './debug.js';
import { exclusive, hasHostPermission, loadSettings, saveResumedResult, updateAuto } from './state.js';

export { CHASE_LOGIN_ALARM };
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const READ_NOW_MS = 75 * 1000;
const MAX_MISSES = 3;
const loginState = async () => (await chrome.storage.session.get(CHASE_LOGIN_KEY))[CHASE_LOGIN_KEY];
const valid = (pending) => pending?.status === 'waiting' && pending.expiresAt > Date.now();
const sameAttempt = (pending, current) => current?.tabId === pending.tabId && current.expiresAt === pending.expiresAt;
// Why Chase can't be read now, in the user's words, or null when it can.
async function blocker() {
  if (!canSyncProgram(await loadSettings(), CHASE.id)) return `请先在「设置 › 网站」开启 ${CHASE.name}。`;
  if (!(await hasHostPermission(CHASE.origins))) return '请授予读取 ultimaterewardspoints.chase.com 的权限。';
  return null;
}
const eligible = async () => (await blocker()) == null;

// Started through login-wait.js's startLogin, which also handles a permission prompt closing the popup.
// currentPage: read the Chase page in front now (the user signed in in a tab of their own) and
// answer with how that went, instead of waiting for the page to show the balance.
export async function startChaseLogin(currentPage = false) {
  const result = await exclusive(async () => {
    const reason = await blocker();
    if (reason) return { ok: false, error: reason };
    if (!currentPage) {
      const pending = await loginState();
      if (valid(pending) && await showTab(pending.tabId)) return { ok: true };
    }
    let [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!isChaseAccountPage(tab?.url)) {
      if (currentPage) return { ok: false, error: '请先切到 Chase Ultimate Rewards 的账户列表或积分首页。' };
      // Start at the official rewards address so Chase can return the user here after signing in.
      tab = await chrome.tabs.create({ url: CHASE.selectorUrl, active: true });
    }
    const pending = { status: 'waiting', tabId: tab.id, expiresAt: Date.now() + LOGIN_WINDOW_MS };
    await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: pending });
    // The list can fill in without a tab navigation. Recheck only this tab while the request is pending.
    await chrome.alarms.create(CHASE_LOGIN_ALARM, { periodInMinutes: 0.5 });
    return { ok: true, pending };
  });
  if (!result.ok) return result;
  if (!currentPage) {
    resumeChaseLogin().catch(() => {});
    return { ok: true };
  }
  // A check that was already going may be reading this very tab by now: then its result is ours.
  // A read of the tab that waited before comes first. The user is watching the popup, so the
  // answer comes within READ_NOW_MS whatever happens (the read itself stops at its own deadline).
  const startedAt = Date.now();
  logEvent('run.start', { program: CHASE.id, source: 'read-now' });
  const readNow = async () => {
    for (;;) {
      if (reading && sameAttempt(reading.pending, result.pending)) return reading.promise;
      if (!reading) return readPending(result.pending);
      await reading.promise;
    }
  };
  const read = await Promise.race([readNow(), new Promise((resolve) => setTimeout(() => resolve('late'), READ_NOW_MS))]);
  const cancelled = !read?.ok && !sameAttempt(result.pending, await loginState());
  logEvent('run.end', { program: CHASE.id, ms: Date.now() - startedAt,
    result: cancelled ? 'cancelled' : read === 'late' ? 'timeout' : read?.ok ? 'ok' : read?.reason || 'not-ready' });
  if (cancelled) return { ok: false, cancelled: true, error: '已取消等待。' };
  if (read === 'late') {
    return { ok: false, error: '读取超过 1 分钟还没完成。请刷新 Chase 页面再试；还是不行的话，请在「设置 › 诊断信息」复制调试日志发给开发者。' };
  }
  if (read?.ok) return { ok: true };
  const why = read ? read.error || '这一页没读到可用积分。' : '页面还在加载，稍等再点一次。';
  return { ok: false, error: read ? `${why} 如果这一页明明显示了可用积分，请在「设置 › 诊断信息」复制调试日志和当前页面结构发给开发者。` : why };
}

export async function cancelChaseLogin(tabId) {
  if (tabId != null && (await loginState())?.tabId !== tabId) return;
  await exclusive(async () => {
    if (tabId != null && (await loginState())?.tabId !== tabId) return;
    await chrome.storage.session.remove(CHASE_LOGIN_KEY);
    await chrome.alarms.clear(CHASE_LOGIN_ALARM);
  });
}

// The read of a waiting tab going on, one at a time: { pending, promise }.
let reading = null;

// Checks the waiting tab (only when it is `tabId`, when given) and reads it once it shows a Chase
// balance page. True when the event was about the waiting tab.
export async function resumeChaseLogin(tabId) {
  const pending = await loginState();
  if (tabId != null && pending?.tabId !== tabId) return false;
  if (reading) return true;
  if (!valid(pending) || !(await eligible())) {
    await exclusive(async () => {
      const current = await loginState();
      if (pending?.status === 'waiting' && sameAttempt(pending, current)) {
        const status = valid(pending) ? null : { status: 'expired' };
        await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: status });
      }
      if (!valid(await loginState())) await chrome.alarms.clear(CHASE_LOGIN_ALARM);
    });
    return false;
  }
  // The half-minute check (no tab event) gives up on a page it kept finding without a balance:
  // reading it again every 30 seconds would only repeat that. A page load or "读取当前页" still reads.
  if (tabId == null && (pending.misses || 0) >= MAX_MISSES) return true;
  await readPending(pending);
  return true;
}

// Reads the waiting tab if it is on a Chase balance page: the capture's result, or null when there
// was nothing to read yet (the tab still loading or on another page, or gone). A wait that was
// cancelled or replaced meanwhile is not read at all. A read that found no balance is counted in
// the wait (`misses`): the half-minute check stops re-reading the same page after MAX_MISSES.
function readPending(pending) {
  if (!valid(pending)) return Promise.resolve(null);
  const run = (async () => {
    if (!sameAttempt(pending, await loginState())) return { ok: false, reason: 'cancelled' };
    const tab = await chrome.tabs.get(pending.tabId).catch(() => null);
    if (!tab) {
      await cancelChaseLogin(pending.tabId);
      return null;
    }
    if (tab.status !== 'complete' || !isChaseAccountPage(tab.url)) return null;
    const canSave = async () => valid(pending) && sameAttempt(pending, await loginState()) &&
      await hasHostPermission(CHASE.origins) && isChaseAccountPage((await chrome.tabs.get(tab.id).catch(() => null))?.url);
    const result = await captureCurrentPage(tab.id, 'login-resume', { expectedProgram: CHASE.id, canSave });
    // The other reads log their pages as part of a run; this one stands alone.
    logEvent('page', { program: CHASE.id, page: 'overview', source: 'login-resume', ok: Boolean(result.ok), reason: result.reason,
      found: recordFound(result.record), checks: result.diagnostics?.checks, anchors: result.diagnostics?.anchors });
    if (!result.ok && result.reason !== 'cancelled') {
      await exclusive(async () => {
        const current = await loginState();
        if (sameAttempt(pending, current)) await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: { ...current, misses: (current.misses || 0) + 1 } });
      });
    }
    if (result.ok) {
      const finishedAt = new Date().toISOString();
      await updateAuto(CHASE.id, {
        lastAttemptAt: finishedAt, lastSuccessAt: finishedAt, lastResult: 'ok', lastBlockedPage: null, lastTimeout: null, loginFailures: 0,
      });
      await exclusive(async () => {
        if (!sameAttempt(pending, await loginState())) return;
        const warnings = result.record.warnings || [];
        await saveResumedResult({ programId: CHASE.id, programName: CHASE.name, ok: true, result: 'ok', text: 'Chase 可用积分已更新。',
          changes: result.changes, steps: warnings.length ? [{ page: 'overview', ok: true, warnings }] : [] }, CHASE, 'Chase');
        await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: null });
        await chrome.alarms.clear(CHASE_LOGIN_ALARM);
      });
    }
    return result;
  })();
  const promise = run.catch(() => null);
  reading = { pending, promise };
  promise.finally(() => {
    if (reading?.promise === promise) reading = null;
  });
  return run;
}
