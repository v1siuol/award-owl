// Reading account pages: a single tab in place, or a program's pages in a tab the run opens.
// The decisions about what a read means live in lib/capture-policy.js.

import { captureChanges, trackCapture } from '../lib/capture-changes.js';
import { capturedRecord, offPageStep, runChanges, runResult, syncDisabled, withOpenTabBalance } from '../lib/capture-policy.js';
import { todayISO } from '../lib/dates.js';
import { stepSummary } from '../lib/dialog-block.js';
import { PROGRAMS, canSyncProgram, pageTracked, programFor, visibleRecord } from '../lib/programs.js';
import { applyCapture } from '../lib/store.js';
import { readPage } from '../page/read-page.js';
import { notifyCaptureTimeout, notifyDialogBlock, runChecksUnlocked } from './notify.js';
import { dashboardData, exclusive, loadSettings, loadState, updateAuto } from './state.js';
import {
  CaptureTimeout, checkCaptureDeadline, closeInactiveTab, isRefreshTab, trackRefreshTab, waitForTabLoad, withCaptureTimeout,
} from './tabs.js';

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
  const page = program.pages.find(({ matches }) => matches(tab.url));
  if (!canSyncProgram(settings, program.id) || !pageTracked(program, page, settings)) return syncDisabled(program);

  // A page the user is looking at is already loaded; a page we just opened may still be rendering.
  const options = { readyMs: 20000, expand: true, maxClicks: 8, ...program.readOptions(tab.url, settings) };
  if (readOnly) Object.assign(options, { readOnly: true, expand: false, open: [] });
  let read;
  try {
    const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func: readPage, args: [{ ...options, deadline }] });
    read = injection?.result;
  } catch (err) {
    checkCaptureDeadline(deadline);
    return { ok: false, reason: 'inject-failed', error: `读不到页面内容（${err.message}）。刷新页面后重新点开插件再试。` };
  }
  checkCaptureDeadline(deadline);
  if (!read?.html) return { ok: false, reason: 'empty', error: '页面还没加载出内容，稍等再试。' };

  const parsed = program.parse({ ...read, capturedAt: new Date().toISOString(), today: todayISO(), overviewMember, overviewTier, settings });
  const outcome = capturedRecord({ program, read, parsed, source, readOnly, expectedMember });
  if (!outcome.ok) return outcome;
  const { record, blocked, diagnostics } = outcome;

  return exclusive(async () => {
    const state = await loadState();
    checkCaptureDeadline(deadline);
    if (!canSyncProgram(state.settings, program.id) || !pageTracked(program, page, state.settings)) return syncDisabled(program);
    const selectedRecord = visibleRecord(record, state.settings);
    const { records, history, saved } = applyCapture(state.records, state.history, selectedRecord);
    checkCaptureDeadline(deadline);
    await chrome.storage.local.set({ records, history });
    await runChecksUnlocked();
    return { ok: true, record: selectedRecord, saved, blocked, diagnostics, dashboard: await dashboardData() };
  });
}

export async function captureCurrentPage(tabId, source) {
  try {
    const { saved, ...result } = await withCaptureTimeout((deadline) => capture(tabId, source, deadline));
    return saved ? { ...result, changes: captureChanges(saved, todayISO(), result.dashboard.settings) } : result;
  } catch (err) {
    if (!(err instanceof CaptureTimeout)) throw err;
    return { ok: false, reason: 'timeout', error: err.message };
  }
}

// program.openTabBalance: read just the balance from an account tab the user already has open.
async function captureOpenBalance(program, refreshTabId, source, deadline, expectedMember) {
  if (!program.openTabBalance) return null;
  const tabs = await chrome.tabs.query({ url: program.origins, status: 'complete' });
  tabs.sort((a, b) => Number(b.active) - Number(a.active));
  for (const tab of tabs) {
    if (tab.id === refreshTabId || isRefreshTab(tab.id) || !program.isAccountPage(tab.url)) continue;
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

// --- Reading a program's account pages in a tab the run opens ------------------------------
// Used by the popup's one-click button, the scheduled refresh, and refresh-on-visit.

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
        if (!pageTracked(program, page, settings) || (shouldVisit && !shouldVisit(accountRecord))) continue;
        const overviewMember = requiresOverviewMember ? accountRecord?.account?.memberLast4 : null;
        if (requiresOverviewMember && !overviewMember) {
          steps.push({ page: page.page, ok: false, reason: 'missing-member', error: `未核对到 ${program.name} 会员号。` });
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
        const loaded = await waitForTabLoad(tabId, deadline, fromUrl, Boolean(page.returnsToAccount));
        if (!matches(loaded.url || '')) {
          const { step, stop } = offPageStep(page, program, loaded.url);
          steps.push(step);
          if (stop) break;
          continue;
        }
        const overviewTier = requiresOverviewMember ? accountRecord?.account?.tier : null;
        const res = await capture(tabId, source, deadline, { overviewMember, overviewTier });
        checkCaptureDeadline(deadline);
        if (index === 0) accountRecord = res.record;
        if (res.saved) trackCapture(updates, res.saved);
        steps.push(stepSummary(page.page, res));
        if (steps.length === 1 && !res.ok) break; // the first page carries the account header; no point going on
      }
      if (steps[0]?.reason !== 'not-selected' && accountRecord?.points?.balance == null) {
        const backup = await captureOpenBalance(program, tabId, source, deadline, accountRecord?.account?.memberLast4);
        checkCaptureDeadline(deadline);
        if (backup) {
          trackCapture(updates, backup.saved);
          steps.splice(0, steps.length, ...withOpenTabBalance(steps, currentPage, backup, program));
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

  if (steps[0]?.reason === 'not-selected' && !previous) return { result: 'not-selected', steps, changes: [] };
  const { result, blocker } = runResult(steps, timedOut);
  const updateStatus = updateAuto(program.id, {
    lastAttemptAt: startedAt,
    lastResult: result,
    lastBlockedPage: blocker?.page ?? null,
    ...(steps[0]?.ok && { lastSuccessAt: new Date().toISOString() }),
  });
  // Report the timeout even if a storage operation from the capture is still settling.
  if (timedOut) updateStatus.catch(() => {});
  else await updateStatus;
  if (timedOut && source !== 'one-click') notifyCaptureTimeout(program);
  if (blocker && source !== 'one-click' && previous?.lastBlockedPage !== blocker.page) notifyDialogBlock(program, blocker);
  const changes = runChanges(updates, todayISO(), await loadSettings());
  return { result, steps, changes, previousResult: previous?.lastResult ?? null };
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
  run.promise = readAccountPagesOnce(program, source, (label) => {
    run.label = label;
    run.onPage?.(label);
  }).finally(() => runs.delete(program.id));
  return run.promise;
}
