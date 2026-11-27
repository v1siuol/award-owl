// Reading and writing chrome.storage. Writes are read-modify-write, so they go through
// `exclusive`, one at a time.

import { todayISO } from '../lib/dates.js';
import { CHASE, CHASE_LOGIN_ALARM, CHASE_LOGIN_KEY } from '../lib/chase.js';
import { LOGIN_WAIT_ALARM, LOGIN_WAIT_KEY } from '../lib/login-wait.js';
import { normalizeMemberAccount } from '../lib/member-suffix.js';
import { readWanted } from '../lib/signed-in.js';
import { buildDashboard, normalizeSettings } from '../lib/store.js';
import { checkCaptureDeadline } from './tabs.js';
import { LANGUAGE_KEY, t } from '../lib/i18n.js';
import { PROGRAMS, canSyncProgram } from '../lib/programs.js';

let queue = Promise.resolve();
export function exclusive(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

export async function loadState() {
  const s = await chrome.storage.local.get(['records', 'series', 'settings', 'notified', 'autoRefresh']);
  const records = s.records || {};
  for (const record of Object.values(records)) record.account = normalizeMemberAccount(record.account);
  return {
    records,
    series: s.series || {},
    settings: normalizeSettings(s.settings),
    notified: s.notified || {},
    // Refresh status per program: { hyatt: { lastAttemptAt, lastResult, lastSuccessAt, lastBlockedPage,
    // signedInAccounts }, ... }.
    auto: s.autoRefresh || {},
  };
}

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return normalizeSettings(settings);
}

// Returns { previous, settings }: the settings before and after the edit.
export const updateSettings = (edit) => exclusive(async () => {
  const previous = await loadSettings();
  const settings = normalizeSettings(edit(previous));
  await chrome.storage.local.set({ settings });
  return { previous, settings };
});

// Returns the program's status before the patch. ifPresent: only update a status that is still
// there, so a run that ends after "clear all data" does not write its status back.
export const updateAuto = (programId, patch, deadline = Infinity, { ifPresent = false } = {}) =>
  exclusive(async () => {
    const { auto } = await loadState();
    checkCaptureDeadline(deadline);
    if (ifPresent && !auto[programId]) return null;
    const previous = auto[programId] || {};
    await chrome.storage.local.set({ autoRefresh: { ...auto, [programId]: { ...previous, ...patch } } });
    return previous;
  });

// The interface language is a preference like the popup's theme, not data: it stays.
export const clearStorage = () => exclusive(async () => {
  const { [LANGUAGE_KEY]: language } = await chrome.storage.local.get(LANGUAGE_KEY);
  await chrome.storage.local.clear();
  if (language) await chrome.storage.local.set({ [LANGUAGE_KEY]: language });
});

export const hasHostPermission = (origins) => chrome.permissions.contains({ origins });

// Why the program can't be read now, in the user's words, or null when it can: a sign-in wait
// (login-wait.js, chase-login.js) neither starts nor goes on then.
export async function readBlocker(program) {
  if (!canSyncProgram(await loadSettings(), program.id)) return t('请先在「设置 › 网站」开启 {name}。', { name: program.name });
  if (!(await hasHostPermission(program.origins))) return t('请授予读取 {site} 的权限。', { site: program.site });
  return null;
}

// Sites whose permission the user took back (in settings or in Chrome's own menu): the popup
// does not ask for them again on its own, only when the user says to (重新授权). Granting the
// permission again, in any way, takes a site off the list.
const REVOKED_KEY = 'revokedPrograms';
export async function noteRevoked(programIds, revoked) {
  if (!programIds.length) return;
  const { [REVOKED_KEY]: list = [] } = await chrome.storage.local.get(REVOKED_KEY);
  const next = revoked ? [...new Set([...list, ...programIds])] : list.filter((id) => !programIds.includes(id));
  await chrome.storage.local.set({ [REVOKED_KEY]: next });
}

// The popup's view: every account (store.js buildDashboard), and each site's status and permission.
export async function dashboardData() {
  const [s, granted, { [REVOKED_KEY]: revoked = [] }] = await Promise.all([
    loadState(),
    Promise.all(PROGRAMS.map(async (program) => (await hasHostPermission(program.origins)) ? program.id : null)),
    chrome.storage.local.get(REVOKED_KEY),
  ]);
  const grantedPrograms = granted.filter(Boolean);
  return {
    ...buildDashboard(s.records, s.settings, todayISO()),
    auto: s.auto,
    grantedPrograms,
    revokedPrograms: revoked.filter((id) => !grantedPrograms.includes(id)),
  };
}

// The program was just read signed in, some other way than the read a sign-in wait would start
// (the user signed in in another tab, and refresh on visit or one-click read it): the wait for
// that sign-in is over. A wait for one account (expect) or for another account than the one
// signed in (another) is over only when the read got that: `accounts` are the keys it got. Call
// inside `exclusive`. True when it ended a wait.
export async function endLoginWait(programId, accounts = []) {
  if (programId === CHASE.id) {
    const { [CHASE_LOGIN_KEY]: pending } = await chrome.storage.session.get(CHASE_LOGIN_KEY);
    if (pending?.status !== 'waiting' || !readWanted(accounts, pending)) return false;
    await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: null });
    await chrome.alarms.clear(CHASE_LOGIN_ALARM);
    return true;
  }
  const { [LOGIN_WAIT_KEY]: waits } = await chrome.storage.session.get(LOGIN_WAIT_KEY);
  if (!waits?.[programId] || !readWanted(accounts, waits[programId])) return false;
  delete waits[programId];
  if (Object.keys(waits).length) await chrome.storage.session.set({ [LOGIN_WAIT_KEY]: waits });
  else {
    await chrome.storage.session.remove(LOGIN_WAIT_KEY);
    await chrome.alarms.clear(LOGIN_WAIT_ALARM);
  }
  return true;
}

// A read that finished after a sign-in joins the last run's results (from the last 10 minutes),
// so a popup opened now shows it. `name` is how the status box names the program.
const RESUMED_JOINS_MS = 10 * 60 * 1000;
export const saveResumedResult = (entry, program, name = program.name) =>
  saveRecentResult(entry, program, { resumedLogin: name, resumedProgramId: program.id });

// Any read's result into that box: `flags` say what kind (resumedLogin, background). The program
// just read is `latestProgramId`, so the box unfolds its changes.
export async function saveRecentResult(entry, program, flags = {}) {
  const finishedAt = new Date().toISOString();
  const { lastOneClick } = await chrome.storage.session.get('lastOneClick');
  const recent = Date.now() - Date.parse(lastOneClick?.finishedAt) < RESUMED_JOINS_MS;
  const results = recent ? (lastOneClick.results || []).filter((item) => item.programId !== program.id) : [];
  results.unshift(entry);
  await chrome.storage.session.set({
    lastOneClick: { ok: results.some((item) => item.ok), results, finishedAt, latestProgramId: program.id, ...flags },
  });
}

// Progress of a one-click run, for the popup (it listens to session storage).
export const setProgress = (progress) => chrome.storage.session.set({ progress }).catch(() => {});
