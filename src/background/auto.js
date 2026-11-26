// The automatic capture: when the user opens a supported site (settings.autoCapture, on by default).
// The visit script (src/page/visit.js) tells the worker of each page loaded on those sites; it runs
// only where a visit could be read, so the worker never wakes for the user's other tabs.
// There is no timed refresh: these sites' sign-ins last hours to days, so a tab opened on a timer
// mostly meets a sign-in page. The "该刷新了" reminder (reminders.js) asks the user instead.

import { CHASE_LOGIN_KEY } from '../lib/chase.js';
import { listsAwards, programSummary, recordFound } from '../lib/capture-policy.js';
import { LOGIN_WAIT_KEY } from '../lib/login-wait.js';
import { canSyncProgram, programFor, syncablePrograms } from '../lib/programs.js';
import { sectionShown } from '../lib/sections.js';
import { shouldRefreshOnVisit } from '../lib/schedule.js';
import { isSignedIn } from '../page/read-page.js';
import { captureCurrentPage, isRunning, outlineFields, readAccountPages } from './capture.js';
import { logEvent } from './debug.js';
import { notifyCaptureTimeout } from './notify.js';
import { exclusive, hasHostPermission, loadSettings, loadState, saveRecentResult } from './state.js';
import { isRefreshTab } from './tabs.js';

const VISIT_DEBOUNCE_MS = 2 * 60 * 1000;
// tabId -> when a visit last read this tab's account data. Only a read that actually happened
// counts: a check that found the user signed out must not hold back the visit right after they
// sign in. Entries older than VISIT_DEBOUNCE_MS go (forgetOldVisits): the worker does not listen
// to tabs closing.
const recentVisits = new Map();
// tabId -> { again } while a visit check runs in the tab. A page load during the check (the user
// signing in while the sign-in probe waits) asks for one more check once it is over.
const checking = new Map();

// A read the user did not start (a visit) shows in the popup's result box, without a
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
// options: what the program reads in place (programs.js visitInPlace), passed to the capture.
async function onAccountPageVisit(tabId, program, url, options = {}) {
  const { settings } = await loadState();
  if (!settings.autoCapture) return visitDecision(tabId, program, false, 'off');
  if (!canSyncProgram(settings, program.id)) return visitDecision(tabId, program, false, 'not-selected');
  if (!(await hasHostPermission(program.origins))) return visitDecision(tabId, program, false, 'no-permission');
  if (busy(tabId, program)) return visitDecision(tabId, program, false, 'busy');
  lastVisitDecision.delete(tabId);
  const res = await captureCurrentPage(tabId, 'auto-visit', { ...options, passive: true });
  logEvent('visit', { program: program.id, ok: Boolean(res.ok), reason: res.reason, found: recordFound(res.record),
    checks: res.diagnostics?.checks, anchors: res.diagnostics?.anchors, created: res.created?.length || undefined, ...outlineFields(res.outline) });
  if (res.reason === 'timeout' && canSyncProgram(await loadSettings(), program.id)) notifyCaptureTimeout(program);
  if (!res.ok) return;
  recentVisits.set(tabId, Date.now());
  await reportBackgroundRead(program,
    { result: 'ok', changes: res.changes || [], steps: [{ page: 'visit', ok: true, warnings: res.record?.warnings || [] }] });
  const state = await loadState();
  // An award list the account turned off is not read (lib/sections.js): no tab is opened for it.
  const read = (res.accounts || []).map((key) => state.records?.[key]).find(Boolean);
  const awardsLeft = res.partial?.length || (program.tracksAwards !== false && sectionShown(read, 'awards') &&
    !listsAwards(program, url));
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
  const { selector, text, attribute, signedOut } = program.signedIn;
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId }, func: isSignedIn, args: [selector, 8000, text ?? null, attribute ?? null, signedOut ?? null],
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
  // A program may say itself what a visit reads in place (programs.js visitInPlace: options for the
  // read, or null for a page that is not read there); a page it does not read in place is left to
  // a read in a background tab (onSiteVisit). Without it: an account page that needs nothing
  // opened, of a program whose other pages need not know the member first, and that reads no other
  // pages after it (followUp: BofA's and Discover's cards are read from the list, in a background tab).
  const inPlace = program.visitInPlace ? program.visitInPlace(url)
    : program.isAccountPage(url) && !program.readOptions(url).open && !program.followUp &&
      !program.pages.some((page) => page.requiresOverviewMember) ? {} : null;
  if (inPlace) await onAccountPageVisit(tabId, program, url, inPlace);
  else if (!program.visitInPlace) await onSiteVisit(tabId, program);
}

function forgetOldVisits(now = Date.now()) {
  for (const [tabId, at] of recentVisits) if (now - at >= VISIT_DEBOUNCE_MS) recentVisits.delete(tabId);
  for (const [tabId, { at }] of lastVisitDecision) if (now - at >= VISIT_DEBOUNCE_MS) lastVisitDecision.delete(tabId);
}

// A tab a sign-in waits on is watched by login-wait.js or chase-login.js (tab-watch.js), not read
// as a visit.
async function signInTab(tabId) {
  const { [LOGIN_WAIT_KEY]: waits = {}, [CHASE_LOGIN_KEY]: chase } = await chrome.storage.session.get([LOGIN_WAIT_KEY, CHASE_LOGIN_KEY]);
  return Object.values(waits).some((wait) => wait?.tabId === tabId) ||
    (chase?.status === 'waiting' && chase.tabId === tabId && chase.expiresAt > Date.now());
}

function visitTab(tab) {
  const tabId = tab.id;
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
    if (latest?.status === 'complete') visitTab(latest);
  });
}

// Whether a visit to the program's site is read: not one that says it never is (programs.js
// refreshOnVisit, Bilt).
const readsVisits = (program) => Boolean(program) && program.refreshOnVisit !== false;

// A page of a supported site has loaded in `tab`, or the site moved it to another address
// (src/page/visit.js). A site whose visits are not read has no visit script; a page opened before
// the script was taken off its site may still send word, and is not read either.
export async function onPageVisit(tab) {
  if (tab?.id == null || !readsVisits(programFor(tab.url))) return;
  forgetOldVisits();
  if (await signInTab(tab.id)) return;
  visitTab(tab);
}

// The visit script runs on the sites whose visits are read: synced, granted, with refresh on visit
// on (settings.autoCapture), whose visits are read at all (readsVisits). Called whenever one of
// those may have changed; the registration outlives the worker and the browser session.
const VISIT_SCRIPT_ID = 'visit';
let syncing = Promise.resolve();
export function syncVisitScript() {
  syncing = syncing.then(async () => {
    const settings = await loadSettings();
    const matches = [];
    for (const program of settings.autoCapture ? syncablePrograms(settings).filter(readsVisits) : []) {
      if (await hasHostPermission(program.origins)) matches.push(...(program.visitOrigins ?? program.origins));
    }
    const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [VISIT_SCRIPT_ID] });
    if (!matches.length) {
      if (current) await chrome.scripting.unregisterContentScripts({ ids: [VISIT_SCRIPT_ID] });
      return;
    }
    if (current && current.matches?.join() === matches.join()) return;
    const script = { id: VISIT_SCRIPT_ID, matches, js: ['src/page/visit.js'], runAt: 'document_idle', persistAcrossSessions: true };
    await (current ? chrome.scripting.updateContentScripts([script]) : chrome.scripting.registerContentScripts([script]));
  }).catch((err) => logEvent('error', { where: 'visit-script', message: err?.message || String(err) }));
  return syncing;
}
