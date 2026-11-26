// Signing in again: when a site's sign-in has expired, the user asks AwardOwl to sign in (a
// notification, a button). It opens the site in a tab, waits up to 10 minutes for that tab to show
// the user signed in, then reads the program's account pages itself, as one-click would. The
// result shows in the popup; no notification.
// Chase keeps its own flow (chase-login.js): its balance is read in the very tab the user signed in.
//
// A card's sign-in waits for its own account (expect, an account key), when the site is signed in
// to another one of the user's accounts: the user signs out of that one and in to this one. So the
// wait first has to see the site signed out (sawSignedOut), then reads once it is signed in again;
// a read that got another account still (saved, it is real data) goes back to waiting.
// A sign-in to add another account (another: "登录另一个账户") waits the same way for any account
// but the one signed in when it began (from): one stored, or one new to AwardOwl, which the read adds.
//
// A permission prompt can close the popup before it hears the answer, so the popup "arms" the
// sign-in it was starting, and granting the permission starts it here (as with one-click).

import { programSummary } from '../lib/capture-policy.js';
import { CHASE } from '../lib/chase.js';
import { LOGIN_WAIT_ALARM, LOGIN_WAIT_KEY, LOGIN_WAIT_MS, liveWait } from '../lib/login-wait.js';
import { memberText } from '../lib/mask.js';
import { canSyncProgram, programById, programFor } from '../lib/programs.js';
import { readWanted, sameAccount, waitTarget } from '../lib/signed-in.js';
import { isSignedIn } from '../page/read-page.js';
import { readAccountPages } from './capture.js';
import { startChaseLogin } from './chase-login.js';
import { logEvent } from './debug.js';
import { showTab } from './tabs.js';
import { notifyLoginFailed } from './notify.js';
import { exclusive, hasHostPermission, loadSettings, loadState, saveResumedResult } from './state.js';
import { listText, t } from '../lib/i18n.js';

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
  if (!canSyncProgram(await loadSettings(), program.id)) return t('请先在「设置 › 网站」开启 {name}。', { name: program.name });
  if (!(await hasHostPermission(program.origins))) return t('请授予读取 {site} 的权限。', { site: program.site });
  return null;
}

// --- Arming before a permission prompt ------------------------------------------------------

export const armLogin = (programId, currentPage = false, expect = null, another = false) =>
  chrome.storage.session.set({ [ARM_KEY]: { at: Date.now(), programId, currentPage: currentPage === true, expect, another: another === true } });
export const disarmLogin = () => chrome.storage.session.remove(ARM_KEY);

export async function onLoginPermissionAdded(added) {
  const { [ARM_KEY]: armed } = await chrome.storage.session.get(ARM_KEY);
  const program = programById(armed?.programId);
  if (!program || !armed.at || Date.now() - armed.at >= ARM_FOR_MS) return;
  if (!added.origins?.some((origin) => program.origins.includes(origin))) return;
  // A popup that stayed open sends the same request; whichever comes second finds it going.
  const result = await startLogin(program.id, armed.currentPage, armed.expect ?? null, armed.another === true);
  if (!result.ok) notifyLoginFailed(program, result.error);
}

// --- The wait --------------------------------------------------------------------------------

const sameTarget = (a, b) => (a.expect ? sameAccount(a.expect, b.expect) : !b.expect && Boolean(a.another) === Boolean(b.another));

// Opens the program's site for the user to sign in, or brings back the tab already waiting.
// expect: the account key a card wants; another: any account but the one signed in now (see
// above); neither for whoever signs in.
export async function startLogin(programId, currentPage = false, expect = null, another = false) {
  await disarmLogin();
  const program = programById(programId);
  if (!program) return { ok: false, error: t('不支持这个网站。') };
  if (program.id === CHASE.id) return startChaseLogin(currentPage, expect, another);
  const result = await exclusive(async () => {
    const reason = await blocker(program);
    if (reason) return { ok: false, error: reason };
    const waits = await loadWaits();
    const current = waits[program.id];
    const expecting = waitTarget(await loadState(), program.id, expect, another);
    if (liveWait(current) && await showTab(current.tabId)) {
      // The same tab now waits for this card's account (or another one). One for anyone keeps what it waits for.
      if ((expecting.expect || expecting.another) && !sameTarget(expecting, current) && current.status === 'waiting') {
        const { expect: _, another: __, from: ___, sawSignedOut: ____, readAs: _____, ...rest } = current;
        waits[program.id] = { ...rest, ...expecting };
        await saveWaits(waits);
        logEvent('login.wait', { program: program.id, phase: 'retargeted', targetedAccount: Boolean(expecting.expect), targetedAnother: Boolean(expecting.another) });
      }
      return { ok: true };
    }
    const tab = await chrome.tabs.create({ url: program.openUrl, active: true });
    waits[program.id] = { status: 'waiting', tabId: tab.id, expiresAt: Date.now() + LOGIN_WAIT_MS, ...expecting };
    await saveWaits(waits);
    logEvent('login.wait', { program: program.id, phase: 'started', targetedAccount: Boolean(expecting.expect), targetedAnother: Boolean(expecting.another) });
    // A sign-in can finish without a page load this listens to; recheck while any wait is going.
    await chrome.alarms.create(LOGIN_WAIT_ALARM, { periodInMinutes: 0.5 });
    return { ok: true };
  });
  if (result.ok) resumeLogins().catch(() => {});
  return result;
}

// Ends the waits for a tab that was closed, for one program, or (no arguments) all of them.
// reason: why, for the debug log (login.wait ended).
export function cancelLogins({ tabId = null, programId = null, reason = 'cancelled' } = {}) {
  return exclusive(async () => {
    const waits = await loadWaits();
    for (const [id, wait] of Object.entries(waits)) {
      if ((tabId == null || wait.tabId === tabId) && (programId == null || id === programId)) {
        delete waits[id];
        logEvent('login.wait', { program: id, phase: 'ended', reason });
      }
    }
    await saveWaits(waits);
  });
}

// Ends the waits that can no longer finish: the program switched off or its permission taken back.
export async function pruneLogins() {
  const waits = await loadWaits();
  for (const id of Object.keys(waits)) {
    const program = programById(id);
    if (!program || await blocker(program)) await cancelLogins({ programId: id, reason: 'blocked' });
  }
}

const reading = new Set(); // programs whose pages are being read after a sign-in
const probing = new Map(); // program -> sign-in probes running in its waiting tab
// Just under the half-minute check, so one probe or the next is always watching the page.
const PROBE_MS = 25 * 1000;
// A loaded page that shows no signed-in mark for this long is taken as signed out.
const SIGNED_OUT_MS = 4 * 1000;

// untilSignedOut: a page showing itself signed out (signedIn.signedOut) ends the probe at once; a
// probe watching for the sign-in itself keeps watching.
const probe = (tab, program, ms, untilSignedOut = false) => {
  const { selector, text, attribute, signedOut } = program.signedIn;
  return chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: isSignedIn, args: [selector, ms, text ?? null, attribute ?? null, untilSignedOut ? signedOut ?? null : null],
  }).then(([result]) => result?.result ?? null, () => null);
};

// Changes a wait still going (the same one: same tab and deadline).
const patchWait = (programId, wait, patch) => exclusive(async () => {
  const waits = await loadWaits();
  if (!sameWait(wait, waits[programId])) return;
  waits[programId] = { ...waits[programId], ...patch };
  await saveWaits(waits);
  if (patch.readAs) logEvent('login.wait', { program: programId, phase: 'other-account' });
  if (patch.sawSignedOut) logEvent('login.wait', { program: programId, phase: 'signed-out' });
});

// Checks the waiting tabs (only `tabId`'s, when given): one that now shows the user signed in on
// its program's site starts the read. True when `tabId` is a waiting tab.
export async function resumeLogins(tabId = null) {
  const waits = await loadWaits();
  const mine = Object.entries(waits).filter(([, wait]) => tabId == null || wait.tabId === tabId);
  for (const [id, wait] of mine) {
    const program = programById(id);
    if (reading.has(id)) continue;
    if (!program || !liveWait(wait) || await blocker(program)) {
      await cancelLogins({ programId: id, reason: program && !liveWait(wait) ? 'expired' : 'blocked' });
      continue;
    }
    const tab = await chrome.tabs.get(wait.tabId).catch(() => null);
    if (!tab) {
      await cancelLogins({ programId: id, reason: 'tab-closed' });
      continue;
    }
    if (tab.status !== 'complete' || programFor(tab.url)?.id !== id) continue;
    // The half-minute check leaves a page alone while a probe already watches it; a page load
    // starts a new one (the old one went with the old page).
    if (tabId == null && probing.get(id)) continue;
    probing.set(id, (probing.get(id) || 0) + 1);
    let signedIn = false;
    try {
      // Waiting for one account (or another one) while some account is signed in: first the
      // sign-out. Only a page that answered counts (one replaced by a page load says nothing).
      if ((wait.expect || wait.another) && !wait.sawSignedOut) {
        if (await probe(tab, program, SIGNED_OUT_MS, true) === false) await patchWait(id, wait, { sawSignedOut: true });
        continue;
      }
      // The probe watches the page for PROBE_MS, so a sign-in that changes the page without
      // loading another (a sign-in panel) is seen within half a second, not at the next check.
      signedIn = Boolean(await probe(tab, program, PROBE_MS));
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
  if (!program || !liveWait(wait) || reading.has(programId)) return { ok: false, error: t('没有在等这个网站的登录。') };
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
  const res = await readAccountPages(program, 'login-resume', undefined, { another: Boolean(wait.another) });
  // Another of the user's accounts is signed in still (for `another`: the one signed in before):
  // what was read is saved; the wait goes on, for a sign-out first, and the popup says whose
  // account it read.
  if (res.accounts?.length && !readWanted(res.accounts, wait)) {
    await patchWait(program.id, wait, { status: 'waiting', sawSignedOut: false, readAs: res.accounts[0] });
    return;
  }
  // Signed in to add another account, and it is new to AwardOwl: the result box says it was added.
  const added = wait.another ? (res.created || []).filter((key) => res.accounts?.includes(key)) : [];
  const changes = added.length ? [t('已添加账户 {who}', { who: listText(added.map((key) => memberText(key.split(':')[1]))) }), ...res.changes] : res.changes;
  const summary = programSummary(program, { ...res, changes });
  // The result goes to the popup only (the last result box), not to a notification: the user is
  // the one who just signed in, and the popup tells them when they look.
  await exclusive(async () => {
    const waits = await loadWaits();
    if (!sameWait(wait, waits[program.id])) return;
    delete waits[program.id];
    await saveWaits(waits);
    await saveResumedResult(summary, program);
    // The wait ends either way: a read that failed says why in its own run.end line.
    logEvent('login.wait', { program: program.id, phase: 'ended', reason: res.result === 'ok' ? 'read' : 'read-failed', changes: changes.length });
  });
}
