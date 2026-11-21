// Decides which notifications are due. Pure: the caller shows them and saves `notified`.
//
// Unlike an exact "days left === 7" check, this catches up: if Chrome was closed on the
// day an award hit 7 days left, the reminder still fires the next time the check runs.
// Each (item, threshold) pair fires at most once.

import { rewardEntries, rewardLabel } from './awards.js';
import { daysBetween, localDateOf, spanText } from './dates.js';
import { lastRefreshAt, programById } from './programs.js';
import { trackedUnitedRecord, unitedTrackers } from './united-tracking.js';

const LOG_RETENTION_DAYS = 400;

function thresholdFor(daysLeft, thresholds) {
  return thresholds.find((t) => daysLeft <= t);
}

const leftText = (n, today, iso) => (n === 0 ? '今天到期' : `还剩 ${(today && iso && spanText(today, iso)) || `${n} 天`}`);

export function dueReminders({ records, settings, notified, today }) {
  const log = { ...(notified || {}) };
  const notifications = [];
  const thresholds = [...settings.reminderDays].sort((a, b) => a - b);

  const fire = (key, title, message) => {
    if (log[key]) return;
    log[key] = today;
    notifications.push({ id: key, title, message });
  };

  for (const record of Object.values(records || {})) {
    if (record.program === 'united' && !unitedTrackers(settings).length) continue;
    const r = trackedUnitedRecord(record, settings);
    const program = programById(r.program);
    const who = r.account?.memberLast4 ? ` ··${r.account.memberLast4}` : '';
    const title = `${r.programName}${who}`;

    for (const a of rewardEntries(r)) {
      if (!a.expiresAt) continue;
      const left = daysBetween(today, a.expiresAt);
      if (left < 0) continue;
      const t = thresholdFor(left, thresholds);
      if (t === undefined) continue;
      const key = `award|${r.accountKey}|${a.id}|${t}`;
      if (a.amount == null) {
        const expiry = a.deadlineLabel ? `${a.deadlineLabel} ${a.expiresAt}` : `在 ${a.expiresAt} 过期`;
        fire(key, `${title}：券快过期`, `${a.label} ${expiry}（${leftText(left, today, a.expiresAt)}）`);
      } else {
        fire(key, `${title}：旅行额度快到期`, `${rewardLabel(a)} · ${a.deadlineLabel || '到期'} ${a.expiresAt}（${leftText(left, today, a.expiresAt)}）`);
      }
    }

    if (r.points?.expiresAt) {
      const left = daysBetween(today, r.points.expiresAt);
      const t = left >= 0 ? thresholdFor(left, thresholds) : undefined;
      if (t !== undefined) {
        const how = r.points.expiresInferred ? `（按最后活动 ${r.points.lastActivity} 推算）` : '';
        const label = program?.balanceLabel || '积分';
        fire(`points|${r.accountKey}|${r.points.expiresAt}|${t}`, `${title}：${label}快过期`, `${label}在 ${r.points.expiresAt} 过期，${leftText(left, today, r.points.expiresAt)}${how}`);
      }
    }

    const base = lastRefreshAt(r) || r.capturedAt;
    const baseDay = base ? localDateOf(base) : null;
    if (baseDay) {
      const age = daysBetween(baseDay, today);
      if (age >= settings.staleDays) {
        const dataLabel = program?.tracksAwards === false
          ? (r.points ? '里程余额' : 'United 账户数据') : '券列表';
        fire(`stale|${r.accountKey}|${base}`, `${title}：该刷新了`, `${dataLabel}已经 ${age} 天没更新，点插件里的「一键抓取」再抓一次。`);
      }
    }
  }

  for (const [key, day] of Object.entries(log)) {
    if (daysBetween(day, today) > LOG_RETENTION_DAYS) delete log[key];
  }
  return { notifications, notified: log };
}
