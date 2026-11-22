// The opt-in automatic captures: when the user opens a supported site, and on a schedule.

import { canSyncProgram, programFor, syncablePrograms } from '../lib/programs.js';
import { shouldAutoRefresh, shouldRefreshOnVisit } from '../lib/schedule.js';
import { isSignedIn } from '../page/read-page.js';
import { captureCurrentPage, isRunning, readAccountPages } from './capture.js';
import { logEvent } from './debug.js';
import { notifyCaptureTimeout, notifyRelogin } from './notify.js';
import { hasHostPermission, loadSettings, loadState, updateAuto } from './state.js';
import { isRefreshTab, normalWindowId } from './tabs.js';

const VISIT_DEBOUNCE_MS = 2 * 60 * 1000;
// tabId -> when a visit last read this tab's account data. Only a read that actually happened
// counts: a check that found the user signed out must not hold back the visit right after they
// sign in.
const recentVisits = new Map();
// tabId -> { again } while a visit check runs in the tab. A page load during the check (the user
// signing in while the sign-in probe waits) asks for one more check once it is over.
const checking = new Map();

// A run's own tab is not a visit, and while a run for the program is going it reads the pages
// anyway. The run is registered before it opens its tab, but the tab is only marked as a refresh
// tab once Chrome has created it, and its first events can come before that: so ask both, and
// again after every wait.
const busy = (tabId, program) => isRefreshTab(tabId) || isRunning(program.id);
const visitedRecently = (tabId) => Date.now() - (recentVisits.get(tabId) || 0) < VISIT_DEBOUNCE_MS;

// Account pages that can be read in place need no background tab. The page is the one the user is
// looking at, so the read is passive: it clicks and scrolls nothing and takes what is shown. These
// pages show account data only to a signed-in user, so a read that found none (signed out, still
// loading) does not count. A list shown only in part ("Show more") is left to the daily read in a
// background tab, which can expand it.
async function onAccountPageVisit(tabId, program) {
  if (busy(tabId, program) || visitedRecently(tabId)) return;
  const { settings } = await loadState();
  if (!settings.autoCapture || !canSyncProgram(settings, program.id) || !(await hasHostPermission(program.origins))) return;
  if (busy(tabId, program)) return;
  const res = await captureCurrentPage(tabId, 'auto-visit', { passive: true });
  logEvent('visit', { program: program.id, ok: Boolean(res.ok), reason: res.reason });
  if (res.reason === 'timeout' && canSyncProgram(await loadSettings(), program.id)) notifyCaptureTimeout(program);
  if (!res.ok) return;
  recentVisits.set(tabId, Date.now());
  const state = await loadState();
  // Signed in again: a paused scheduled refresh starts again.
  if (state.auto[program.id]?.loginFailures) await updateAuto(program.id, { loginFailures: 0 });
  if (!res.partial?.length || busy(tabId, program)) return;
  const visit = shouldRefreshOnVisit({ records: state.records, settings: state.settings, auto: state.auto[program.id], program: program.id });
  if (visit.due) await readAccountPages(program, 'auto-visit');
}

// Any other page of the site: once the page shows the user signed in, and if this program was not
// refreshed today, read its account pages in a background tab (same as one-click). Signed out,
// nothing happens and nothing counts as an attempt.
async function onSiteVisit(tabId, program) {
  if (busy(tabId, program) || visitedRecently(tabId)) return;
  const state = await loadState();
  const visit = shouldRefreshOnVisit({ records: state.records, settings: state.settings, auto: state.auto[program.id], program: program.id });
  if (!visit.due || !(await hasHostPermission(program.origins)) || busy(tabId, program)) return;
  const { selector, text, attribute } = program.signedIn;
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId }, func: isSignedIn, args: [selector, 8000, text ?? null, attribute ?? null],
  });
  if (!probe?.result || busy(tabId, program)) return;
  recentVisits.set(tabId, Date.now());
  await readAccountPages(program, 'auto-visit');
}

async function checkVisit(tabId, url) {
  const program = programFor(url);
  if (!program) return;
  const readInPlace = program.isAccountPage(url) && !program.readOptions(url).open &&
    !program.pages.some((page) => page.requiresOverviewMember);
  await (readInPlace ? onAccountPageVisit : onSiteVisit)(tabId, program);
}

// tab.url is only visible here for hosts we have permission for, so without the optional
// host permission this listener never sees a program URL and does nothing.
export function onTabUpdated(tabId, info, tab) {
  if (info.status !== 'complete' && !info.url) return;
  if (!programFor(tab.url)) return;
  const running = checking.get(tabId);
  if (running) {
    running.again = true;
    return;
  }
  const check = { again: false };
  checking.set(tabId, check);
  checkVisit(tabId, tab.url).catch(() => {}).finally(async () => {
    checking.delete(tabId);
    if (!check.again) return;
    const latest = await chrome.tabs.get(tabId).catch(() => null);
    if (latest?.status === 'complete') onTabUpdated(tabId, { status: 'complete' }, latest);
  });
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
