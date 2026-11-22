// Reading and writing chrome.storage. Writes are read-modify-write, so they go through
// `exclusive`, one at a time.

import { todayISO } from '../lib/dates.js';
import { PROGRAMS } from '../lib/programs.js';
import { buildDashboard, normalizeSettings } from '../lib/store.js';
import { checkCaptureDeadline } from './tabs.js';

let queue = Promise.resolve();
export function exclusive(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

export async function loadState() {
  const s = await chrome.storage.local.get(['records', 'history', 'settings', 'notified', 'autoRefresh']);
  return {
    records: s.records || {},
    history: s.history || [],
    settings: normalizeSettings(s.settings),
    notified: s.notified || {},
    // Refresh status per program: { hyatt: { lastAttemptAt, lastResult, lastSuccessAt, lastBlockedPage }, ... }.
    auto: s.autoRefresh || {},
  };
}

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return normalizeSettings(settings);
}

export const updateSettings = (edit) => exclusive(async () => {
  const settings = normalizeSettings(edit(await loadSettings()));
  await chrome.storage.local.set({ settings });
  return settings;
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

export const hasHostPermission = (origins) => chrome.permissions.contains({ origins });

export async function dashboardData() {
  const [s, granted] = await Promise.all([
    loadState(),
    Promise.all(PROGRAMS.map(async (program) => (await hasHostPermission(program.origins)) ? program.id : null)),
  ]);
  return {
    ...buildDashboard(s.records, s.settings, todayISO()),
    auto: s.auto,
    grantedPrograms: granted.filter(Boolean),
  };
}

// A read that finished after a sign-in joins the last run's results (from the last 10 minutes),
// so a popup opened now shows it. `name` is how the status box names the program.
const RESUMED_JOINS_MS = 10 * 60 * 1000;
export async function saveResumedResult(entry, program, name = program.name) {
  const finishedAt = new Date().toISOString();
  const { lastOneClick } = await chrome.storage.session.get('lastOneClick');
  const recent = Date.now() - Date.parse(lastOneClick?.finishedAt) < RESUMED_JOINS_MS;
  const results = recent ? (lastOneClick.results || []).filter((item) => item.programId !== program.id) : [];
  results.unshift(entry);
  await chrome.storage.session.set({
    lastOneClick: { ok: results.some((item) => item.ok), results, finishedAt, resumedLogin: name, resumedProgramId: program.id },
  });
}

// Progress of a one-click run, for the popup (it listens to session storage).
export const setProgress = (progress) => chrome.storage.session.set({ progress }).catch(() => {});
