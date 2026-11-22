// The opt-in automatic captures: when the user opens a supported site, and on a schedule.

import { canSyncProgram, programFor, syncablePrograms } from '../lib/programs.js';
import { shouldAutoRefresh, shouldRefreshOnVisit } from '../lib/schedule.js';
import { isSignedIn } from '../page/read-page.js';
import { captureCurrentPage, isRunning, readAccountPages } from './capture.js';
import { logEvent } from './debug.js';
import { notifyCaptureTimeout, notifyRelogin } from './notify.js';
import { hasHostPermission, loadSettings, loadState } from './state.js';
import { isRefreshTab, normalWindowId } from './tabs.js';

const VISIT_DEBOUNCE_MS = 2 * 60 * 1000;
const recentVisits = new Map(); // tabId -> last auto-capture time

// A run's own tab is not a visit, and while a run for the program is going it reads the pages
// anyway. The run is registered before it opens its tab, but the tab is only marked as a refresh
// tab once Chrome has created it, and its first events can come before that: so ask both, and
// again after every wait.
const busy = (tabId, program) => isRefreshTab(tabId) || isRunning(program.id);

// Account pages that can be read in place need no background tab.
async function onAccountPageVisit(tabId, program) {
  if (busy(tabId, program)) return;
  if (Date.now() - (recentVisits.get(tabId) || 0) < VISIT_DEBOUNCE_MS) return;
  const { settings } = await loadState();
  if (!settings.autoCapture || !canSyncProgram(settings, program.id) || !(await hasHostPermission(program.origins))) return;
  if (busy(tabId, program)) return;
  recentVisits.set(tabId, Date.now());
  const res = await captureCurrentPage(tabId, 'auto-visit');
  logEvent('visit', { program: program.id, ok: Boolean(res.ok), reason: res.reason });
  if (res.reason === 'timeout' && canSyncProgram(await loadSettings(), program.id)) notifyCaptureTimeout(program);
}

// Any other page of the site: if the user is signed in and this program was not refreshed
// today, read its account pages in a background tab (same as one-click).
async function onSiteVisit(tabId, program) {
  if (busy(tabId, program)) return;
  if (Date.now() - (recentVisits.get(tabId) || 0) < VISIT_DEBOUNCE_MS) return;
  const state = await loadState();
  const visit = shouldRefreshOnVisit({ records: state.records, settings: state.settings, auto: state.auto[program.id], program: program.id });
  if (!visit.due || !(await hasHostPermission(program.origins)) || busy(tabId, program)) return;
  recentVisits.set(tabId, Date.now());
  const { selector, text, attribute } = program.signedIn;
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId }, func: isSignedIn, args: [selector, 8000, text ?? null, attribute ?? null],
  });
  if (!probe?.result || busy(tabId, program)) return;
  await readAccountPages(program, 'auto-visit');
}

// tab.url is only visible here for hosts we have permission for, so without the optional
// host permission this listener never sees a program URL and does nothing.
export function onTabUpdated(tabId, info, tab) {
  if (info.status !== 'complete' && !info.url) return;
  const program = programFor(tab.url);
  if (!program) return;
  const readInPlace = program.isAccountPage(tab.url) && !program.readOptions(tab.url).open &&
    !program.pages.some((page) => page.requiresOverviewMember);
  const visit = readInPlace ? onAccountPageVisit : onSiteVisit;
  visit(tabId, program).catch(() => {});
}

export const onTabRemoved = (tabId) => recentVisits.delete(tabId);

// Scheduled refresh. Only programs the user has captured before: a program they don't use is never opened.
export async function backgroundRefresh() {
  // With no browser window open there is nowhere to put the tab; the next alarm tries again.
  if ((await normalWindowId()) == null) return;
  const state = await loadState();
  const captured = (program) => Object.values(state.records).some((r) => r.program === program.id);
  await Promise.allSettled(syncablePrograms(state.settings).map(async (program) => {
    if (!captured(program)) return;
    const plan = shouldAutoRefresh({ records: state.records, settings: state.settings, auto: state.auto[program.id], program: program.id });
    if (!plan.due || !(await hasHostPermission(program.origins))) return;
    const { result, previousResult } = await readAccountPages(program, 'auto-refresh');
    if (result === 'login-needed' && previousResult !== 'login-needed' && canSyncProgram(await loadSettings(), program.id)) notifyRelogin(program);
  }));
}
