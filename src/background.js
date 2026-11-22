// Service worker entry. It only wires Chrome events to the modules in src/background/:
//   tabs.js       run deadlines, keeping the worker awake, the tabs a run opens
//   state.js      chrome.storage reads and writes (one at a time), schema migration
//   capture.js    reading an account tab, and a program's pages in a tab it opens
//   one-click.js  the popup's one-click run and its permission hand-off
//   auto.js       refresh on visiting a site, and the scheduled refresh
//   notify.js     reminders, the badge and other notifications
//   messages.js   requests from the popup
// What a read means (save, skip, which result) is decided in lib/capture-policy.js.
// Listeners are registered at the top level so Chrome can wake the worker for them.

import { backgroundRefresh, onTabRemoved, onTabUpdated } from './background/auto.js';
import { onMessage } from './background/messages.js';
import { openFromNotification, runChecks } from './background/notify.js';
import { onPermissionsAdded } from './background/one-click.js';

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
  if (alarm.name !== ALARM && alarm.name !== STARTUP_ALARM) return;
  await runChecks();
  await backgroundRefresh().catch(() => {});
});

chrome.tabs.onUpdated.addListener(onTabUpdated);
chrome.tabs.onRemoved.addListener(onTabRemoved);
chrome.permissions.onAdded.addListener((added) => { onPermissionsAdded(added).catch(() => {}); });
chrome.runtime.onMessage.addListener(onMessage);
chrome.notifications.onClicked.addListener(openFromNotification);
