// The debug log in chrome.storage.local (key `debugLog`). Events are cleaned as they come in
// (lib/debug-log.js), kept in memory and written in batches, so logging never slows a capture.

import { LOG_DAYS, cleanEvent, trimLog } from '../lib/debug-log.js';
import { exclusive } from './state.js';

const FLUSH_AFTER_MS = 2000;
let pending = [];
let timer = null;

export function logEvent(type, fields = {}) {
  const event = cleanEvent(type, fields, Date.now());
  if (!event) return;
  pending.push(event);
  clearTimeout(timer);
  timer = setTimeout(() => { flushLog().catch(() => {}); }, FLUSH_AFTER_MS);
}

export function flushLog() {
  clearTimeout(timer);
  if (!pending.length) return Promise.resolve();
  const batch = pending;
  pending = [];
  return exclusive(async () => {
    const { debugLog = [] } = await chrome.storage.local.get('debugLog');
    await chrome.storage.local.set({ debugLog: trimLog([...debugLog, ...batch], Date.now()) });
  });
}

export async function readLog() {
  await flushLog();
  const { debugLog = [] } = await chrome.storage.local.get('debugLog');
  return trimLog(debugLog, Date.now());
}

// Events not yet written are dropped too, so a cleared log stays empty. The failed pages' structure
// goes with it.
export function clearLog() {
  pending = [];
  clearTimeout(timer);
  return exclusive(() => chrome.storage.local.remove(['debugLog', PAGE_OUTLINES_KEY]));
}

// The structure of the last read of each page of each site (capture.js keepOutline), read or not,
// kept as it was right after the read (read-page.js pageOutline: tags, a few attributes and the
// shape of each text, never the text itself), with whether the tab was on screen. One per page, the
// latest. All of them together stay under OUTLINES_TOTAL_CHARS, the oldest dropped first, so they
// never crowd the accounts out of the browser's storage.
const PAGE_OUTLINES_KEY = 'pageOutlines';
export const OUTLINE_CHARS = 200000;
export const OUTLINES_TOTAL_CHARS = 3000000;
export const keepPageOutline = (entry) => exclusive(async () => {
  const { [PAGE_OUTLINES_KEY]: pages = {} } = await chrome.storage.local.get(PAGE_OUTLINES_KEY);
  const outline = String(entry.outline).slice(0, OUTLINE_CHARS);
  const all = { ...pages, [`${entry.program}:${entry.page}`]: { ...entry, outline, at: Date.now() } };
  let total = 0;
  const kept = Object.entries(all).sort(([, a], [, b]) => (b.at || 0) - (a.at || 0))
    .filter(([, { outline: text }]) => (total += String(text).length) <= OUTLINES_TOTAL_CHARS);
  await chrome.storage.local.set({ [PAGE_OUTLINES_KEY]: Object.fromEntries(kept) });
});
// Only those of the log's days (LOG_DAYS), like its events.
export async function readPageOutlines() {
  const pages = (await chrome.storage.local.get(PAGE_OUTLINES_KEY))[PAGE_OUTLINES_KEY] || {};
  const since = Date.now() - LOG_DAYS * 24 * 60 * 60 * 1000;
  return Object.fromEntries(Object.entries(pages).filter(([, entry]) => entry?.at >= since));
}
