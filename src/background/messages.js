// Requests from the popup: { type, ... } → { ok, ... }.

import { todayISO } from '../lib/dates.js';
import { toCSV, toJSON } from '../lib/export.js';
import { maskRecords } from '../lib/mask.js';
import { programById, recordHidden, visibleRecord } from '../lib/programs.js';
import { runChecks, runChecksUnlocked } from './notify.js';
import { armOneClick, disarmOneClick, oneClick } from './one-click.js';
import { clearStorage, dashboardData, exclusive, loadState, updateSettings } from './state.js';

async function exportData(format, masked = false) {
  const { records: stored, settings } = await loadState();
  const tracked = Object.fromEntries(Object.entries(stored)
    .filter(([, record]) => !recordHidden(record, settings))
    .map(([key, record]) => [key, visibleRecord(record, settings)]));
  if (!Object.keys(tracked).length) return { ok: false, error: '还没有数据可以导出。' };
  // "Hide numbers" mode in the popup: an export meant for sharing, without member numbers or amounts.
  const records = masked ? maskRecords(tracked) : tracked;
  const today = todayISO();
  const csv = format === 'csv';
  const body = csv ? toCSV(records, today) : toJSON(records);
  await chrome.downloads.download({
    url: `data:${csv ? 'text/csv' : 'application/json'};charset=utf-8,${encodeURIComponent(body)}`,
    filename: `award-owl-${today}${masked ? '-masked' : ''}.${csv ? 'csv' : 'json'}`,
    saveAs: true,
  });
  return { ok: true };
}

const handlers = {
  async dashboard() {
    return { ok: true, dashboard: await dashboardData() };
  },
  exportData: (msg) => exportData(msg.format, msg.masked === true),
  armOneClick: (msg) => armOneClick(msg.programIds),
  async disarmOneClick() {
    await disarmOneClick();
    return { ok: true };
  },
  oneClick: () => oneClick(),
  // The host permission is kept after saving even with both automatic options off,
  // because the one-click button needs it too. Settings has a button to give it back.
  async saveSettings(msg) {
    const { reminderDays, staleDays, autoCapture, autoRefreshDays } = msg.settings || {};
    const settings = await updateSettings((current) => ({ ...current, reminderDays, staleDays, autoCapture, autoRefreshDays }));
    await runChecks();
    return { ok: true, settings };
  },
  async setSyncProgram(msg) {
    await disarmOneClick();
    await updateSettings((current) => ({
      ...current,
      syncPrograms: msg.enabled === true
        ? [...current.syncPrograms, msg.programId]
        : current.syncPrograms.filter((id) => id !== msg.programId),
    }));
    return { ok: true, dashboard: await dashboardData() };
  },
  // Switch one of a program's trackers (program.trackers) on or off.
  async setTracker(msg) {
    const trackers = programById(msg.programId)?.trackers;
    if (!trackers?.items.some(({ id }) => id === msg.trackerId) || typeof msg.enabled !== 'boolean') {
      return { ok: false, error: '无法识别此追踪项。' };
    }
    await updateSettings((current) => {
      const active = current[trackers.settingKey];
      return { ...current, [trackers.settingKey]: msg.enabled ? [...active, msg.trackerId] : active.filter((id) => id !== msg.trackerId) };
    });
    await chrome.storage.session.remove('lastOneClick');
    await runChecks();
    return { ok: true, dashboard: await dashboardData() };
  },
  deleteAccount: (msg) =>
    exclusive(async () => {
      const { records } = await loadState();
      delete records[msg.accountKey];
      await chrome.storage.local.set({ records });
      await runChecksUnlocked();
      return { ok: true };
    }),
  async clearAll() {
    await clearStorage();
    await chrome.action.setBadgeText({ text: '' });
    return { ok: true };
  },
};

export function onMessage(msg, sender, sendResponse) {
  const handler = sender.id === chrome.runtime.id && handlers[msg?.type];
  if (!handler) return false;
  handler(msg).then(sendResponse, (err) => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true; // keep the channel open for the async response
}
