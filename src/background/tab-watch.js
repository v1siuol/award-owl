// The tab events a sign-in wait needs (login-wait.js, chase-login.js): its tab loading a page,
// leaving the rewards site, or closing. The worker listens to them only while a wait is going: a
// listener for every tab's events would wake it for any page the user opens anywhere. Visits to
// the supported sites come from their own script instead (auto.js syncVisitScript).
//
// A listener added after the worker started is gone once Chrome stops the worker, so the worker
// stays awake while it watches (tabs.js holdAwake), at most a wait's 10 minutes. Each wait's
// half-minute alarm checks its tab as well.

import { CHASE_LOGIN_KEY, isChaseAccountPage } from '../lib/chase.js';
import { LOGIN_WAIT_KEY } from '../lib/login-wait.js';
import { cancelChaseLogin, noteChaseLeft, resumeChaseLogin } from './chase-login.js';
import { cancelLogins, resumeLogins } from './login-wait.js';
import { holdAwake, releaseAwake } from './tabs.js';

async function onWaitTabUpdated(tabId, info, tab) {
  if (info.status !== 'complete' && !info.url) return;
  noteChaseLeft(tabId, tab.url).catch(() => {});
  if (isChaseAccountPage(tab.url) && await resumeChaseLogin(tabId).catch(() => false)) return;
  if (info.status === 'complete') await resumeLogins(tabId).catch(() => false);
}

function onWaitTabRemoved(tabId) {
  cancelLogins({ tabId, reason: 'tab-closed' }).catch(() => {});
  return cancelChaseLogin(tabId).catch(() => {});
}

const going = { login: false, chase: false };
let watching = false;

function update() {
  const want = going.login || going.chase;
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

// A wait is going while session storage holds it: a sign-in's (one per site, removed when it ends)
// or Chase's (status 'waiting'; 'expired' or null once it is over).
const loginGoing = (waits) => Object.keys(waits || {}).length > 0;
const chaseGoing = (wait) => wait?.status === 'waiting';

// storage.onChanged: a wait started or ended.
export function onWaitsChanged(changes, area) {
  if (area !== 'session') return;
  if (LOGIN_WAIT_KEY in changes) going.login = loginGoing(changes[LOGIN_WAIT_KEY].newValue);
  if (CHASE_LOGIN_KEY in changes) going.chase = chaseGoing(changes[CHASE_LOGIN_KEY].newValue);
  update();
}

// At the worker's start: the waits a stopped worker left going.
export async function watchWaits() {
  const stored = await chrome.storage.session.get([LOGIN_WAIT_KEY, CHASE_LOGIN_KEY]);
  going.login = loginGoing(stored[LOGIN_WAIT_KEY]);
  going.chase = chaseGoing(stored[CHASE_LOGIN_KEY]);
  update();
}
