// Signing in again: when a site's sign-in has expired, the user asks AwardOwl to sign in (a
// notification, a button). It opens the site in a tab, waits up to 10 minutes for that tab to show
// the user signed in, then reads the program's account pages itself, as one-click would. The
// result shows in the popup; no notification.
// Chase keeps its own flow (chase-login.js): its balance is read in the very tab the user signed in.
//
// A permission prompt can close the popup before it hears the answer, so the popup "arms" the
// sign-in it was starting, and granting the permission starts it here (as with one-click).

import { programSummary } from '../lib/capture-policy.js';
import { CHASE } from '../lib/chase.js';
import { LOGIN_WAIT_ALARM, LOGIN_WAIT_KEY, LOGIN_WAIT_MS, liveWait } from '../lib/login-wait.js';
import { canSyncProgram, programById, programFor } from '../lib/programs.js';
import { isSignedIn } from '../page/read-page.js';
import { readAccountPages } from './capture.js';
import { startChaseLogin } from './chase-login.js';
import { showTab } from './tabs.js';
import { notifyLoginFailed } from './notify.js';
import { exclusive, hasHostPermission, loadSettings, saveResumedResult } from './state.js';

export { LOGIN_WAIT_ALARM };
const ARM_KEY = 'loginArmedAt';
const ARM_FOR_MS = 2 * 60 * 1000;

const loadWaits = async () => (await chrome.storage.session.get(LOGIN_WAIT_KEY))[LOGIN_WAIT_KEY] || {};
async function saveWaits(waits) {
  if (Object.keys(waits).length) await chrome.storage.session.set({ [LOGIN_WAIT_KEY]: waits });
  else {
    await chrome.storage.session.remove(LOGIN_WAIT_KEY);
    await chrome.alarms.clear(LOGIN_WAIT_ALARM);
  }
}
const sameWait = (a, b) => a?.tabId === b?.tabId && a?.expiresAt === b?.expiresAt;

// Why the program can't be read now, in the user's words, or null when it can.
async function blocker(program) {
  if (!canSyncProgram(await loadSettings(), program.id)) return `请先在「设置 › 网站」开启 ${program.name}。`;
  if (!(await hasHostPermission(program.origins))) return `请授予读取 ${program.site} 的权限。`;
  return null;
}

// --- Arming before a permission prompt ------------------------------------------------------

export const armLogin = (programId, currentPage = false) =>
  chrome.storage.session.set({ [ARM_KEY]: { at: Date.now(), programId, currentPage: currentPage === true } });
export const disarmLogin = () => chrome.storage.session.remove(ARM_KEY);

export async function onLoginPermissionAdded(added) {
  const { [ARM_KEY]: armed } = await chrome.storage.session.get(ARM_KEY);
  const program = programById(armed?.programId);
  if (!program || !armed.at || Date.now() - armed.at >= ARM_FOR_MS) return;
  if (!added.origins?.some((origin) => program.origins.includes(origin))) return;
  // A popup that stayed open sends the same request; whichever comes second finds it going.
  const result = await startLogin(program.id, armed.currentPage);
  if (!result.ok) notifyLoginFailed(program, result.error);
}

// --- The wait --------------------------------------------------------------------------------

// Opens the program's site for the user to sign in, or brings back the tab already waiting.
export async function startLogin(programId, currentPage = false) {
  await disarmLogin();
  const program = programById(programId);
  if (!program) return { ok: false, error: '不支持这个网站。' };
  if (program.id === CHASE.id) return startChaseLogin(currentPage);
  const result = await exclusive(async () => {
    const reason = await blocker(program);
    if (reason) return { ok: false, error: reason };
    const waits = await loadWaits();
    const current = waits[program.id];
    if (liveWait(current) && await showTab(current.tabId)) return { ok: true };
    const tab = await chrome.tabs.create({ url: program.openUrl, active: true });
    waits[program.id] = { status: 'waiting', tabId: tab.id, expiresAt: Date.now() + LOGIN_WAIT_MS };
    await saveWaits(waits);
    // A sign-in can finish without a page load this listens to; recheck while any wait is going.
    await chrome.alarms.create(LOGIN_WAIT_ALARM, { periodInMinutes: 0.5 });
    return { ok: true };
  });
  if (result.ok) resumeLogins().catch(() => {});
  return result;
}

// Ends the waits for a tab that was closed, for one program, or (no arguments) all of them.
export function cancelLogins({ tabId = null, programId = null } = {}) {
  return exclusive(async () => {
    const waits = await loadWaits();
    for (const [id, wait] of Object.entries(waits)) {
      if ((tabId == null || wait.tabId === tabId) && (programId == null || id === programId)) delete waits[id];
    }
    await saveWaits(waits);
  });
}

// Ends the waits that can no longer finish: the program switched off or its permission taken back.
export async function pruneLogins() {
  const waits = await loadWaits();
  for (const id of Object.keys(waits)) {
    const program = programById(id);
    if (!program || await blocker(program)) await cancelLogins({ programId: id });
  }
}

const reading = new Set(); // programs whose pages are being read after a sign-in
const probing = new Map(); // program -> sign-in probes running in its waiting tab
// Just under the half-minute check, so one probe or the next is always watching the page.
const PROBE_MS = 25 * 1000;

// Checks the waiting tabs (only `tabId`'s, when given): one that now shows the user signed in on
// its program's site starts the read. True when `tabId` is a waiting tab.
export async function resumeLogins(tabId = null) {
  const waits = await loadWaits();
  const mine = Object.entries(waits).filter(([, wait]) => tabId == null || wait.tabId === tabId);
  for (const [id, wait] of mine) {
    const program = programById(id);
    if (reading.has(id)) continue;
    if (!program || !liveWait(wait) || await blocker(program)) {
      await cancelLogins({ programId: id });
      continue;
    }
    const tab = await chrome.tabs.get(wait.tabId).catch(() => null);
    if (!tab) {
      await cancelLogins({ programId: id });
      continue;
    }
    if (tab.status !== 'complete' || programFor(tab.url)?.id !== id) continue;
    // The half-minute check leaves a page alone while a probe already watches it; a page load
    // starts a new one (the old one went with the old page).
    if (tabId == null && probing.get(id)) continue;
    probing.set(id, (probing.get(id) || 0) + 1);
    let signedIn = false;
    try {
      // The probe watches the page for PROBE_MS, so a sign-in that changes the page without
      // loading another (a sign-in panel) is seen within half a second, not at the next check.
      const { selector, text, attribute } = program.signedIn;
      const [probe] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, func: isSignedIn, args: [selector, PROBE_MS, text ?? null, attribute ?? null],
      }).catch(() => []);
      signedIn = Boolean(probe?.result);
    } finally {
      probing.set(id, probing.get(id) - 1);
    }
    if (!signedIn || reading.has(id)) continue;
    reading.add(id);
    try {
      await readAfterLogin(program, wait);
    } finally {
      reading.delete(id);
    }
  }
  return mine.length > 0;
}

// The user says they are signed in (in another tab, say): read now, without waiting for the
// wait's own tab to show it.
export async function readLoginNow(programId) {
  const program = programById(programId);
  const wait = (await loadWaits())[programId];
  if (!program || !liveWait(wait) || reading.has(programId)) return { ok: false, error: '没有在等这个网站的登录。' };
  reading.add(programId);
  try {
    await readAfterLogin(program, wait);
  } finally {
    reading.delete(programId);
  }
  return { ok: true };
}

async function readAfterLogin(program, wait) {
  const started = await exclusive(async () => {
    const waits = await loadWaits();
    if (!sameWait(wait, waits[program.id])) return false;
    waits[program.id] = { ...waits[program.id], status: 'reading' };
    await saveWaits(waits);
    return true;
  });
  if (!started) return;
  const res = await readAccountPages(program, 'login-resume');
  const summary = programSummary(program, res);
  // The result goes to the popup only (the last result box), not to a notification: the user is
  // the one who just signed in, and the popup tells them when they look.
  await exclusive(async () => {
    const waits = await loadWaits();
    if (!sameWait(wait, waits[program.id])) return;
    delete waits[program.id];
    await saveWaits(waits);
    await saveResumedResult(summary, program);
  });
}
