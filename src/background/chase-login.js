// A Chase login continues only the capture the user requested, in the tab they opened for it.
import { CHASE, CHASE_LOGIN_KEY, isChaseAccountPage } from '../lib/chase.js';
import { canSyncProgram } from '../lib/programs.js';
import { captureCurrentPage } from './capture.js';
import { notifyChaseCaptured, notifyChaseLoginFailed } from './notify.js';
import { exclusive, hasHostPermission, loadSettings, updateAuto } from './state.js';

export const CHASE_LOGIN_ALARM = 'chase-login';
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const loginState = async () => (await chrome.storage.session.get(CHASE_LOGIN_KEY))[CHASE_LOGIN_KEY];
const valid = (pending) => pending?.status === 'waiting' && pending.expiresAt > Date.now();
const sameAttempt = (pending, current) => current?.tabId === pending.tabId && current.expiresAt === pending.expiresAt;
// Why Chase can't be read now, in the user's words, or null when it can.
async function blocker() {
  if (!canSyncProgram(await loadSettings(), CHASE.id)) return `请先在「设置 › 网站」开启 ${CHASE.name}。`;
  if (!(await hasHostPermission(CHASE.origins))) return '请授予读取 ultimaterewardspoints.chase.com 的权限。';
  return null;
}
const eligible = async () => (await blocker()) == null;

// A permission prompt can close the popup before it hears the answer. So the popup "arms" the
// Chase login it was starting, and granting the permission starts it here (as with one-click).
const ARM_KEY = 'chaseLoginArmedAt';
const ARM_FOR_MS = 2 * 60 * 1000;
export const armChaseLogin = (currentPage) =>
  chrome.storage.session.set({ [ARM_KEY]: { at: Date.now(), currentPage: currentPage === true } });
export const disarmChaseLogin = () => chrome.storage.session.remove(ARM_KEY);

export async function onChasePermissionAdded(added) {
  if (!added.origins?.some((origin) => CHASE.origins.includes(origin))) return;
  const { [ARM_KEY]: armed } = await chrome.storage.session.get(ARM_KEY);
  if (!armed?.at || Date.now() - armed.at >= ARM_FOR_MS) return;
  // A popup that stayed open sends the same request; whichever comes second finds the login going.
  const result = await startChaseLogin(armed.currentPage);
  if (!result.ok) notifyChaseLoginFailed(result.error);
}

export async function startChaseLogin(currentPage = false) {
  await disarmChaseLogin();
  const result = await exclusive(async () => {
    const reason = await blocker();
    if (reason) return { ok: false, error: reason };
    if (!currentPage) {
      const pending = await loginState();
      if (valid(pending) && await chrome.tabs.update(pending.tabId, { active: true }).catch(() => null)) return { ok: true };
    }
    let [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!isChaseAccountPage(tab?.url)) {
      if (currentPage) return { ok: false, error: '请先切到 Chase Ultimate Rewards 的账户列表或积分首页。' };
      // Start at the official rewards address so Chase can return the user here after signing in.
      tab = await chrome.tabs.create({ url: CHASE.selectorUrl, active: true });
    }
    await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: { status: 'waiting', tabId: tab.id, expiresAt: Date.now() + LOGIN_WINDOW_MS } });
    // The list can fill in without a tab navigation. Recheck only this tab while the request is pending.
    await chrome.alarms.create(CHASE_LOGIN_ALARM, { periodInMinutes: 0.5 });
    return { ok: true };
  });
  if (result.ok) resumeChaseLogin().catch(() => {});
  return result;
}

export async function cancelChaseLogin(tabId) {
  if (tabId != null && (await loginState())?.tabId !== tabId) return;
  await exclusive(async () => {
    if (tabId != null && (await loginState())?.tabId !== tabId) return;
    await chrome.storage.session.remove(CHASE_LOGIN_KEY);
    await chrome.alarms.clear(CHASE_LOGIN_ALARM);
  });
}

let reading = false;
export async function resumeChaseLogin(tabId) {
  const pending = await loginState();
  if (tabId != null && pending?.tabId !== tabId) return false;
  if (reading) return true;
  reading = true;
  try {
    if (!valid(pending) || !(await eligible())) {
      await exclusive(async () => {
        const current = await loginState();
        if (pending?.status === 'waiting' && sameAttempt(pending, current)) {
          const status = valid(pending) ? null : { status: 'expired' };
          await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: status });
        }
        if (!valid(await loginState())) await chrome.alarms.clear(CHASE_LOGIN_ALARM);
      });
      return false;
    }
    const tab = await chrome.tabs.get(pending.tabId).catch(() => null);
    if (!tab) {
      await cancelChaseLogin(pending.tabId);
      return true;
    }
    if (tab.status !== 'complete' || !isChaseAccountPage(tab.url)) return true;
    const canSave = async () => valid(pending) && sameAttempt(pending, await loginState()) &&
      await hasHostPermission(CHASE.origins) && isChaseAccountPage((await chrome.tabs.get(tab.id).catch(() => null))?.url);
    const result = await captureCurrentPage(tab.id, 'login-resume', { expectedProgram: CHASE.id, canSave });
    if (result.ok) {
      const finishedAt = new Date().toISOString();
      await updateAuto(CHASE.id, { lastAttemptAt: finishedAt, lastSuccessAt: finishedAt, lastResult: 'ok', lastBlockedPage: null, lastTimeout: null });
      await exclusive(async () => {
        if (!sameAttempt(pending, await loginState())) return;
        const { lastOneClick } = await chrome.storage.session.get('lastOneClick');
        const recent = Date.now() - Date.parse(lastOneClick?.finishedAt) < LOGIN_WINDOW_MS;
        const results = recent ? (lastOneClick.results || []).filter((item) => item.programId !== CHASE.id) : [];
        const warnings = result.record.warnings || [];
        results.unshift({ programId: CHASE.id, programName: CHASE.name, ok: true, result: 'ok', text: 'Chase 可用积分已更新。',
          changes: result.changes, steps: warnings.length ? [{ page: 'overview', ok: true, warnings }] : [] });
        await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: null, lastOneClick: { ok: true, results, finishedAt, resumedLogin: true } });
        await chrome.alarms.clear(CHASE_LOGIN_ALARM);
        await notifyChaseCaptured();
      });
    }
    return true;
  } finally {
    reading = false;
  }
}
