// Service worker entry. It only wires Chrome events to the modules in src/background/:
//   tabs.js       run deadlines, keeping the worker awake, the tabs a run opens
//   state.js      chrome.storage reads and writes (one at a time)
//   capture.js    reading an account tab, and a program's pages in a tab it opens
//   one-click.js  the popup's one-click run and its permission hand-off
//   auto.js       refresh on visiting a site, and the scheduled refresh
//   notify.js     reminders, the badge and other notifications
//   messages.js   requests from the popup
// What a read means (save, skip, which result) is decided in lib/capture-policy.js.
// Listeners are registered at the top level so Chrome can wake the worker for them.

import { backgroundRefresh, onTabRemoved, onTabUpdated } from './background/auto.js';
import {
  cancelChaseLogin, CHASE_LOGIN_ALARM, onChasePermissionAdded, resumeChaseLogin, startChaseLogin,
} from './background/chase-login.js';
import { onMessage } from './background/messages.js';
import { openFromNotification, runChecks } from './background/notify.js';
import { onPermissionsAdded } from './background/one-click.js';
import { CHASE, isChaseAccountPage } from './lib/chase.js';

const ALARM = 'perk-check';
const STARTUP_ALARM = 'perk-startup';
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
  // Give the browser a couple of minutes to settle before any background tab opens.
  chrome.alarms.create(STARTUP_ALARM, { delayInMinutes: 2 });
});
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === CHASE_LOGIN_ALARM) return resumeChaseLogin().catch(() => {});
  if (alarm.name !== ALARM && alarm.name !== STARTUP_ALARM) return;
  await runChecks();
  await backgroundRefresh().catch(() => {});
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if ((info.status === 'complete' || info.url) && isChaseAccountPage(tab.url) && await resumeChaseLogin(tabId).catch(() => false)) return;
  onTabUpdated(tabId, info, tab);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  onTabRemoved(tabId);
  return cancelChaseLogin(tabId).catch(() => {});
});
chrome.permissions.onAdded.addListener((added) => {
  onPermissionsAdded(added).catch(() => {});
  onChasePermissionAdded(added).catch(() => {});
});
// Without the permission a pending Chase login can't finish: end it now instead of at its next check.
chrome.permissions.onRemoved.addListener((removed) => {
  if (removed.origins?.some((origin) => CHASE.origins.includes(origin))) cancelChaseLogin().catch(() => {});
});
chrome.runtime.onMessage.addListener(onMessage);
chrome.notifications.onClicked.addListener((id) => {
  if (id !== `relogin|${CHASE.id}`) return openFromNotification(id);
  chrome.notifications.clear(id);
  return startChaseLogin().catch(() => {});
});
