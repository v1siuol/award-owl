// Service worker entry. It only wires Chrome events to the modules in src/background/:
//   tabs.js       run deadlines, keeping the worker awake, the tabs a run opens
//   state.js      chrome.storage reads and writes (one at a time)
//   capture.js    reading an account tab, and a program's pages in a tab it opens
//   one-click.js  the popup's one-click run and its permission hand-off
//   auto.js       refresh on visiting a site
//   login-wait.js signing in again, then reading (Chase: chase-login.js)
//   notify.js     reminders, the badge and other notifications
//   messages.js   requests from the popup
// What a read means (save, skip, which result) is decided in lib/capture-policy.js.
// Listeners are registered at the top level so Chrome can wake the worker for them.

import { onTabRemoved, onTabUpdated } from './background/auto.js';
import { cancelChaseLogin, CHASE_LOGIN_ALARM, noteChaseLeft, resumeChaseLogin } from './background/chase-login.js';
import {
  cancelLogins, LOGIN_WAIT_ALARM, onLoginPermissionAdded, pruneLogins, resumeLogins, startLogin,
} from './background/login-wait.js';
import { logEvent } from './background/debug.js';
import { onMessage } from './background/messages.js';
import { openFromNotification, runChecks } from './background/notify.js';
import { onPermissionsAdded } from './background/one-click.js';
import { noteRevoked } from './background/state.js';
import { CHASE, isChaseAccountPage } from './lib/chase.js';
import { PROGRAMS } from './lib/programs.js';

// The reminder check: every few hours, for what is about to expire or has not been read for a while.
const ALARM = 'perk-check';
const CHECK_EVERY_MINUTES = 6 * 60;

async function ensureAlarm() {
  if (!(await chrome.alarms.get(ALARM))) {
    await chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: CHECK_EVERY_MINUTES });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  runChecks();
});
chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  runChecks();
});
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === CHASE_LOGIN_ALARM) return resumeChaseLogin().catch(() => {});
  if (alarm.name === LOGIN_WAIT_ALARM) return resumeLogins().catch(() => {});
  if (alarm.name === ALARM) await runChecks();
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status === 'complete' || info.url) noteChaseLeft(tabId, tab.url).catch(() => {});
  if ((info.status === 'complete' || info.url) && isChaseAccountPage(tab.url) && await resumeChaseLogin(tabId).catch(() => false)) return;
  // A tab opened for signing in is watched by login-wait.js, not read as a visit.
  if (info.status === 'complete' && await resumeLogins(tabId).catch(() => false)) return;
  onTabUpdated(tabId, info, tab);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  onTabRemoved(tabId);
  cancelLogins({ tabId }).catch(() => {});
  return cancelChaseLogin(tabId).catch(() => {});
});
// The programs whose site permission an onAdded / onRemoved event is about, for the debug log.
const programsOf = (origins = []) => PROGRAMS.filter((p) => p.origins.some((origin) => origins.includes(origin))).map((p) => p.id);

chrome.permissions.onAdded.addListener((added) => {
  if (programsOf(added.origins).length) logEvent('permission', { granted: programsOf(added.origins) });
  noteRevoked(programsOf(added.origins), false).catch(() => {});
  onPermissionsAdded(added).catch(() => {});
  onLoginPermissionAdded(added).catch(() => {});
});
// Without the permission a pending sign-in can't finish: end it now instead of at its next check.
// A site whose permission was taken back is not asked for again until the user says so.
chrome.permissions.onRemoved.addListener((removed) => {
  if (programsOf(removed.origins).length) logEvent('permission', { revoked: programsOf(removed.origins) });
  noteRevoked(programsOf(removed.origins), true).catch(() => {});
  if (removed.origins?.some((origin) => CHASE.origins.includes(origin))) cancelChaseLogin().catch(() => {});
  pruneLogins().catch(() => {});
});
chrome.runtime.onMessage.addListener(onMessage);
// "该刷新了" opens the account's site and reads it once the user is signed in there (at once when
// they already are), as the card's refresh icon does when signed out; others open their page.
chrome.notifications.onClicked.addListener(async (id) => {
  if (!id.startsWith('stale|')) return openFromNotification(id);
  const [, accountKey] = id.split('|');
  chrome.notifications.clear(id);
  const started = await startLogin(accountKey.split(':')[0], false, accountKey).catch(() => null);
  if (!started?.ok) openFromNotification(id);
});
