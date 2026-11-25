// The tabs a run opens, the run's deadline, and keeping the worker alive while it runs.

import { CAPTURE_TIMEOUT_ERROR } from '../lib/capture-policy.js';
import { t } from '../lib/i18n.js';

const CAPTURE_TIMEOUT_MS = 60 * 1000;

export class CaptureTimeout extends Error {
  constructor() {
    super(t(CAPTURE_TIMEOUT_ERROR));
  }
}

export function checkCaptureDeadline(deadline) {
  if (Date.now() >= deadline) throw new CaptureTimeout();
}

// --- Staying awake during a run -----------------------------------------------------------
// Chrome stops an idle service worker after about 30 seconds, and waiting on a long
// executeScript (reading Hyatt's activity pages can take that long) does not count as
// activity. A stopped worker never closes its background tab. So while a run is going (or a
// sign-in wait watches its tab, tab-watch.js), call a cheap extension API every 20 seconds,
// which resets the idle timer.
let awakeRuns = 0;
let awakeTimer = null;
export function holdAwake() {
  awakeRuns += 1;
  if (!awakeTimer) awakeTimer = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20 * 1000);
}
export function releaseAwake() {
  awakeRuns = Math.max(0, awakeRuns - 1);
  if (!awakeRuns && awakeTimer) {
    clearInterval(awakeTimer);
    awakeTimer = null;
  }
}

export async function withCaptureTimeout(captureTask) {
  const deadline = Date.now() + CAPTURE_TIMEOUT_MS;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CaptureTimeout()), CAPTURE_TIMEOUT_MS);
  });
  holdAwake();
  try {
    const result = await Promise.race([captureTask(deadline), timeout]);
    checkCaptureDeadline(deadline);
    return result;
  } finally {
    clearTimeout(timer);
    releaseAwake();
  }
}

// --- Background tabs ----------------------------------------------------------------------
// Their ids are also kept in session storage. If the worker is stopped anyway, the next start
// finds them there and closes them: a fresh worker has no run that could own them.
const refreshTabs = new Set();
let refreshTabWrites = Promise.resolve();

function saveRefreshTabs() {
  refreshTabWrites = refreshTabWrites.then(() => chrome.storage.session.set({ refreshTabIds: [...refreshTabs] })).catch(() => {});
  return refreshTabWrites;
}

export const isRefreshTab = (tabId) => refreshTabs.has(tabId);

export function trackRefreshTab(tabId, open) {
  if (open) refreshTabs.add(tabId);
  else refreshTabs.delete(tabId);
  return saveRefreshTabs();
}

// The window a background tab opens in, or null when no normal browser window is open (Chrome on
// macOS keeps running with all of them closed; a tab created then would fail or pop up a window).
export const normalWindowId = () =>
  chrome.windows.getLastFocused({ windowTypes: ['normal'] }).then((window) => window?.id ?? null, () => null);

// Brings a tab to the front: selects it and focuses its window (selecting alone does nothing
// visible when the tab is in another window). The tab, or null when it is gone.
export async function showTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (tab?.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  return tab;
}

export async function closeInactiveTab(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab && !tab.active) await chrome.tabs.remove(tabId).catch(() => {});
}

// Returns how many tabs it found left over.
export async function closeOrphanTabs() {
  const { refreshTabIds = [] } = await chrome.storage.session.get('refreshTabIds');
  const orphans = refreshTabIds.filter((id) => !refreshTabs.has(id));
  for (const id of orphans) await closeInactiveTab(id);
  await saveRefreshTabs();
  return orphans.length;
}

// Waits until the tab has finished loading a page other than `fromUrl` (the page it was on
// before we navigated it), so a stale "complete" from the previous page does not count.
// allowReturn: the site may send the tab back to `fromUrl`, which then counts as loaded.
// stopEarly(tab): the load is as good as over (it is heading for a sign-in page): return at once.
export async function waitForTabLoad(tabId, deadline, fromUrl, allowReturn = false, stopEarly = null) {
  const startedAt = Date.now();
  let wasLoading = false;
  while (true) {
    checkCaptureDeadline(deadline);
    const tab = await chrome.tabs.get(tabId);
    checkCaptureDeadline(deadline);
    if (stopEarly?.(tab)) return tab;
    if (tab.status === 'loading') wasLoading = true;
    const returned = allowReturn && !tab.pendingUrl && (wasLoading || Date.now() - startedAt >= 2000);
    if (tab.status === 'complete' && !tab.pendingUrl && (!fromUrl || tab.url !== fromUrl || returned)) return tab;
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, deadline - Date.now())));
  }
}

// A loaded tab on an address the site passes through on its way to the page (`via(url)`, see
// programs.js): waits for the site to move it on and that page to finish loading, at most
// WAYPOINT_MS. Bilt moves on about a second after loading; a hidden tab can take longer. The tab
// as it is then (still on the way: the caller treats it as having landed elsewhere).
const WAYPOINT_MS = 5000;
export async function waitPastWaypoint(tabId, deadline, via) {
  const until = Math.min(deadline, Date.now() + WAYPOINT_MS);
  while (true) {
    checkCaptureDeadline(deadline);
    const tab = await chrome.tabs.get(tabId);
    if ((!tab.pendingUrl && !via(tab.url || '') && tab.status === 'complete') || Date.now() >= until) return tab;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(250, until - Date.now()))));
  }
}
