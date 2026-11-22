// Reading and writing chrome.storage. Writes are read-modify-write, so they go through
// `exclusive`, one at a time.

import { todayISO } from '../lib/dates.js';
import { SCHEMA_VERSION, migrateStorage } from '../lib/migrate.js';
import { PROGRAMS } from '../lib/programs.js';
import { buildDashboard, normalizeSettings } from '../lib/store.js';
import { checkCaptureDeadline } from './tabs.js';

let queue = Promise.resolve();
export function exclusive(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

// Bring stored data up to the current format once per worker start, before anything reads it.
const migrated = exclusive(async () => {
  const changes = migrateStorage(await chrome.storage.local.get(null));
  if (changes) await chrome.storage.local.set(changes);
}).catch(() => {});

export async function loadState() {
  await migrated;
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
  await migrated;
  const { settings } = await chrome.storage.local.get('settings');
  return normalizeSettings(settings);
}

export const updateSettings = (edit) => exclusive(async () => {
  const settings = normalizeSettings(edit(await loadSettings()));
  await chrome.storage.local.set({ settings });
  return settings;
});

// Returns the program's status before the patch.
export const updateAuto = (programId, patch, deadline = Infinity) =>
  exclusive(async () => {
    const { auto } = await loadState();
    checkCaptureDeadline(deadline);
    const previous = auto[programId] || {};
    await chrome.storage.local.set({ autoRefresh: { ...auto, [programId]: { ...previous, ...patch } } });
    return previous;
  });

export const clearStorage = () => exclusive(async () => {
  await chrome.storage.local.clear();
  await chrome.storage.local.set({ schemaVersion: SCHEMA_VERSION });
});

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

// Progress of a one-click run, for the popup (it listens to session storage).
export const setProgress = (progress) => chrome.storage.session.set({ progress }).catch(() => {});
