// The tab events a sign-in wait needs (login-wait.js): its tab loading a page, leaving the site,
// or closing. The worker listens to them only while a wait is going: a listener for every tab's
// events would wake it for any page the user opens anywhere. Visits to the supported sites come
// from their own script instead (auto.js syncVisitScript).
//
// A listener added after the worker started is gone once Chrome stops the worker, so the worker
// stays awake while it watches (tabs.js holdAwake), at most a wait's 10 minutes. Each wait's
// half-minute alarm checks its tab as well.

import { LOGIN_WAIT_KEY } from '../lib/login-wait.js';
import { cancelLogins, noteTabLeft, resumeLogins } from './login-wait.js';
import { holdAwake, releaseAwake } from './tabs.js';

async function onWaitTabUpdated(tabId, info, tab) {
  if (info.status !== 'complete' && !info.url) return;
  await noteTabLeft(tabId, tab.url).catch(() => {});
  if (info.status === 'complete') await resumeLogins(tabId).catch(() => false);
}

const onWaitTabRemoved = (tabId) => cancelLogins({ tabId, reason: 'tab-closed' }).catch(() => {});

let watching = false;

// Watches while session storage holds a wait (one per site, removed when it ends).
function update(waits) {
  const want = Object.keys(waits || {}).length > 0;
  if (want === watching) return;
  watching = want;
  if (want) {
    chrome.tabs.onUpdated.addListener(onWaitTabUpdated);
    chrome.tabs.onRemoved.addListener(onWaitTabRemoved);
    holdAwake();
  } else {
    chrome.tabs.onUpdated.removeListener(onWaitTabUpdated);
    chrome.tabs.onRemoved.removeListener(onWaitTabRemoved);
    releaseAwake();
  }
}

// storage.onChanged: a wait started or ended.
export function onWaitsChanged(changes, area) {
  if (area === 'session' && LOGIN_WAIT_KEY in changes) update(changes[LOGIN_WAIT_KEY].newValue);
}

// At the worker's start: the waits a stopped worker left going.
export async function watchWaits() {
  update((await chrome.storage.session.get(LOGIN_WAIT_KEY))[LOGIN_WAIT_KEY]);
}
