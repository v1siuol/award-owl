// A Chase login continues only the capture the user requested, in the tab they opened for it.
//
// A group card's sign-in waits for its own Chase sign-in (expect: one of its card keys) when Chase
// is signed in as another of the user's: as in login-wait.js, first the sign-out (the tab leaves the
// rewards site: Chase signs in on another host), then the read; a read that got the other sign-in's
// cards (saved: real data) goes back to waiting. A sign-in to add another Chase sign-in (another)
// waits the same way for any but the one signed in when it began: one stored, or one new to
// AwardOwl, which the read adds (login-wait.js).
import { CHASE, CHASE_LOGIN_ALARM, CHASE_LOGIN_KEY, isChaseAccountPage, isChaseRewardsUrl } from '../lib/chase.js';
import { memberText } from '../lib/mask.js';
import { readWanted, waitTarget } from '../lib/signed-in.js';
import { canSyncProgram, programById } from '../lib/programs.js';
import { programSummary, recordFound } from '../lib/capture-policy.js';
import { captureCurrentPage, outlineFields, readAccountPages } from './capture.js';
import { showTab } from './tabs.js';
import { logEvent } from './debug.js';
import { exclusive, hasHostPermission, loadSettings, loadState, saveResumedResult, updateAuto } from './state.js';
import { sentences, t } from '../lib/i18n.js';

export { CHASE_LOGIN_ALARM };
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const READ_NOW_MS = 75 * 1000;
const MAX_MISSES = 3;
const loginState = async () => (await chrome.storage.session.get(CHASE_LOGIN_KEY))[CHASE_LOGIN_KEY];
const valid = (pending) => pending?.status === 'waiting' && pending.expiresAt > Date.now();
const sameAttempt = (pending, current) => current?.tabId === pending.tabId && current.expiresAt === pending.expiresAt;
// Why Chase can't be read now, in the user's words, or null when it can.
async function blocker() {
  if (!canSyncProgram(await loadSettings(), CHASE.id)) return t('请先在「设置 › 网站」开启 {name}。', { name: CHASE.name });
  if (!(await hasHostPermission(CHASE.origins))) return t('请授予读取 ultimaterewardspoints.chase.com 的权限。');
  return null;
}
const eligible = async () => (await blocker()) == null;

// Started through login-wait.js's startLogin, which also handles a permission prompt closing the popup.
// currentPage: read the Chase page in front now (the user signed in in a tab of their own) and
// answer with how that went, instead of waiting for the page to show the balance.
export async function startChaseLogin(currentPage = false, expect = null, another = false) {
  const result = await exclusive(async () => {
    const reason = await blocker();
    if (reason) return { ok: false, error: reason };
    const current = await loginState();
    // Signed out, or already signed in as that sign-in: no sign-out to wait for (waitTarget).
    // "读取当前页" reads now, for the sign-in a wait going on expects.
    const going = currentPage && !expect && !another && valid(current);
    const target = going && current.another
      ? { another: true, from: current.from || [], sawSignedOut: true }
      : waitTarget(await loadState(), CHASE.id, going ? current.expect ?? null : expect, another);
    const expecting = target.expect || target.another ? { ...target, sawSignedOut: currentPage || target.sawSignedOut } : {};
    if (!currentPage && valid(current) && await showTab(current.tabId)) {
      // The same tab now waits for this card's sign-in (or another one). One for anyone keeps what it waits for.
      if ((expecting.expect || expecting.another) && (current.expect !== expecting.expect || Boolean(current.another) !== Boolean(expecting.another))) {
        const { expect: _, another: __, from: ___, sawSignedOut: ____, readAs: _____, ...rest } = current;
        await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: { ...rest, ...expecting } });
        logEvent('login.wait', { program: CHASE.id, phase: 'retargeted', targetedAccount: Boolean(target.expect), targetedAnother: Boolean(target.another) });
      }
      return { ok: true };
    }
    let [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!isChaseAccountPage(tab?.url)) {
      if (currentPage) return { ok: false, error: t('请先切到 Chase Ultimate Rewards 的账户列表或积分首页。') };
      // Start at the official rewards address so Chase can return the user here after signing in.
      tab = await chrome.tabs.create({ url: CHASE.selectorUrl, active: true });
    }
    const pending = { status: 'waiting', tabId: tab.id, expiresAt: Date.now() + LOGIN_WINDOW_MS, ...expecting };
    await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: pending });
    logEvent('login.wait', { program: CHASE.id, phase: 'started', targetedAccount: Boolean(target.expect), targetedAnother: Boolean(target.another) });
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
  // The wait is cleared once the read answers, so no timer outlives the request.
  let late;
  const read = await Promise.race([readNow(), new Promise((resolve) => { late = setTimeout(() => resolve('late'), READ_NOW_MS); })])
    .finally(() => clearTimeout(late));
  const cancelled = !read?.ok && !sameAttempt(result.pending, await loginState());
  logEvent('run.end', { program: CHASE.id, ms: Date.now() - startedAt,
    result: cancelled ? 'cancelled' : read === 'late' ? 'timeout' : read?.ok ? 'ok' : read?.reason || 'not-ready' });
  if (cancelled) return { ok: false, cancelled: true, error: t('已取消等待。') };
  if (read === 'late') {
    return { ok: false, error: t('读取超过 1 分钟还没完成。请刷新 Chase 页面再试；还是不行的话，请在「设置 › 诊断信息」复制调试日志发给开发者。') };
  }
  if (read?.otherAccount) return { ok: false, error: read.error };
  if (read?.ok) return { ok: true };
  const why = read ? read.error || t('这一页没读到可用积分。') : t('页面还在加载，稍等再点一次。');
  return { ok: false, error: read ? sentences([why, t('如果这一页明明显示了可用积分，请在「设置 › 诊断信息」复制调试日志和当前页面结构发给开发者。')]) : why };
}

// tabId: only the wait in that tab (it was closed); without one the user called the wait off.
export async function cancelChaseLogin(tabId) {
  const mine = (pending) => tabId == null || pending?.tabId === tabId;
  if (!mine(await loginState())) return;
  await exclusive(async () => {
    const pending = await loginState();
    if (!mine(pending)) return;
    await chrome.storage.session.remove(CHASE_LOGIN_KEY);
    await chrome.alarms.clear(CHASE_LOGIN_ALARM);
    if (pending?.status === 'waiting') logEvent('login.wait', { program: CHASE.id, phase: 'ended', reason: tabId == null ? 'cancelled' : 'tab-closed' });
  });
}

// The waiting tab left the rewards site (to Chase's sign-in, on another host): a wait for another
// sign-in has seen the sign-out.
export async function noteChaseLeft(tabId, url) {
  if (isChaseRewardsUrl(url)) return;
  const waiting = await loginState(); // every tab's page load comes here while a wait goes on: look before taking the lock
  const targeted = (wait) => Boolean(wait?.expect || wait?.another);
  if (waiting?.tabId !== tabId || !targeted(waiting) || waiting.sawSignedOut) return;
  await exclusive(async () => {
    const pending = await loginState();
    if (!valid(pending) || pending.tabId !== tabId || !targeted(pending) || pending.sawSignedOut) return;
    await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: { ...pending, sawSignedOut: true, misses: 0 } });
    logEvent('login.wait', { program: CHASE.id, phase: 'signed-out' });
  });
}

// New Chase cards by their keys ("chase:0075-2"), in words: "尾号 0075 等 3 张卡".
function chaseCardsText(keys) {
  const ending = keys[0].split(':')[1]?.split('-')[0];
  return keys.length > 1 ? t('{member} 等 {n} 张卡', { member: memberText(ending), n: keys.length }) : memberText(ending);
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
        logEvent('login.wait', { program: CHASE.id, phase: 'ended', reason: status ? 'expired' : 'blocked' });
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
    // Still signed in as the other sign-in: nothing to read until it signs out.
    if ((pending.expect || pending.another) && !pending.sawSignedOut) return null;
    const canSave = async () => valid(pending) && sameAttempt(pending, await loginState()) &&
      await hasHostPermission(CHASE.origins) && isChaseAccountPage((await chrome.tabs.get(tab.id).catch(() => null))?.url);
    const result = await captureCurrentPage(tab.id, 'login-resume', { expectedProgram: CHASE.id, canSave, another: Boolean(pending.another) });
    // The other reads log their pages as part of a run; this one stands alone.
    logEvent('page', { program: CHASE.id, page: 'overview', source: 'login-resume', ok: Boolean(result.ok), reason: result.reason,
      found: recordFound(result.record), checks: result.diagnostics?.checks, anchors: result.diagnostics?.anchors,
      follow: result.follow?.pages.length, created: result.created?.length || undefined, ...outlineFields(result.outline) });
    if (!result.ok && result.reason !== 'cancelled') {
      await exclusive(async () => {
        const current = await loginState();
        if (sameAttempt(pending, current)) await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: { ...current, misses: (current.misses || 0) + 1 } });
      });
    }
    // The other sign-in's cards: saved; the wait goes on, for a sign-out first.
    if (result.ok && !readWanted(result.accounts || [], pending)) {
      await exclusive(async () => {
        const current = await loginState();
        if (sameAttempt(pending, current)) {
          await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: { ...current, sawSignedOut: false, readAs: result.accounts?.[0] ?? null, misses: 0 } });
          logEvent('login.wait', { program: CHASE.id, phase: 'other-account' });
        }
      });
      const ending = result.accounts?.[0]?.split(':')[1]?.split('-')[0];
      const which = ending ? t('（{member} 等）', { member: memberText(ending) }) : '';
      return { ...result, ok: false, otherAccount: true, reason: 'other-account',
        error: pending.another
          ? t('读到的还是原来登录的 Chase 账号{which}，已更新它的卡片。要添加另一个账号，在 Chase 官网退出后换个账号登录，会自动读取。', { which })
          : t('读到的是另一个 Chase 账号{which}，已保存到它的卡片。在 Chase 官网退出、换成要更新的账号登录后会自动读取。', { which }) };
    }
    if (result.ok) {
      const program = programById(CHASE.id);
      // A Freedom Flex or Freedom shows its quarterly progress only on its own home: read that in a background
      // tab, and go back to the card that was chosen (programs.js followUp). The sign-in tab stays.
      const more = result.follow
        ? await readAccountPages(program, 'login-resume', undefined, { another: Boolean(pending.another), follow: result.follow })
          .catch(() => null)
        : null;
      const changes = [...result.changes, ...(more?.changes || [])];
      const finishedAt = new Date().toISOString();
      await updateAuto(CHASE.id, {
        lastAttemptAt: finishedAt, lastSuccessAt: finishedAt, lastResult: 'ok', lastBlockedPage: null, lastTimeout: null,
      });
      await exclusive(async () => {
        if (!sameAttempt(pending, await loginState())) return;
        const warnings = result.record.warnings || [];
        // Signed in to add another Chase sign-in, and every card read is new: that sign-in was added.
        if (pending.another && result.created?.length && result.accounts?.every((key) => result.created.includes(key))) {
          changes.unshift(t('已添加 Chase 账号（{cards}）', { cards: chaseCardsText(result.created) }));
        }
        const steps = [{ page: 'overview', ok: true, warnings }];
        const summary = programSummary(program, { result: 'ok', steps, changes });
        await saveResumedResult(summary, program, 'Chase');
        logEvent('login.wait', { program: CHASE.id, phase: 'ended', reason: 'read', changes: changes.length });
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
