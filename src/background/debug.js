// The debug log in chrome.storage.local (key `debugLog`). Events are cleaned as they come in
// (lib/debug-log.js), kept in memory and written in batches, so logging never slows a capture.

import { cleanEvent, trimLog } from '../lib/debug-log.js';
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

// Events not yet written are dropped too, so a cleared log stays empty.
export function clearLog() {
  pending = [];
  clearTimeout(timer);
  return exclusive(() => chrome.storage.local.remove('debugLog'));
}
