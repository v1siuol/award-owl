// The JSON export as a backup: everything AwardOwl keeps about the user's accounts, to restore in
// another browser or after reinstalling, and reading such a file back. Pure.
//
// { app, version, exportedAt, records, series, settings, notified, language, popup }
// records and series by account key; popup: the popup's own preferences (its card order and theme),
// which only the popup can read and write. Not in it: the debug log, refresh status, and the sites'
// permissions, which Chrome keeps per install (the first refresh after a restore asks again). It is
// the whole of it whether or not the popup hides numbers: a backup with them hidden could not be
// restored.

import { LANGUAGE_PREFS, t } from './i18n.js';
import { isAccountKey } from './member-suffix.js';
import { programById } from './programs.js';
import { mergedAccount, validAccountSeries } from './series.js';

export const BACKUP_APP = 'AwardOwl';
export const BACKUP_VERSION = 1;

const isObject = (value) => value != null && typeof value === 'object' && !Array.isArray(value);

export function toBackup({ records = {}, series = {}, settings, notified = {}, language, popup = {} }, exportedAt = new Date().toISOString()) {
  return JSON.stringify({
    app: BACKUP_APP, version: BACKUP_VERSION, exportedAt,
    records, series, settings, notified, ...(language && { language }), popup,
  }, null, 2);
}

// The popup preferences a backup carries, with anything else in it left out.
export function popupPrefs(popup) {
  const order = Array.isArray(popup?.accountOrder) ? popup.accountOrder.filter((key) => typeof key === 'string') : [];
  return { accountOrder: order, ...(['system', 'light', 'dark'].includes(popup?.theme) && { theme: popup.theme }) };
}

const validRecord = ([key, record]) => isAccountKey(key) && isObject(record) && record.accountKey === key &&
  key.startsWith(`${record.program}:`) && programById(record.program) && typeof record.capturedAt === 'string';

// A file's text as a backup, or why it is not one. The file is the user's, but could be anything:
// only what a backup holds, in the shapes AwardOwl writes, gets through.
export function readBackup(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!isObject(data) || data.app !== BACKUP_APP) return { ok: false, error: t('这不是 AwardOwl 导出的备份文件。') };
  if (data.version !== BACKUP_VERSION) return { ok: false, error: t('这个文件来自另一个版本的 AwardOwl，没法导入。') };
  const incomplete = { ok: false, error: t('文件里的数据不完整，没有导入。') };
  if (!isObject(data.records) || !Object.entries(data.records).every(validRecord)) return incomplete;
  if (!isObject(data.series) || !Object.values(data.series).every(validAccountSeries)) return incomplete;
  // A series without its account (deleted before the export) is left out.
  const series = Object.fromEntries(Object.entries(data.series).filter(([key]) => Object.hasOwn(data.records, key)));
  return {
    ok: true,
    backup: {
      exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : null,
      records: data.records,
      series,
      settings: isObject(data.settings) ? data.settings : null,
      notified: isObject(data.notified) ? data.notified : {},
      language: LANGUAGE_PREFS.includes(data.language) ? data.language : null,
      popup: popupPrefs(data.popup),
    },
  };
}

// What restoring a backup leaves. A browser with no accounts yet takes the backup as it is,
// settings and the popup's preferences included ('replace'). One with accounts keeps its own
// settings and merges ('merge'): an account in both keeps the later read of the two, and the two
// histories become one; reminders sent in either count as sent.
export function restoredState(local, backup) {
  if (!Object.keys(local.records || {}).length) {
    return {
      mode: 'replace', records: backup.records, series: backup.series, notified: backup.notified,
      settings: backup.settings, language: backup.language, popup: backup.popup,
      added: Object.keys(backup.records).length, updated: 0, kept: 0,
    };
  }
  const records = { ...local.records };
  const series = { ...local.series };
  let added = 0;
  let updated = 0;
  let kept = 0;
  for (const [key, record] of Object.entries(backup.records)) {
    const mine = records[key];
    if (!mine) added += 1;
    else if (record.capturedAt > mine.capturedAt) updated += 1;
    else kept += 1;
    if (!mine || record.capturedAt > mine.capturedAt) records[key] = record;
    if (backup.series[key]) series[key] = mergedAccount(series[key], backup.series[key]);
  }
  return { mode: 'merge', records, series, notified: { ...backup.notified, ...local.notified }, added, updated, kept };
}
