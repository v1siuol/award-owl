// Pure functions for merging captures and building the popup view. No chrome.* here.

import { rewardEntries } from './awards.js';
import { daysBetween, localDateOf } from './dates.js';
import { lastRefreshAt, pointsExpiryExempt, programById, selectedPrograms } from './programs.js';
import { trackedUnitedRecord, unitedTrackers } from './united-tracking.js';

export const DEFAULT_SETTINGS = Object.freeze({
  reminderDays: [180, 60, 7], staleDays: 30, autoCapture: false, autoRefreshDays: 0, syncPrograms: [],
  unitedTrackers: unitedTrackers(),
});
export const MAX_AUTO_REFRESH_DAYS = 90;
export const HISTORY_LIMIT = 25;
export const UPCOMING_EXPIRY_DAYS = 30;

export function normalizeSettings(input) {
  const s = input || {};
  const rawDays = Array.isArray(s.reminderDays)
    ? s.reminderDays
    : typeof s.reminderDays === 'string'
      ? s.reminderDays.split(/[^\d]+/)
      : [];
  let reminderDays = [...new Set(
    rawDays
      .filter((d) => d !== '' && d != null)
      .map(Number)
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 3650),
  )].sort((a, b) => b - a);
  if (!reminderDays.length) reminderDays = [...DEFAULT_SETTINGS.reminderDays];
  const stale = Number(s.staleDays);
  const staleDays = Number.isInteger(stale) && stale > 0 ? stale : DEFAULT_SETTINGS.staleDays;
  const refresh = Number(s.autoRefreshDays);
  const autoRefreshDays = Number.isInteger(refresh) && refresh > 0 ? Math.min(refresh, MAX_AUTO_REFRESH_DAYS) : 0;
  const syncPrograms = selectedPrograms(s).map((program) => program.id);
  return { reminderDays, staleDays, autoCapture: s.autoCapture === true, autoRefreshDays, syncPrograms, unitedTrackers: unitedTrackers(s) };
}

// When each piece was last read, so the popup can flag just the piece that is out of date:
// points balance, tier progress and United Premier progress (awards and credits keep their own).
function stamped(next, previous) {
  const progress = next.tierProgress;
  const sameYear = progress?.year === previous?.tierProgress?.year;
  return {
    ...(next.points?.balance != null && { pointsCapturedAt: next.capturedAt }),
    ...(progress && { tierProgress: { ...(sameYear && previous?.tierProgress), ...progress, capturedAt: next.capturedAt } }),
    ...(next.premierProgress && { premierProgress: { ...next.premierProgress, capturedAt: next.capturedAt } }),
  };
}

// Days since `timestamp` when that is at least `staleDays`, else null (fresh, or never read).
export function staleAge(timestamp, today, staleDays) {
  const day = localDateOf(timestamp);
  if (!day || !today) return null;
  const age = daysBetween(day, today);
  return age >= staleDays ? age : null;
}

export function mergeRecord(prev, next) {
  const tookAwards = next.sourcePage === 'awards';
  if (!prev) {
    return {
      ...next,
      ...stamped(next),
      awards: tookAwards ? next.awards : [],
      awardsCapturedAt: tookAwards ? next.capturedAt : null,
    };
  }
  const prevPoints = prev.points || {};
  const nextPoints = next.points || {};
  // The latest Account Activity capture is the truth: it replaces an older date even when that
  // date is later (e.g. one an earlier version wrongly took from a 0-point stay). Captures from
  // other pages never carry activity, so they keep what is stored.
  // A shown expiry takes priority over an inference based on the same activity.
  const previousActivity = prevPoints.lastActivity || '';
  const hasLatestActivity = nextPoints.lastActivity && (next.sourcePage === 'activity' ||
    nextPoints.lastActivity > previousActivity ||
    (nextPoints.lastActivity === previousActivity && (!prevPoints.expiresAt || prevPoints.expiresInferred)));
  const hasShownExpiry = nextPoints.expiresAt && !nextPoints.expiresInferred;
  const activitySource = hasLatestActivity || hasShownExpiry ? nextPoints : prevPoints;
  const tier = next.account?.tier ?? prev.account?.tier ?? null;
  const accountExpiryExempt = !hasShownExpiry && (nextPoints.expiryExempt ?? prevPoints.expiryExempt) === true;
  const expiryExempt = pointsExpiryExempt(programById(next.program), tier, { expiryExempt: accountExpiryExempt });
  const credits = { ...prev.credits };
  for (const [kind, snapshot] of Object.entries(next.credits || {})) {
    credits[kind] = { ...credits[kind], ...snapshot };
  }
  return {
    ...prev,
    ...next,
    ...stamped(next, prev),
    account: {
      memberLast4: next.account?.memberLast4 ?? prev.account?.memberLast4 ?? null,
      tier,
      status: next.account?.status ?? prev.account?.status ?? null,
    },
    points: {
      balance: nextPoints.balance ?? prevPoints.balance ?? null,
      lastActivity: activitySource.lastActivity ?? null,
      expiresAt: expiryExempt ? null : activitySource.expiresAt ?? null,
      expiresInferred: !expiryExempt && Boolean(activitySource.expiresInferred),
      ...(accountExpiryExempt && { expiryExempt: true }),
    },
    // The awards page is the only source for awards, and a new capture of it replaces the old list.
    awards: tookAwards ? next.awards : prev.awards || [],
    awardsCapturedAt: tookAwards ? next.capturedAt : prev.awardsCapturedAt ?? null,
    ...(Object.keys(credits).length && { credits }),
  };
}

// Picks which stored record a new capture belongs to.
function targetKey(records, record) {
  const sameProgram = Object.keys(records).filter((k) => records[k].program === record.program);
  const defaultKey = `${record.program}:default`;
  if (record.account?.memberLast4) {
    // First time we see the member number: adopt the record saved before we knew it.
    if (!records[record.accountKey] && records[defaultKey] && sameProgram.length === 1) return { key: record.accountKey, from: defaultKey };
    return { key: record.accountKey, from: record.accountKey };
  }
  // No member number this time: if there is only one account for this program, it must be that one.
  if (sameProgram.length === 1) return { key: sameProgram[0], from: sameProgram[0] };
  return { key: defaultKey, from: defaultKey };
}

export function applyCapture(records, history, record) {
  const all = { ...(records || {}) };
  const { key, from } = targetKey(all, record);
  const before = all[from] || null;
  const merged = mergeRecord(before, { ...record, accountKey: key });
  if (from !== key) delete all[from];
  all[key] = merged;
  const entry = {
    accountKey: key,
    capturedAt: record.capturedAt,
    sourcePage: record.sourcePage,
    source: record.captureSource || 'manual',
    url: record.url,
    awardCount: rewardEntries(record).length,
    balance: record.points?.balance ?? null,
  };
  return { records: all, history: [entry, ...(history || [])].slice(0, HISTORY_LIMIT), saved: { before, after: merged } };
}

export function urgencyOf(daysLeft) {
  if (daysLeft == null) return 'unknown';
  if (daysLeft < 0) return 'expired';
  if (daysLeft <= 7) return 'critical';
  if (daysLeft <= 60) return 'soon';
  return 'ok';
}

const rank = (a) => (a.urgency === 'expired' ? 2 : a.urgency === 'unknown' ? 1 : 0);
const isUpcoming = (days) => days != null && days >= 0 && days <= UPCOMING_EXPIRY_DAYS;

// Derive highlights in the popup from the account fields an older worker already provides.
export function upcomingExpirationsFor(accounts) {
  const upcoming = [];
  for (const acc of accounts) {
    const items = acc.awards.filter(({ daysLeft }) => isUpcoming(daysLeft));
    const { points, pointsDaysLeft } = acc;
    const program = programById(acc.program);
    if (isUpcoming(pointsDaysLeft) && (points.balance == null || points.balance > 0) &&
        !pointsExpiryExempt(program, acc.account?.tier, points)) {
      items.push({
        label: program?.balanceLabel || '积分',
        balance: points.balance,
        expiresAt: points.expiresAt,
        expiresInferred: points.expiresInferred,
        daysLeft: pointsDaysLeft,
        urgency: urgencyOf(pointsDaysLeft),
      });
    }
    for (const item of items) {
      upcoming.push({ item, programName: acc.programName, memberLast4: acc.account?.memberLast4 });
    }
  }
  return upcoming.sort((a, b) => a.item.daysLeft - b.item.daysLeft);
}

export function buildDashboard(records, settings, today) {
  const accounts = Object.values(records || {})
    .map((record) => trackedUnitedRecord(record, settings))
    .map((r) => {
      const awards = rewardEntries(r)
        .map((a) => {
          const daysLeft = a.expiresAt ? daysBetween(today, a.expiresAt) : null;
          return { ...a, daysLeft, urgency: urgencyOf(daysLeft) };
        })
        .sort((a, b) => rank(a) - rank(b) || String(a.expiresAt).localeCompare(String(b.expiresAt)));
      const refreshDay = localDateOf(lastRefreshAt(r));
      const refreshAge = refreshDay ? daysBetween(refreshDay, today) : null;
      return {
        ...r,
        awards,
        refreshAge,
        stale: refreshAge == null || refreshAge >= settings.staleDays,
        pointsDaysLeft: r.points?.expiresAt ? daysBetween(today, r.points.expiresAt) : null,
      };
    })
    .sort((a, b) => a.accountKey.localeCompare(b.accountKey));
  const expiringSoon = accounts.reduce((n, acc) => n + acc.awards.filter((a) => isUpcoming(a.daysLeft)).length, 0);
  return { accounts, expiringSoon, settings, today };
}
