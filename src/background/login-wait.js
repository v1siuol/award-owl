// Signing in again: when a site's sign-in has expired, the user asks AwardOwl to sign in (a
// notification, a button). It opens the site in a tab, waits up to 10 minutes for that tab to show
// the user signed in, then reads the program's account pages itself, as one-click would. The
// result shows in the popup; no notification.
//
// A program that reads the sign-in tab itself (programs.js signInTab: Chase) reads that very tab
// once it shows one of its pages, in place of opening its pages in a tab of its own: the user's
// tab is in front, done loading, and signed in. Its "我已登录" reads the tab in front at once and
// answers how that went. A check every half minute that keeps finding the page without data stops
// re-reading it after MAX_MISSES; a page load still reads.
//
// A card's sign-in waits for its own account (expect, an account key), when the site is signed in
// to another one of the user's accounts: the user signs out of that one and in to this one. So the
// wait first has to see the site signed out (sawSignedOut: the page shows itself signed out, or,
// for a program that reads the sign-in tab, the tab leaves its site), then reads once it is signed
// in again; a read that got another account still (saved, it is real data) goes back to waiting.
// A sign-in to add another account (another: "登录另一个账户") waits the same way for any account
// but the one signed in when it began (from): one stored, or one new to AwardOwl, which the read adds.
//
// A permission prompt can close the popup before it hears the answer, so the popup "arms" the
// sign-in it was starting, and granting the permission starts it here (as with one-click).

import { programSummary, recordFound } from '../lib/capture-policy.js';
import { LOGIN_WAIT_ALARM, LOGIN_WAIT_KEY, LOGIN_WAIT_MS, liveWait } from '../lib/login-wait.js';
import { memberText } from '../lib/mask.js';
import { keyEnding } from '../lib/member-suffix.js';
import { programById, programFor } from '../lib/programs.js';
import { readWanted, sameAccount, waitTarget } from '../lib/signed-in.js';
import { isSignedIn } from '../page/read-page.js';
import { captureCurrentPage, outlineFields, readAccountPages } from './capture.js';
import { logEvent } from './debug.js';
import { showTab } from './tabs.js';
import { notifyLoginFailed } from './notify.js';
import { exclusive, hasHostPermission, loadState, readBlocker, saveResumedResult, updateAuto } from './state.js';
import { listText, sentences, t } from '../lib/i18n.js';

export { LOGIN_WAIT_ALARM };
const ARM_KEY = 'loginArmedAt';
const ARM_FOR_MS = 2 * 60 * 1000;
const READ_NOW_MS = 75 * 1000;
const MAX_MISSES = 3;

const loadWaits = async () => (await chrome.storage.session.get(LOGIN_WAIT_KEY))[LOGIN_WAIT_KEY] || {};
async function saveWaits(waits) {
  if (Object.keys(waits).length) await chrome.storage.session.set({ [LOGIN_WAIT_KEY]: waits });
  else {
    await chrome.storage.session.remove(LOGIN_WAIT_KEY);
    await chrome.alarms.clear(LOGIN_WAIT_ALARM);
  }
}
const sameWait = (a, b) => a?.tabId === b?.tabId && a?.expiresAt === b?.expiresAt;
const stillWaiting = async (programId, wait) => sameWait(wait, (await loadWaits())[programId]);
const targeted = (wait) => Boolean(wait?.expect || wait?.another);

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
// above); neither for whoever signs in. A program that reads the sign-in tab waits on the tab in
// front when it already shows one of its pages; currentPage: read that tab now and answer with how
// that went (a wait going on keeps what it waits for), instead of waiting.
export async function startLogin(programId, currentPage = false, expect = null, another = false) {
  await disarmLogin();
  const program = programById(programId);
  if (!program) return { ok: false, error: t('不支持这个网站。') };
  const inTab = program.signInTab;
  const result = await exclusive(async () => {
    const reason = await readBlocker(program);
    if (reason) return { ok: false, error: reason };
    const waits = await loadWaits();
    const current = waits[program.id];
    // Signed out, or already signed in as that account: no sign-out to wait for (waitTarget).
    // Reading the page in front is a read for the account a wait going on expects.
    const going = inTab && currentPage && !expect && !another && liveWait(current);
    const target = going && current.another
      ? { another: true, from: current.from || [], sawSignedOut: true }
      : waitTarget(await loadState(), program.id, going ? current.expect ?? null : expect, another);
    const expecting = currentPage && targeted(target) ? { ...target, sawSignedOut: true } : target;
    if (!currentPage && liveWait(current) && await showTab(current.tabId)) {
      // The same tab now waits for this card's account (or another one). One for anyone keeps what it waits for.
      if (targeted(expecting) && !sameTarget(expecting, current) && current.status === 'waiting') {
        const { expect: _, another: __, from: ___, sawSignedOut: ____, readAs: _____, ...rest } = current;
        waits[program.id] = { ...rest, ...expecting };
        await saveWaits(waits);
        logEvent('login.wait', { program: program.id, phase: 'retargeted', targetedAccount: Boolean(expecting.expect), targetedAnother: Boolean(expecting.another) });
      }
      return { ok: true };
    }
    let [tab] = inTab ? await chrome.tabs.query({ active: true, lastFocusedWindow: true }) : [];
    if (!inTab?.page(tab?.url)) {
      if (currentPage && inTab) return { ok: false, error: inTab.wrongPage };
      // The program's own address, so the site can bring the user back to it after signing in.
      tab = await chrome.tabs.create({ url: program.openUrl, active: true });
    }
    const wait = { status: 'waiting', tabId: tab.id, expiresAt: Date.now() + LOGIN_WAIT_MS, ...expecting };
    waits[program.id] = wait;
    await saveWaits(waits);
    logEvent('login.wait', { program: program.id, phase: 'started', targetedAccount: Boolean(expecting.expect), targetedAnother: Boolean(expecting.another) });
    // A sign-in can finish without a page load this listens to (a list filling in, a sign-in
    // panel); recheck while any wait is going.
    await chrome.alarms.create(LOGIN_WAIT_ALARM, { periodInMinutes: 0.5 });
    return { ok: true, wait };
  });
  if (!result.ok) return result;
  if (currentPage && inTab) return readTabNow(program, result.wait);
  resumeLogins().catch(() => {});
  return { ok: true };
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
    if (!program || await readBlocker(program)) await cancelLogins({ programId: id, reason: 'blocked' });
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

// Changes a wait still going (the same one: same tab and deadline). patch: the fields, or a
// function of the wait as stored that gives them.
const patchWait = (programId, wait, patch) => exclusive(async () => {
  const waits = await loadWaits();
  if (!sameWait(wait, waits[programId])) return;
  const fields = typeof patch === 'function' ? patch(waits[programId]) : patch;
  waits[programId] = { ...waits[programId], ...fields };
  await saveWaits(waits);
  if (fields.readAs) logEvent('login.wait', { program: programId, phase: 'other-account' });
  if (fields.sawSignedOut) logEvent('login.wait', { program: programId, phase: 'signed-out' });
});

// Checks the waiting tabs (only `tabId`'s, when given): one that now shows the user signed in on
// its program's site starts the read. True when `tabId` is a waiting tab.
export async function resumeLogins(tabId = null) {
  const waits = await loadWaits();
  const mine = Object.entries(waits).filter(([, wait]) => tabId == null || wait.tabId === tabId);
  for (const [id, wait] of mine) {
    const program = programById(id);
    if (reading.has(id) || tabReads.has(id)) continue;
    if (!program || !liveWait(wait) || await readBlocker(program)) {
      await cancelLogins({ programId: id, reason: program && !liveWait(wait) ? 'expired' : 'blocked' });
      continue;
    }
    const tab = await chrome.tabs.get(wait.tabId).catch(() => null);
    if (!tab) {
      await cancelLogins({ programId: id, reason: 'tab-closed' });
      continue;
    }
    if (program.signInTab) {
      // The half-minute check gives up on a page it kept finding without data: reading it again
      // every 30 seconds would only repeat that.
      if (tabId != null || (wait.misses || 0) < MAX_MISSES) await readWaitTab(program, wait).catch(() => null);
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
      if (targeted(wait) && !wait.sawSignedOut) {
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

// A waiting tab moved to `url`. For a program that reads the sign-in tab, leaving its site (Chase
// signs in on another host) is the sign-out a wait for another account waits for first.
export async function noteTabLeft(tabId, url) {
  const waits = await loadWaits(); // every tab's page load comes here while a wait goes on: look before taking the lock
  for (const [id, wait] of Object.entries(waits)) {
    const site = programById(id)?.signInTab?.site;
    if (!site || wait.tabId !== tabId || !liveWait(wait) || !targeted(wait) || wait.sawSignedOut || site(url)) continue;
    await patchWait(id, wait, { sawSignedOut: true, misses: 0 });
  }
}

// The user says they are signed in (in another tab, say): read now, without waiting for the
// wait's own tab to show it. A program that reads the sign-in tab reads the tab in front.
export async function readLoginNow(programId) {
  const program = programById(programId);
  if (program?.signInTab) return startLogin(programId, true);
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

// Signed in to add another account, and the accounts the read got are new to AwardOwl: what the
// result box says was added. A program that reads the sign-in tab adds one sign-in's cards.
function addedText(program, keys) {
  if (!program.signInTab) return t('已添加账户 {who}', { who: listText(keys.map((key) => memberText(keyEnding(key)))) });
  const member = memberText(keyEnding(keys[0]));
  const cards = keys.length > 1 ? t('{member} 等 {n} 张卡', { member, n: keys.length }) : member;
  return t('已添加 {name} 账号（{cards}）', { name: program.signInTab.name, cards });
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
  const added = wait.another ? (res.created || []).filter((key) => res.accounts?.includes(key)) : [];
  const changes = added.length ? [addedText(program, added), ...res.changes] : res.changes;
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

// --- Reading the sign-in tab itself (programs.js signInTab) ----------------------------------

const tabReads = new Map(); // program -> { wait, promise }: the read of its waiting tab going on

// Reads the waiting tab, one read at a time per program (see readTab).
function readWaitTab(program, wait) {
  const run = readTab(program, wait);
  const promise = run.catch(() => null);
  tabReads.set(program.id, { wait, promise });
  promise.finally(() => {
    if (tabReads.get(program.id)?.promise === promise) tabReads.delete(program.id);
  });
  return run;
}

// Reads the waiting tab if it is on one of the program's sign-in pages: the capture's result, or
// null when there was nothing to read yet (the tab still loading or on another page, or gone). A
// wait that was cancelled or replaced meanwhile is not read at all. A read that found no data is
// counted in the wait (`misses`).
async function readTab(program, wait) {
  if (wait?.status !== 'waiting' || !liveWait(wait)) return null;
  if (!(await stillWaiting(program.id, wait))) return { ok: false, reason: 'cancelled' };
  const { page } = program.signInTab;
  const tab = await chrome.tabs.get(wait.tabId).catch(() => null);
  if (!tab) {
    await cancelLogins({ tabId: wait.tabId, reason: 'tab-closed' });
    return null;
  }
  if (tab.status !== 'complete' || !page(tab.url)) return null;
  // Still signed in as the other account: nothing to read until it signs out.
  if (targeted(wait) && !wait.sawSignedOut) return null;
  const canSave = async () => liveWait(wait) && await stillWaiting(program.id, wait) &&
    await hasHostPermission(program.origins) && page((await chrome.tabs.get(tab.id).catch(() => null))?.url);
  const result = await captureCurrentPage(tab.id, 'login-resume', { expectedProgram: program.id, canSave, another: Boolean(wait.another) });
  // The other reads log their pages as part of a run; this one stands alone.
  logEvent('page', { program: program.id, page: program.pages[0].page, source: 'login-resume', ok: Boolean(result.ok), reason: result.reason,
    found: recordFound(result.record), checks: result.diagnostics?.checks, anchors: result.diagnostics?.anchors,
    follow: result.follow?.pages.length, created: result.created?.length || undefined, ...outlineFields(result.outline) });
  if (!result.ok && result.reason !== 'cancelled') await patchWait(program.id, wait, (current) => ({ misses: (current.misses || 0) + 1 }));
  const { name } = program.signInTab;
  // Another of the user's sign-ins: saved; the wait goes on, for a sign-out first.
  if (result.ok && !readWanted(result.accounts || [], wait)) {
    const readAs = result.accounts?.[0] ?? null;
    await patchWait(program.id, wait, { sawSignedOut: false, readAs, misses: 0 });
    const which = readAs ? t('（{member} 等）', { member: memberText(keyEnding(readAs)) }) : '';
    return { ...result, ok: false, otherAccount: true, reason: 'other-account',
      error: wait.another
        ? t('读到的还是原来登录的 {name} 账号{which}，已更新它的卡片。要添加另一个账号，在 {name} 官网退出后换个账号登录，会自动读取。', { name, which })
        : t('读到的是另一个 {name} 账号{which}，已保存到它的卡片。在 {name} 官网退出、换成要更新的账号登录后会自动读取。', { name, which }) };
  }
  if (!result.ok) return result;
  // Pages picked from this one (programs.js followUp: a Freedom card's own home) are read in a
  // background tab; the sign-in tab stays as the user has it.
  const more = result.follow
    ? await readAccountPages(program, 'login-resume', undefined, { another: Boolean(wait.another), follow: result.follow }).catch(() => null)
    : null;
  const changes = [...result.changes, ...(more?.changes || [])];
  const finishedAt = new Date().toISOString();
  await updateAuto(program.id, { lastAttemptAt: finishedAt, lastSuccessAt: finishedAt, lastResult: 'ok', lastBlockedPage: null, lastTimeout: null });
  await exclusive(async () => {
    const waits = await loadWaits();
    if (!sameWait(wait, waits[program.id])) return;
    // Signed in to add another sign-in, and every card read is new: that sign-in was added.
    if (wait.another && result.created?.length && result.accounts?.every((key) => result.created.includes(key))) {
      changes.unshift(addedText(program, result.created));
    }
    const steps = [{ page: program.pages[0].page, ok: true, warnings: result.record.warnings || [] }];
    await saveResumedResult(programSummary(program, { result: 'ok', steps, changes }), program, name);
    logEvent('login.wait', { program: program.id, phase: 'ended', reason: 'read', changes: changes.length });
    delete waits[program.id];
    await saveWaits(waits);
  });
  return result;
}

// "我已登录" for a program that reads the sign-in tab: the read of the tab in front, answered
// within READ_NOW_MS whatever happens (the user is watching the popup; the read itself stops at its
// own deadline). A read of the waiting tab already going comes first, and may be this very tab's.
async function readTabNow(program, wait) {
  const startedAt = Date.now();
  logEvent('run.start', { program: program.id, source: 'read-now' });
  const readNow = async () => {
    for (;;) {
      const going = tabReads.get(program.id);
      if (going && sameWait(going.wait, wait)) return going.promise;
      if (!going) return readWaitTab(program, wait);
      await going.promise;
    }
  };
  // The wait is cleared once the read answers, so no timer outlives the request.
  let late;
  const read = await Promise.race([readNow(), new Promise((resolve) => { late = setTimeout(() => resolve('late'), READ_NOW_MS); })])
    .finally(() => clearTimeout(late));
  const cancelled = !read?.ok && !(await stillWaiting(program.id, wait));
  logEvent('run.end', { program: program.id, ms: Date.now() - startedAt,
    result: cancelled ? 'cancelled' : read === 'late' ? 'timeout' : read?.ok ? 'ok' : read?.reason || 'not-ready' });
  if (cancelled) return { ok: false, cancelled: true, error: t('已取消等待。') };
  if (read === 'late') {
    return { ok: false, error: t('读取超过 1 分钟还没完成。请刷新 {name} 页面再试；还是不行的话，请在「设置 › 诊断信息」复制调试日志发给开发者。',
      { name: program.signInTab.name }) };
  }
  if (read?.otherAccount) return { ok: false, error: read.error };
  if (read?.ok) return { ok: true };
  const why = read ? read.error || t('这一页没读到可用积分。') : t('页面还在加载，稍等再点一次。');
  return { ok: false, error: read ? sentences([why, t('如果这一页明明显示了可用积分，请在「设置 › 诊断信息」复制调试日志发给开发者。')]) : why };
}
