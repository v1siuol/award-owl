// Decides which notifications are due. Pure: the caller shows them and saves `notified`.
//
// Unlike an exact "days left === 7" check, this catches up: if Chrome was closed on the
// day an award hit 7 days left, the reminder still fires the next time the check runs.
// Each (item, threshold) pair fires at most once.

import { rewardEntries, rewardLabel } from './awards.js';
import { daysBetween, localDateOf, spanText } from './dates.js';
import { memberText } from './mask.js';
import { multipleProfiles, profileIdOf, profileName } from './profiles.js';
import { canSyncProgram, lastRefreshAt, programById } from './programs.js';
import { sameAccount } from './signed-in.js';
import { listed } from './chase.js';

const LOG_RETENTION_DAYS = 400;

function thresholdFor(daysLeft, thresholds) {
  return thresholds.find((t) => daysLeft <= t);
}

const leftText = (n, today, iso) => (n === 0 ? '今天到期' : `还剩 ${(today && iso && spanText(today, iso)) || `${n} 天`}`);

// profiles: with more than one, a title says whose account it is. auto: each site's refresh status,
// whose signedInAccounts say whether a stale account's site is signed in as another account.
export function dueReminders({ records, settings, notified, today, profiles = null, auto = {} }) {
  const log = { ...(notified || {}) };
  const notifications = [];
  const thresholds = [...settings.reminderDays].sort((a, b) => a - b);

  const fire = (key, title, message) => {
    if (log[key]) return;
    log[key] = today;
    notifications.push({ id: key, title, message });
  };

  for (const r of Object.values(records || {})) {
    if (!canSyncProgram(settings, r.program)) continue;
    const program = programById(r.program);
    const who = r.account?.memberSuffix ? ` ${memberText(r.account.memberSuffix)}` : '';
    const whose = multipleProfiles(profiles) ? `${profileName(profiles, profileIdOf(r, profiles))} · ` : '';
    const title = `${whose}${r.programName}${who}`;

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
    // A Chase card gone from its list (chase.js markMissingChaseCards) can't be read again.
    if (baseDay && listed(r)) {
      const age = daysBetween(baseDay, today);
      if (age >= settings.staleDays) {
        const dataLabel = program?.tracksAwards === false
          ? (r.points ? `${program.balanceLabel || '积分'}余额` : `${program.name} 账户数据`) : '券列表';
        // Its site signed in as another of the user's accounts: the card's refresh icon switches first.
        const signedIn = auto?.[r.program]?.signedInAccounts || [];
        const elsewhere = signedIn.length && !signedIn.some((key) => sameAccount(key, r.accountKey));
        const how = elsewhere ? '网站当前登录的是别的账户，打开插件点这张卡的刷新图标，切换账户后再抓。' : '打开插件点刷新图标再抓一次。';
        fire(`stale|${r.accountKey}|${base}`, `${title}：该刷新了`, `${dataLabel}已经 ${age} 天没更新，${how}`);
      }
    }
  }

  for (const [key, day] of Object.entries(log)) {
    if (daysBetween(day, today) > LOG_RETENTION_DAYS) delete log[key];
  }
  return { notifications, notified: log };
}
