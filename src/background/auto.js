// The opt-in automatic captures: when the user opens a supported site, and on a schedule.

import { listsAwards, programSummary, recordFound } from '../lib/capture-policy.js';
import { canSyncProgram, programFor, syncablePrograms } from '../lib/programs.js';
import { shouldAutoRefresh, shouldRefreshOnVisit } from '../lib/schedule.js';
import { isSignedIn } from '../page/read-page.js';
import { captureCurrentPage, isRunning, readAccountPages } from './capture.js';
import { logEvent } from './debug.js';
import { notifyCaptureTimeout, notifyRelogin } from './notify.js';
import { exclusive, hasHostPermission, loadSettings, loadState, saveRecentResult } from './state.js';
import { isRefreshTab, normalWindowId } from './tabs.js';

const VISIT_DEBOUNCE_MS = 2 * 60 * 1000;
// tabId -> when a visit last read this tab's account data. Only a read that actually happened
// counts: a check that found the user signed out must not hold back the visit right after they
// sign in.
const recentVisits = new Map();
// tabId -> { again } while a visit check runs in the tab. A page load during the check (the user
// signing in while the sign-in probe waits) asks for one more check once it is over.
const checking = new Map();

// A read the user did not start (a visit, the schedule) shows in the popup's result box, without a
// notification, when it changed something or has something to say (a warning). Nothing new, or
// a failure the popup's top line already reports, leaves the box alone.
async function reportBackgroundRead(program, res) {
  const summary = programSummary(program, res);
  const worth = summary.changes?.length || summary.steps?.some((step) => step.warnings?.length);
  if (!summary.ok || !worth) return;
  await exclusive(() => saveRecentResult(summary, program, { background: true }));
}

// A run's own tab is not a visit, and while a run for the program is going it reads the pages
// anyway. The run is registered before it opens its tab, but the tab is only marked as a refresh
// tab once Chrome has created it, and its first events can come before that: so ask both, and
// again after every wait.
const busy = (tabId, program) => isRefreshTab(tabId) || isRunning(program.id);
const visitedRecently = (tabId) => Date.now() - (recentVisits.get(tabId) || 0) < VISIT_DEBOUNCE_MS;

// A redirect or SPA navigation can repeat the same decision several times in one tab.
const lastVisitDecision = new Map();
function visitDecision(tabId, program, due, reason, trigger = 'visit') {
  const key = [program.id, trigger, due, reason].join('|');
  const previous = lastVisitDecision.get(tabId);
  const now = Date.now();
  if (previous?.key === key && now - previous.at < VISIT_DEBOUNCE_MS) return;
  lastVisitDecision.set(tabId, { key, at: now });
  logEvent('auto.check', { program: program.id, trigger, due, reason });
}

// Account pages that can be read in place need no background tab. The page is the one the user is
// looking at, so the read is passive: it clicks and scrolls nothing and takes what is shown. These
// pages show account data only to a signed-in user, so a read that found none (signed out, still
// loading) does not count. A list shown only in part ("Show more") is left to the daily read in a
// background tab, which can expand it. So is the list on a page that has none (Hyatt's account
// overview): reading that page alone would never bring the awards in.
async function onAccountPageVisit(tabId, program, url) {
  const { settings } = await loadState();
  if (!settings.autoCapture) return visitDecision(tabId, program, false, 'off');
  if (!canSyncProgram(settings, program.id)) return visitDecision(tabId, program, false, 'not-selected');
  if (!(await hasHostPermission(program.origins))) return visitDecision(tabId, program, false, 'no-permission');
  if (busy(tabId, program)) return visitDecision(tabId, program, false, 'busy');
  lastVisitDecision.delete(tabId);
  const res = await captureCurrentPage(tabId, 'auto-visit', { passive: true });
  logEvent('visit', { program: program.id, ok: Boolean(res.ok), reason: res.reason, found: recordFound(res.record),
    checks: res.diagnostics?.checks, anchors: res.diagnostics?.anchors });
  if (res.reason === 'timeout' && canSyncProgram(await loadSettings(), program.id)) notifyCaptureTimeout(program);
  if (!res.ok) return;
  recentVisits.set(tabId, Date.now());
  await reportBackgroundRead(program,
    { result: 'ok', changes: res.changes || [], steps: [{ page: 'visit', ok: true, warnings: res.record?.warnings || [] }] });
  const state = await loadState();
  const awardsLeft = res.partial?.length || (program.tracksAwards !== false && !listsAwards(program, url));
  if (!awardsLeft) return;
  if (busy(tabId, program)) return visitDecision(tabId, program, false, 'busy', 'follow-up');
  const visit = shouldRefreshOnVisit({ records: state.records, settings: state.settings, auto: state.auto[program.id], program: program.id });
  visitDecision(tabId, program, visit.due, visit.reason, 'follow-up');
  if (visit.due) await reportBackgroundRead(program, await readAccountPages(program, 'auto-visit'));
}

// Any other page of the site: once the page shows the user signed in, and if this program was not
// refreshed today, read its account pages in a background tab (same as one-click). Signed out,
// nothing happens and nothing counts as an attempt.
async function onSiteVisit(tabId, program) {
  const state = await loadState();
  const visit = shouldRefreshOnVisit({ records: state.records, settings: state.settings, auto: state.auto[program.id], program: program.id });
  if (!visit.due) return visitDecision(tabId, program, false, visit.reason);
  if (!(await hasHostPermission(program.origins))) return visitDecision(tabId, program, false, 'no-permission');
  if (busy(tabId, program)) return visitDecision(tabId, program, false, 'busy');
  const { selector, text, attribute } = program.signedIn;
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId }, func: isSignedIn, args: [selector, 8000, text ?? null, attribute ?? null],
  });
  if (!probe?.result) return visitDecision(tabId, program, false, 'signed-out');
  if (busy(tabId, program)) return visitDecision(tabId, program, false, 'busy');
  visitDecision(tabId, program, true, visit.reason);
  recentVisits.set(tabId, Date.now());
  await reportBackgroundRead(program, await readAccountPages(program, 'auto-visit'));
}

async function checkVisit(tabId, url) {
  const program = programFor(url);
  if (!program) return;
  if (busy(tabId, program)) return visitDecision(tabId, program, false, 'busy');
  if (visitedRecently(tabId)) return visitDecision(tabId, program, false, 'recent-visit');
  const readInPlace = program.isAccountPage(url) && !program.readOptions(url).open &&
    !program.pages.some((page) => page.requiresOverviewMember);
  await (readInPlace ? onAccountPageVisit : onSiteVisit)(tabId, program, url);
}

// tab.url is only visible here for hosts we have permission for, so without the optional
// host permission this listener never sees a program URL and does nothing.
export function onTabUpdated(tabId, info, tab) {
  if (info.status !== 'complete' && !info.url) return;
  const program = programFor(tab.url);
  if (!program) return;
  const running = checking.get(tabId);
  if (running) {
    running.again = true;
    return;
  }
  const check = { again: false };
  checking.set(tabId, check);
  checkVisit(tabId, tab.url).catch(() => visitDecision(tabId, program, false, 'check-failed')).finally(async () => {
    checking.delete(tabId);
    if (!check.again) return;
    const latest = await chrome.tabs.get(tabId).catch(() => null);
    if (latest?.status === 'complete') onTabUpdated(tabId, { status: 'complete' }, latest);
  });
}

export function onTabRemoved(tabId) {
  recentVisits.delete(tabId);
  lastVisitDecision.delete(tabId);
}

// Scheduled refresh. Only programs the user has captured before: a program they don't use is never opened.
export async function backgroundRefresh(trigger = 'alarm') {
  // With no browser window open there is nowhere to put the tab; the next alarm tries again.
  if ((await normalWindowId()) == null) return logEvent('auto.check', { trigger, due: false, reason: 'no-window' });
  const state = await loadState();
  const captured = (program) => Object.values(state.records).some((r) => r.program === program.id);
  const programs = syncablePrograms(state.settings);
  logEvent('auto.check', { trigger, programs: programs.map(({ id }) => id), reason: 'checking' });
  const outcomes = await Promise.allSettled(programs.map(async (program) => {
    const decision = (due, reason) => logEvent('auto.check', { trigger, program: program.id, due, reason });
    if (!captured(program)) return decision(false, 'no-records');
    const plan = shouldAutoRefresh({ records: state.records, settings: state.settings, auto: state.auto[program.id], program: program.id });
    if (!plan.due) return decision(false, plan.reason);
    if (!(await hasHostPermission(program.origins))) return decision(false, 'no-permission');
    decision(true, plan.reason);
    const res = await readAccountPages(program, 'auto-refresh');
    const { result, previousResult } = res;
    await reportBackgroundRead(program, res);
    if (result === 'login-needed' && previousResult !== 'login-needed' && canSyncProgram(await loadSettings(), program.id)) notifyRelogin(program);
  }));
  outcomes.forEach((outcome, index) => {
    if (outcome.status === 'rejected') logEvent('auto.check', { trigger, program: programs[index].id, reason: 'check-failed' });
  });
}
