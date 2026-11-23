// Reading and writing chrome.storage. Writes are read-modify-write, so they go through
// `exclusive`, one at a time.

import { todayISO } from '../lib/dates.js';
import { CHASE, CHASE_LOGIN_ALARM, CHASE_LOGIN_KEY } from '../lib/chase.js';
import { LOGIN_WAIT_ALARM, LOGIN_WAIT_KEY } from '../lib/login-wait.js';
import { normalizeMemberAccount } from '../lib/member-suffix.js';
import { currentProfileOf, normalizeProfiles, profileSlot, stampProfiles } from '../lib/profiles.js';
import { PROGRAMS } from '../lib/programs.js';
import { readWanted } from '../lib/signed-in.js';
import { normalizeSettings, profileDashboard } from '../lib/store.js';
import { logEvent } from './debug.js';
import { checkCaptureDeadline } from './tabs.js';

let queue = Promise.resolve();
export function exclusive(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

export async function loadState() {
  const s = await chrome.storage.local.get(['records', 'history', 'settings', 'notified', 'autoRefresh', 'profiles', 'currentProfile']);
  const records = s.records || {};
  const profiles = normalizeProfiles(s.profiles);
  for (const record of Object.values(records)) record.account = normalizeMemberAccount(record.account);
  stampProfiles(records, profiles);
  return {
    records,
    // Whose accounts (lib/profiles.js): the list, and the one the popup shows and new accounts join.
    profiles,
    currentProfile: currentProfileOf(s.currentProfile, profiles),
    history: s.history || [],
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

export const clearStorage = () => exclusive(() => chrome.storage.local.clear());

// Changes the profiles (lib/profiles.js) and, with them, the records: a profile deleted takes its
// accounts along. edit({ records, profiles, currentProfile }) returns what changes, and may return
// { error } to change nothing. Returns what edit returned.
export const editProfiles = (action, target, edit) => exclusive(async () => {
  const state = await loadState();
  const next = edit(state);
  const previous = profileSlot(state.profiles, state.currentProfile);
  if (next.error) {
    logEvent('profile.edit', { action, ok: false, previous, target: profileSlot(state.profiles, target) });
    return next;
  }
  const profiles = normalizeProfiles(next.profiles ?? state.profiles);
  const currentProfile = currentProfileOf(next.currentProfile ?? state.currentProfile, profiles);
  const affected = next.records ? Object.values(state.records).filter((record) =>
    next.records[record.accountKey]?.profile !== record.profile) : [];
  await chrome.storage.local.set({
    profiles, currentProfile,
    // Every record with its profile written out, so none moves when the first profile changes.
    records: stampProfiles(next.records ?? state.records, profiles),
  });
  logEvent('profile.edit', { action, ok: action !== 'switch' || currentProfile === target, previous,
    current: profileSlot(profiles, currentProfile), target: action === 'add' ? profileSlot(profiles, next.id) : profileSlot(state.profiles, target),
    affected: affected.length, programs: [...new Set(affected.map((record) => record.program))] });
  return next;
});

export const hasHostPermission = (origins) => chrome.permissions.contains({ origins });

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

// The popup's view of the current profile (store.js profileDashboard).
export async function dashboardData() {
  const [s, granted, { [REVOKED_KEY]: revoked = [] }] = await Promise.all([
    loadState(),
    Promise.all(PROGRAMS.map(async (program) => (await hasHostPermission(program.origins)) ? program.id : null)),
    chrome.storage.local.get(REVOKED_KEY),
  ]);
  const grantedPrograms = granted.filter(Boolean);
  return {
    ...profileDashboard(s.records, s.settings, todayISO(), s.profiles, s.currentProfile),
    auto: s.auto,
    grantedPrograms,
    revokedPrograms: revoked.filter((id) => !grantedPrograms.includes(id)),
  };
}

// The program was just read signed in, some other way than the read a sign-in wait would start
// (the user signed in in another tab, and refresh on visit or one-click read it): the wait for
// that sign-in is over. A wait for one account (expect) or for one profile's is over only when the
// read got that: `accounts` are the keys it got, `owners` their profiles. Call inside `exclusive`.
export async function endLoginWait(programId, accounts = [], owners = {}) {
  const ownerOf = (key) => owners[key];
  if (programId === CHASE.id) {
    const { [CHASE_LOGIN_KEY]: pending } = await chrome.storage.session.get(CHASE_LOGIN_KEY);
    if (pending?.status !== 'waiting' || !readWanted(accounts, pending, ownerOf)) return;
    await chrome.storage.session.set({ [CHASE_LOGIN_KEY]: null });
    await chrome.alarms.clear(CHASE_LOGIN_ALARM);
    return;
  }
  const { [LOGIN_WAIT_KEY]: waits } = await chrome.storage.session.get(LOGIN_WAIT_KEY);
  if (!waits?.[programId] || !readWanted(accounts, waits[programId], ownerOf)) return;
  delete waits[programId];
  if (Object.keys(waits).length) await chrome.storage.session.set({ [LOGIN_WAIT_KEY]: waits });
  else {
    await chrome.storage.session.remove(LOGIN_WAIT_KEY);
    await chrome.alarms.clear(LOGIN_WAIT_ALARM);
  }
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
