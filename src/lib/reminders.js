// Decides which notifications are due. Pure: the caller shows them and saves `notified`.
//
// Unlike an exact "days left === 7" check, this catches up: if Chrome was closed on the
// day an award hit 7 days left, the reminder still fires the next time the check runs.
// Each (item, threshold) pair fires at most once.

import { amexMonthEnd } from './amex.js';
import { creditAmount, rewardEntries, rewardLabel } from './awards.js';
import { discoverToActivate } from './discover.js';
import { daysBetween, localDateOf, spanText } from './dates.js';
import { memberText } from './mask.js';
import { canSyncProgram, lastRefreshAt, programById } from './programs.js';
import { sectionShown, shownRecord } from './sections.js';
import { sameAccount } from './signed-in.js';
import { listed } from './chase.js';
import { listText, sentences, t } from './i18n.js';

const LOG_RETENTION_DAYS = 400;

function thresholdFor(daysLeft, thresholds) {
  return thresholds.find((days) => daysLeft <= days);
}

const leftText = (n, today, iso) => (n === 0 ? t('今天到期') : t('还剩 {span}', { span: (today && iso && spanText(today, iso)) || t('{n} 天', { n }) }));

// auto: each site's refresh status, whose signedInAccounts say whether a stale account's site is
// signed in as another account. due: how many reminders of each kind (award, points, amex-credits,
// discover-activate, stale) are due today, sent before or not, for the debug log.
export function dueReminders({ records, settings, notified, today, auto = {} }) {
  const log = { ...(notified || {}) };
  const notifications = [];
  const due = {};
  const thresholds = [...settings.reminderDays].sort((a, b) => a - b);

  const fire = (key, title, message) => {
    const kind = key.split('|')[0];
    due[kind] = (due[kind] || 0) + 1;
    if (log[key]) return;
    log[key] = today;
    notifications.push({ id: key, title, message });
  };

  // The parts of a card the user turned off are not reminded (lib/sections.js).
  for (const r of Object.values(records || {}).map((record) => shownRecord(record))) {
    if (!canSyncProgram(settings, r.program)) continue;
    const program = programById(r.program);
    const who = r.account?.memberSuffix ? ` ${memberText(r.account.memberSuffix)}` : '';
    const title = `${r.programName}${who}`;

    for (const a of rewardEntries(r)) {
      if (!a.expiresAt) continue;
      const left = daysBetween(today, a.expiresAt);
      if (left < 0) continue;
      const threshold = thresholdFor(left, thresholds);
      if (threshold === undefined) continue;
      const key = `award|${r.accountKey}|${a.id}|${threshold}`;
      const remaining = leftText(left, today, a.expiresAt);
      if (a.amount == null) {
        const expiry = a.deadlineLabel ? `${t(a.deadlineLabel)} ${a.expiresAt}` : t('在 {date} 过期', { date: a.expiresAt });
        fire(key, t('{title}：券快过期', { title }), t('{what} {when}（{left}）', { what: t(a.label), when: expiry, left: remaining }));
      } else {
        fire(key, t('{title}：旅行额度快到期', { title }),
          t('{what} · {when}（{left}）', { what: rewardLabel(a), when: `${t(a.deadlineLabel || '到期')} ${a.expiresAt}`, left: remaining }));
      }
    }

    if (r.points?.expiresAt) {
      const left = daysBetween(today, r.points.expiresAt);
      const threshold = left >= 0 ? thresholdFor(left, thresholds) : undefined;
      if (threshold !== undefined) {
        const how = r.points.expiresInferred ? t('（按最后活动 {date} 推算）', { date: r.points.lastActivity }) : '';
        const label = program?.balanceLabel || t('积分');
        // Only part of the balance expires then (JAL): how many.
        const { expiringBalance: part, balance } = r.points;
        const what = part != null && part < balance ? `${part.toLocaleString('en-US')} ${label}` : label;
        fire(`points|${r.accountKey}|${r.points.expiresAt}|${threshold}`, t('{title}：{label}快过期', { title, label }),
          `${t('{label}在 {date} 过期，{left}', { label: what, date: r.points.expiresAt, left: leftText(left, today, r.points.expiresAt) })}${how}`);
      }
    }

    // A card's monthly credits, once a month, in its last days: one notification for all of them.
    const monthEnd = amexMonthEnd(r, today);
    if (monthEnd) {
      const { month, deadline, left, unused, unsynced } = monthEnd;
      const parts = unused.map((c) => t('{name} 还剩 {amount}', { name: c.name, amount: creditAmount({ amount: c.amount, currency: 'USD' }) }));
      if (unsynced.length) parts.push(t('{names} 本月还没同步，不知道用了没有', { names: listText(unsynced) }));
      const how = unsynced.length ? t('点这里打开 Benefits 页看一眼。') : '';
      fire(`amex-credits|${r.accountKey}|${month}`, t('{title}：本月额度快截止', { title }),
        sentences([t('{parts}。{date} 截止（{left}）。', { parts: parts.join(t('；')), date: deadline, left: leftText(left, today, deadline) }), how]));
    }

    // A Discover card's 5% this quarter, read as not activated: once a quarter. Not activated, the
    // quarter's categories earn the card's base rate only.
    const activate = discoverToActivate(r, today);
    if (activate) {
      const what = `${t('{quarter} 5% 返现', { quarter: activate.quarter.split(' ').pop() })}${activate.categories ? t('（{note}）', { note: activate.categories }) : ''}`;
      fire(`discover-activate|${r.accountKey}|${activate.quarter}`, t('{title}：本季 5% 还没激活', { title }),
        t('{what}还没激活，不激活只有基础返现。点这里打开 Capital One 激活。', { what }));
    }

    const base = lastRefreshAt(r) || r.capturedAt;
    const baseDay = base ? localDateOf(base) : null;
    // A Chase card gone from its list (chase.js markMissingChaseCards) can't be read again.
    if (baseDay && listed(r)) {
      const age = daysBetween(baseDay, today);
      if (age >= settings.staleDays) {
        const dataLabel = program?.tracksAwards === false || !sectionShown(r, 'awards')
          ? (r.points ? t('{label}余额', { label: program.balanceLabel || t('积分') }) : t('{name} 账户数据', { name: program.name })) : t('券列表');
        // Its site signed in as another of the user's accounts: the card's refresh icon switches first.
        const signedIn = auto?.[r.program]?.signedInAccounts || [];
        const elsewhere = signedIn.length && !signedIn.some((key) => sameAccount(key, r.accountKey));
        const how = elsewhere ? t('网站当前登录的是别的账户，打开插件点这张卡的刷新图标，切换账户后再抓。') : t('打开插件点刷新图标再抓一次。');
        fire(`stale|${r.accountKey}|${base}`, t('{title}：该刷新了', { title }), t('{what}已经 {n} 天没更新，{how}', { what: dataLabel, n: age, how }));
      }
    }
  }

  for (const [key, day] of Object.entries(log)) {
    if (daysBetween(day, today) > LOG_RETENTION_DAYS) delete log[key];
  }
  return { notifications, notified: log, due };
}
