// Stored data carries a schemaVersion. Each step brings it from one version to the next; the
// service worker runs the steps once when it starts, before anything reads storage.
// Pure: takes everything in chrome.storage.local and returns the keys to write, or null.

export const SCHEMA_VERSION = 1;

const STEPS = [
  // 0 → 1: the refresh status was one flat object for Hyatt before other programs existed.
  (data) => {
    const raw = data.autoRefresh;
    return raw && (raw.lastAttemptAt || raw.lastResult) ? { autoRefresh: { hyatt: raw } } : {};
  },
];

export function migrateStorage(stored) {
  const from = Number.isInteger(stored?.schemaVersion) ? stored.schemaVersion : 0;
  // Data from a newer version is left alone.
  if (from >= SCHEMA_VERSION) return null;
  let data = { ...stored };
  let changes = {};
  for (const step of STEPS.slice(from)) {
    const patch = step(data);
    data = { ...data, ...patch };
    changes = { ...changes, ...patch };
  }
  return { ...changes, schemaVersion: SCHEMA_VERSION };
}
