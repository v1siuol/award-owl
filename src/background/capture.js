// Reading account pages: a single tab in place, or a program's pages in a tab the run opens.
// The decisions about what a read means live in lib/capture-policy.js.

import { trackCapture } from '../lib/capture-changes.js';
import {
  awardsApplied, capturedRecord, leftForSignIn, listsAwards, recordFound, offPageStep, runChanges, runResult, stepTiming, syncDisabled, timeoutStep,
  withOpenTabBalance,
} from '../lib/capture-policy.js';
import { todayISO } from '../lib/dates.js';
import { stepSummary } from '../lib/dialog-block.js';
import { PROGRAMS, canSyncProgram, programFor } from '../lib/programs.js';
import { applyCapture } from '../lib/store.js';
import { readPage, readProgress } from '../page/read-page.js';
import { notifyCaptureTimeout, notifyDialogBlock, runChecksUnlocked } from './notify.js';
import { flushLog, logEvent } from './debug.js';
import { dashboardData, endLoginWait, exclusive, loadSettings, loadState, updateAuto } from './state.js';
import {
  CaptureTimeout, checkCaptureDeadline, closeInactiveTab, isRefreshTab, normalWindowId, trackRefreshTab, waitForTabLoad,
  withCaptureTimeout,
} from './tabs.js';

/**
 * Reads a program tab and saves what it finds.
 * source: 'auto-visit' (user opened an account page),
 * 'one-click' / 'auto-refresh' (background tab opened by readAccountPages).
 * onPhase('reading' | 'saving') reports progress for the diagnostics.
 * passive: the user's own tab (a visit): nothing is clicked or scrolled; a result with `partial`
 * kept the stored award list because the page showed only part of it.
 */
async function capture(tabId, source, deadline,
  { readOnly = false, passive = false, expectedMember = null, overviewMember = null, overviewTier = null, onPhase = () => {},
    overview = null, expectedProgram = null, canSave = null } = {}) {
  const tab = await chrome.tabs.get(tabId);
  checkCaptureDeadline(deadline);
  const program = programFor(tab.url);
  if (expectedProgram && program?.id !== expectedProgram) return { ok: false, reason: 'not-account-page' };
  if (!program) {
    const sites = PROGRAMS.map((p) => p.site).join(' 或 ');
    return { ok: false, reason: 'not-supported', error: `当前标签页不是 ${sites}。` };
  }
  const settings = await loadSettings();
  checkCaptureDeadline(deadline);
  if (!canSyncProgram(settings, program.id)) return syncDisabled(program);

  // A page the user is looking at is already loaded; a page we just opened may still be rendering.
  const options = { readyMs: 20000, expand: true, maxClicks: 8, ...program.readOptions(tab.url, settings) };
  if (program.anchors) options.anchors = [...(options.anchors || []), ...program.anchors];
  // A tab in the background may never show what the foreground shows: wait for what it does show.
  if (options.backgroundReady && !tab.active) options.ready = options.backgroundReady;
  delete options.backgroundReady;
  if (readOnly) Object.assign(options, { readOnly: true, expand: false, open: [] });
  // The user's own tab: read what is shown, click and scroll nothing.
  if (passive) Object.assign(options, { passive: true, expand: false, open: [] });
  // The page checked above. The tab can move on before or during the read (it may be the user's
  // own tab), and readPage then stops instead of clicking on whatever page is there.
  const page = new URL(tab.url);
  options.expectedPage = page.origin + page.pathname;
  let read;
  onPhase('reading');
  try {
    const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func: readPage, args: [{ ...options, deadline }] });
    read = injection?.result;
  } catch (err) {
    checkCaptureDeadline(deadline);
    return { ok: false, reason: 'inject-failed', error: `读不到页面内容（${err.message}）。刷新页面后重新点开插件再试。` };
  }
  checkCaptureDeadline(deadline);
  if (!read?.html && !read?.textMatches) return { ok: false, reason: 'empty', error: '页面还没加载出内容，稍等再试。' };

  const parsed = program.parse({ ...read, capturedAt: new Date().toISOString(), today: todayISO(), overviewMember, overviewTier, settings });
  const results = (parsed.records ? parsed.records.map((record) => ({ ...parsed, record })) : [parsed])
    .map((item) => capturedRecord({ program, read, parsed: item, source, readOnly, expectedMember }));
  const failure = results.find((result) => !result.ok);
  if (failure) return failure;
  const [outcome] = results;

  onPhase('saving');
  return exclusive(async () => {
    const state = await loadState();
    if (canSave && !(await canSave())) return { ok: false, reason: 'cancelled' };
    checkCaptureDeadline(deadline);
    if (!canSyncProgram(state.settings, program.id)) return syncDisabled(program);
    let { records, history } = state;
    const saves = [];
    for (const { record } of results) {
      const applied = applyCapture(records, history, record, overview);
      ({ records, history } = applied);
      saves.push(applied.saved);
    }
    checkCaptureDeadline(deadline);
    // A read that worked means the user is signed in: a "需要重新登录" left by an earlier run (and a
    // paused scheduled refresh) no longer holds, however this read came about (a visit, Chase's
    // sign-in, an open tab). A run that is going writes its own status when it ends.
    const status = state.auto[program.id];
    const signedInAgain = status && (status.lastResult === 'login-needed' || status.loginFailures > 0);
    // signedInAt: the signed-out attempt before it no longer counts as today's refresh on visit.
    const now = new Date().toISOString();
    const autoRefresh = signedInAgain && {
      ...state.auto, [program.id]: { ...status, lastResult: 'ok', lastSuccessAt: now, signedInAt: now, loginFailures: 0 },
    };
    await chrome.storage.local.set({ records, history, ...(autoRefresh && { autoRefresh }) });
    if (source !== 'login-resume') await endLoginWait(program.id);
    if (listsAwards(program, read.url)) {
      logEvent('awards.apply', awardsApplied({ program, source, outcome, incoming: parsed.record?.awards?.length ?? 0, saved: saves[0] }));
    }
    await runChecksUnlocked();
    return { ...outcome, saves, dashboard: await dashboardData() };
  });
}

export async function captureCurrentPage(tabId, source, options) {
  try {
    const { saves, ...result } = await withCaptureTimeout((deadline) => capture(tabId, source, deadline, options));
    if (!saves) return result;
    const updates = new Map();
    for (const saved of saves) trackCapture(updates, saved);
    return { ...result, changes: runChanges(updates, todayISO(), result.dashboard.settings).changes };
  } catch (err) {
    if (!(err instanceof CaptureTimeout)) throw err;
    return { ok: false, reason: 'timeout', error: err.message };
  }
}

// Reuse an account tab the user already has open when the program supports it.
async function captureOpenAccount(program, refreshTabId, source, deadline, { readOnly = false, expectedMember = null } = {}) {
  const tabs = await chrome.tabs.query({ url: program.origins, status: 'complete' });
  tabs.sort((a, b) => Number(b.active) - Number(a.active));
  for (const tab of tabs) {
    if (tab.id === refreshTabId || isRefreshTab(tab.id) || !program.isAccountPage(tab.url)) continue;
    try {
      const result = await capture(tab.id, source, deadline, { readOnly, expectedMember, expectedProgram: program.id });
      if (result.ok) return result;
      if (result.reason === 'not-selected') return null;
    } catch (err) {
      if (err instanceof CaptureTimeout) throw err;
    }
  }
  return null;
}

// --- Reading a program's account pages in a tab the run opens ------------------------------
// Used by the popup's one-click button, the scheduled refresh, and refresh-on-visit.

// Asks the page where readPage stopped. The tab may still be loading, so inject right away,
// and give up quickly: the run is already over time.
const probeRead = (tabId) => Promise.race([
  chrome.scripting.executeScript({ target: { tabId }, injectImmediately: true, func: readProgress }).then(([r]) => r?.result ?? null),
  new Promise((resolve) => setTimeout(() => resolve(null), 1500)),
]).catch(() => null);

// Where a run stood when its time ran out: the phase, how long it had been in it, the tab's
// loading state and, while reading, readPage's own stage.
async function timeoutDiagnostics(tabId, phase, phaseMs) {
  const diag = { phase, phaseMs };
  if (tabId == null) return diag;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  diag.tabStatus = tab?.status ?? null;
  if (phase === 'reading') diag.read = await probeRead(tabId);
  return diag;
}

// One debug log line per step of a run (a timeout step gets its own kind of line).
function logSteps(program, steps, seen) {
  for (const step of steps) {
    if (step.reason === 'timeout') {
      const { phase, phaseMs, tabStatus, read } = step.diagnostics || {};
      logEvent('timeout', { program: program.id, page: step.page, phase, phaseMs, tab: tabStatus, stage: read?.stage,
        dataSeen: read ? read.dataAt != null : undefined, signedOut: read?.signedOut, checks: read?.checks ?? undefined });
      continue;
    }
    logEvent('page', { program: program.id, page: step.page, ok: step.ok, reason: step.reason, landed: step.landed, ...step.timing,
      blocked: step.blocked, warnings: step.warnings?.length, ...seen.get(step) });
  }
}

async function readAccountPagesOnce(program, source, onPage) {
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const steps = [];
  const seen = new WeakMap(); // step -> what the page held and how the read went, for the debug log
  const updates = new Map();
  let previous;
  let tabId = null;
  let accountRecord;
  let memberRead;
  let currentPage = 'error';
  let timedOut = false;
  const foreground = readsInFront(program, source);
  logEvent('run.start', { program: program.id, source, foreground });
  let returnTo = null;
  let phase = null;
  let phaseAt = 0;
  const enter = (name) => {
    phase = name;
    phaseAt = Date.now();
  };
  const recordStep = (res, timing) => {
    for (const saved of res.saves || []) trackCapture(updates, saved);
    const step = { ...stepSummary(currentPage, res), timing: stepTiming(timing, res.diagnostics) };
    seen.set(step, {
      ...(res.record && { balance: res.record.points?.balance != null, awards: res.record.awards?.length, found: recordFound(res.record) }),
      checks: res.diagnostics?.checks, anchors: res.diagnostics?.anchors,
    });
    steps.push(step);
  };
  try {
    // A program's pages and data updates share one deadline.
    await withCaptureTimeout(async (deadline) => {
      for (const [index, page] of program.pages.entries()) {
        const { label, url, matches, requiresOverviewMember, shouldVisit, foregroundOnly } = page;
        if (foregroundOnly && !foreground) continue;
        currentPage = page.page;
        const settings = await loadSettings();
        checkCaptureDeadline(deadline);
        if (!canSyncProgram(settings, program.id)) {
          steps.push(stepSummary(page.page, syncDisabled(program)));
          break;
        }
        if (shouldVisit && !shouldVisit(accountRecord)) continue;
        const overview = requiresOverviewMember ? memberRead : null;
        const overviewMember = overview?.record.account?.memberSuffix;
        if (requiresOverviewMember && !overviewMember) {
          steps.push({ page: page.page, ok: false, reason: 'missing-member', error: `未核对到 ${program.name} 会员号。` });
          continue;
        }
        onPage?.(label);
        enter('opening');
        let fromUrl = null;
        if (tabId == null) {
          previous = await updateAuto(program.id, { lastAttemptAt: startedAt, lastResult: 'running' }, deadline);
          checkCaptureDeadline(deadline);
          if (program.preferOpenTab && source === 'one-click') {
            enter('open-tab');
            const res = await captureOpenAccount(program, null, source, deadline);
            checkCaptureDeadline(deadline);
            if (res) {
              recordStep(res, { loadMs: 0, readMs: Date.now() - phaseAt });
              return;
            }
            enter('opening');
          }
          let id;
          if (foreground) {
            const [current] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
            returnTo = current?.id ?? null;
            ({ id } = await chrome.tabs.create({ url, active: true, ...(current && { windowId: current.windowId }) }));
          } else {
            const windowId = await normalWindowId();
            if (windowId == null) throw new Error('没有打开的 Chrome 窗口，无法打开后台标签页。');
            ({ id } = await chrome.tabs.create({ url, active: false, windowId }));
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
        enter('loading');
        const loadStarted = phaseAt;
        // Sent to a sign-in page: known as soon as the tab heads there, without waiting for that
        // (often slow) page to load.
        const loaded = await waitForTabLoad(tabId, deadline, fromUrl, Boolean(page.returnsToAccount), leftForSignIn);
        const loadMs = Date.now() - loadStarted;
        const landed = loaded.pendingUrl || loaded.url || '';
        if (!matches(landed)) {
          const { step, stop } = offPageStep(page, program, landed);
          steps.push(step);
          if (stop) break;
          continue;
        }
        const overviewTier = requiresOverviewMember ? accountRecord?.account?.tier : null;
        const readStarted = Date.now();
        const res = await capture(tabId, source, deadline, { overview, overviewMember, overviewTier, onPhase: enter, expectedProgram: program.id });
        checkCaptureDeadline(deadline);
        if (index === 0) accountRecord = res.record;
        if (res.saves?.length === 1 && (index === 0 || (overviewMember && res.record.account.memberSuffix.length > overviewMember.length))) {
          memberRead = { record: res.record, saved: res.saves[0] };
        }
        recordStep(res, { loadMs, readMs: Date.now() - readStarted });
        if (steps.length === 1 && !res.ok) break; // the first page carries the account header; no point going on
      }
      if (program.openTabBalance && steps[0]?.reason !== 'not-selected' && accountRecord?.points?.balance == null) {
        enter('open-tab');
        const backup = await captureOpenAccount(program, tabId, source, deadline,
          { readOnly: true, expectedMember: accountRecord?.account?.memberSuffix });
        checkCaptureDeadline(deadline);
        if (backup) {
          for (const saved of backup.saves) trackCapture(updates, saved);
          steps.splice(0, steps.length, ...withOpenTabBalance(steps, currentPage, backup, program));
        }
      }
    });
  } catch (err) {
    timedOut = err instanceof CaptureTimeout;
    if (timedOut) {
      // Taken before any await: the run's own code keeps going until it next checks the deadline.
      const stoppedIn = phase;
      const phaseMs = phase ? Date.now() - phaseAt : null;
      steps.push(timeoutStep(currentPage, await timeoutDiagnostics(tabId, stoppedIn, phaseMs)));
    } else {
      steps.push({ page: 'error', ok: false, reason: 'failed', error: err?.message || String(err) });
      logEvent('error', { where: 'run', program: program.id, message: err?.message || String(err) });
    }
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

  logSteps(program, steps, seen);
  const end = (result, changes) => {
    logEvent('run.end', { program: program.id, result, ms: Date.now() - startedMs, changes: changes.length });
    flushLog().catch(() => {});
  };
  if (steps[0]?.reason === 'not-selected' && !previous) {
    end('not-selected', []);
    return { result: 'not-selected', steps, changes: [] };
  }
  const { result, blocker } = runResult(steps, timedOut);
  const timeout = steps.find(({ reason }) => reason === 'timeout');
  const updateStatus = updateAuto(program.id, {
    loginFailures: loginFailuresAfter(previous?.loginFailures, result, source, steps),
    lastAttemptAt: startedAt,
    lastResult: result,
    lastBlockedPage: blocker?.page ?? null,
    lastTimeout: timeout ? { page: timeout.page, detail: timeout.detail, diagnostics: timeout.diagnostics } : null,
    ...(steps[0]?.ok && { lastSuccessAt: new Date().toISOString() }),
  }, Infinity, { ifPresent: previous !== undefined });
  // Report the timeout even if a storage operation from the capture is still settling.
  if (timedOut) updateStatus.catch(() => {});
  else await updateStatus;
  const settings = await loadSettings();
  if (source !== 'one-click' && canSyncProgram(settings, program.id)) {
    if (timedOut) notifyCaptureTimeout(program, timeout);
    if (blocker && previous?.lastBlockedPage !== blocker.page) notifyDialogBlock(program, blocker);
  }
  const { changes, added, removed } = runChanges(updates, todayISO(), settings);
  if (program.tracksAwards !== false && updates.size) {
    logEvent('awards.diff', { program: program.id, source, added, removed, changes: changes.length });
  }
  end(result, changes);
  return { result, steps, changes, previousResult: previous?.lastResult ?? null };
}

// Scheduled refreshes in a row that found the site signed out (lib/schedule.js pauses them after a
// few). Any read that worked resets the count; a signed-out one-click or visit says nothing new.
function loginFailuresAfter(count = 0, result, source, steps) {
  if (steps[0]?.ok) return 0;
  return result === 'login-needed' && source === 'auto-refresh' ? count + 1 : count;
}

// Some sites load account data only in a visible tab. For a run the user asked for (one-click, a
// card's refresh, the read right after a sign-in) such a program is read in a foreground tab, and the
// user's tab is brought back after.
const readsInFront = (program, source) => Boolean(program.foregroundRead) && (source === 'one-click' || source === 'login-resume');

// Foreground reads take turns, whichever run they belong to: each one brings the user's tab back
// before the next switches away from it. A read's time limit starts when its turn comes.
let foregroundTurn = Promise.resolve();
function inFrontTurn(read) {
  const turn = foregroundTurn.then(read, read);
  foregroundTurn = turn.catch(() => {});
  return turn;
}

// One run per program at a time: the button, the schedule and visits share an in-flight run.
const runs = new Map();
export const isRunning = (programId) => runs.has(programId);

export function readAccountPages(program, source, onPage) {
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
  const read = () => readAccountPagesOnce(program, source, (label) => {
    run.label = label;
    run.onPage?.(label);
  });
  run.promise = (readsInFront(program, source) ? inFrontTurn(read) : read()).finally(() => runs.delete(program.id));
  return run.promise;
}
