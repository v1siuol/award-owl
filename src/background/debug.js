// The debug log in chrome.storage.local (key `debugLog`). Events are cleaned as they come in
// (lib/debug-log.js), kept in memory and written in batches, so logging never slows a capture.

import { LOG_DAYS, cleanEvent, repeatsLast, trimLog } from '../lib/debug-log.js';
import { exclusive } from './state.js';

const FLUSH_AFTER_MS = 2000;
let pending = [];
let writing = []; // taken from pending, not yet in storage
let timer = null;

export function logEvent(type, fields = {}) {
  const event = cleanEvent(type, fields, Date.now());
  if (event) queue(event);
}

// Like logEvent, but not when the last event of its type and program said the same (repeatsLast),
// in the log or still to be written. The last one this worker queued is kept apart too
// (lastChanged): a write that finished while this call read the log is in neither the copy it read
// nor `writing`.
const lastChanged = new Map(); // "type|program" -> the last event logChange queued
export async function logChange(type, fields = {}) {
  const event = cleanEvent(type, fields, Date.now());
  if (!event) return;
  const { debugLog = [] } = await chrome.storage.local.get('debugLog');
  const key = `${event.type}|${event.program ?? ''}`;
  const known = [...debugLog, ...writing, ...pending, ...(lastChanged.has(key) ? [lastChanged.get(key)] : [])];
  if (repeatsLast(known, event)) return;
  lastChanged.set(key, event);
  queue(event);
}

function queue(event) {
  pending.push(event);
  clearTimeout(timer);
  timer = setTimeout(() => { flushLog().catch(() => {}); }, FLUSH_AFTER_MS);
}

export function flushLog() {
  clearTimeout(timer);
  if (!pending.length) return Promise.resolve();
  const batch = pending;
  pending = [];
  writing = [...writing, ...batch];
  return exclusive(async () => {
    const { debugLog = [] } = await chrome.storage.local.get('debugLog');
    await chrome.storage.local.set({ debugLog: trimLog([...debugLog, ...batch], Date.now()) });
  }).finally(() => { writing = writing.filter((event) => !batch.includes(event)); });
}

export async function readLog() {
  await flushLog();
  const { debugLog = [] } = await chrome.storage.local.get('debugLog');
  return trimLog(debugLog, Date.now());
}

// Events not yet written are dropped too, so a cleared log stays empty. The pages' structure goes
// with it.
export function clearLog() {
  pending = [];
  writing = [];
  lastChanged.clear();
  clearTimeout(timer);
  return Promise.all([
    exclusive(() => chrome.storage.local.remove('debugLog')),
    outlineTurn(async () => {
      const { [OUTLINE_INDEX_KEY]: index = {} } = await chrome.storage.local.get(OUTLINE_INDEX_KEY);
      await chrome.storage.local.remove([OUTLINE_INDEX_KEY, ...Object.keys(index).map(outlineKey)]);
    }),
  ]);
}

// The structure of the last read of each page of each site (capture.js keepOutline), read or not,
// kept as it was right after the read (read-page.js pageOutline: tags, a few attributes and the
// shape of each text, never the text itself), with whether the tab was on screen. One per page, the
// latest, each under a key of its own (pageOutline:<site>:<page>): a read writes its own page's
// structure, never the others' again. The index (pageOutlineIndex: page -> when, how long) keeps
// them all together under OUTLINES_TOTAL_CHARS, the oldest dropped first, so they never crowd the
// accounts out of the browser's storage. They take turns among themselves, not with saving an
// account (state.js exclusive), which a page's structure never holds up.
const OUTLINE_INDEX_KEY = 'pageOutlineIndex';
const outlineKey = (id) => `pageOutline:${id}`;
export const OUTLINE_CHARS = 200000;
export const OUTLINES_TOTAL_CHARS = 3000000;
let outlineQueue = Promise.resolve();
function outlineTurn(task) {
  const run = outlineQueue.then(task, task);
  outlineQueue = run.catch(() => {});
  return run;
}

export const keepPageOutline = (entry) => outlineTurn(async () => {
  const id = `${entry.program}:${entry.page}`;
  const outline = String(entry.outline).slice(0, OUTLINE_CHARS);
  const at = Date.now();
  const { [OUTLINE_INDEX_KEY]: index = {} } = await chrome.storage.local.get(OUTLINE_INDEX_KEY);
  // Newest first; the page written now ahead of any written in the same millisecond. The index
  // keeps that order, so ties among the others keep it too.
  let total = 0;
  const kept = [[id, { at, chars: outline.length }], ...Object.entries(index).filter(([key]) => key !== id)]
    .sort(([, a], [, b]) => b.at - a.at)
    .filter(([, { chars }]) => (total += chars) <= OUTLINES_TOTAL_CHARS);
  const dropped = Object.keys(index).filter((key) => !kept.some(([k]) => k === key));
  await chrome.storage.local.set({ [outlineKey(id)]: { ...entry, outline, at }, [OUTLINE_INDEX_KEY]: Object.fromEntries(kept) });
  if (dropped.length) await chrome.storage.local.remove(dropped.map(outlineKey));
});

// Only those of the log's days (LOG_DAYS), like its events: { '<site>:<page>': entry }.
export const readPageOutlines = () => outlineTurn(async () => {
  const { [OUTLINE_INDEX_KEY]: index = {} } = await chrome.storage.local.get(OUTLINE_INDEX_KEY);
  const since = Date.now() - LOG_DAYS * 24 * 60 * 60 * 1000;
  const ids = Object.keys(index).filter((id) => index[id].at >= since);
  const stored = ids.length ? await chrome.storage.local.get(ids.map(outlineKey)) : {};
  return Object.fromEntries(ids.map((id) => [id, stored[outlineKey(id)]]).filter(([, entry]) => entry));
});
