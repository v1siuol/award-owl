// Pure functions for merging captures and building the popup view. No chrome.* here.

import { rewardEntries } from './awards.js';
import { chaseAccountGroup, listed } from './chase.js';
import { daysBetween, localDateOf } from './dates.js';
import { currentProfileOf, normalizeProfiles, profileIdOf } from './profiles.js';
import { canSyncProgram, lastRefreshAt, pointsExpiryExempt, programById, selectedPrograms } from './programs.js';

export const DEFAULT_SETTINGS = Object.freeze({
  reminderDays: [180, 60, 7], staleDays: 30, autoCapture: true, autoRefreshDays: 0, syncPrograms: [], notifications: true,
});
export const MAX_AUTO_REFRESH_DAYS = 90;
export const HISTORY_LIMIT = 25;
export const UPCOMING_EXPIRY_DAYS = 60;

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
  // Refresh on visit and system notifications are on unless the user turned them off (the toolbar
  // badge stays either way). Refresh on visit only reads a site that shows the user signed in, and
  // only once the user has granted the site's permission (the first one-click asks for it).
  const autoCapture = typeof s.autoCapture === 'boolean' ? s.autoCapture : DEFAULT_SETTINGS.autoCapture;
  const notifications = s.notifications !== false;
  return { reminderDays, staleDays, autoCapture, autoRefreshDays, syncPrograms, notifications };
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

// record.progressOff: the user does not track this account's tier progress (its card's menu). The
// progress stays stored, but is not shown, reported or exported, and pages read only for it are
// skipped (programs.js progressOnly). Kept across reads like the profile.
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
  // The latest Account Activity capture is the truth: it replaces the stored date even when that
  // date is later, since the activity list is the only source for it. Captures from other pages
  // never carry activity, so they keep what is stored.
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
  const previousChaseGroup = chaseAccountGroup(prev);
  for (const [kind, snapshot] of Object.entries(next.credits || {})) {
    credits[kind] = { ...credits[kind], ...snapshot };
  }
  return {
    ...prev,
    ...next,
    ...stamped(next, prev),
    // A partial Chase refresh updates the balance while keeping the last known card group.
    ...(previousChaseGroup && { chaseGroupAt: next.chaseGroupAt ?? previousChaseGroup }),
    account: {
      memberSuffix: next.account?.memberSuffix ?? prev.account?.memberSuffix ?? null,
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
  if (record.account?.memberSuffix) {
    // First time we see the member number: adopt the record saved before we knew it.
    if (!records[record.accountKey] && records[defaultKey] && sameProgram.length === 1) return { key: record.accountKey, from: defaultKey };
    return { key: record.accountKey, from: record.accountKey };
  }
  // No member number this time: if there is only one account for this program, it must be that one.
  if (sameProgram.length === 1) return { key: sameProgram[0], from: sameProgram[0] };
  return { key: defaultKey, from: defaultKey };
}

// profile: whose a new account is (lib/profiles.js); an account already stored keeps its own.
export function applyCapture(records, history, record, overview, profile = null) {
  const all = { ...(records || {}) };
  const { key, from } = targetKey(all, record);
  const before = all[from] || null;
  const shortRead = overview?.saved?.after;
  const shortKey = shortRead?.accountKey;
  const shortSuffix = shortRead?.account?.memberSuffix;
  const suffix = record.account?.memberSuffix;
  const promote = shortSuffix?.length === 4 && suffix?.length === 5 && suffix.endsWith(shortSuffix) &&
    shortRead.program === record.program && all[shortKey]?.capturedAt === shortRead.capturedAt;
  let previous = before;
  // A record found under the shorter ending is that account, read earlier in this same run: the
  // user's choices for it (its profile, progressOff) come along.
  const shortRecord = promote ? all[shortKey] : null;
  const owner = before?.profile ?? shortRecord?.profile ?? profile;
  const progressOff = before?.progressOff ?? shortRecord?.progressOff;
  if (promote) {
    // The two pages belong to this refresh tab. Transfer only what it actually read,
    // since a record from an earlier run with the short ending could belong to another account.
    previous = mergeRecord(before, { ...overview.record, accountKey: key, account: { ...overview.record.account, memberSuffix: suffix } });
    delete all[shortKey];
    const oldShort = overview.saved.before;
    if (oldShort) all[oldShort.accountKey] = oldShort;
    history = history?.map((entry) => entry.accountKey === shortKey && entry.capturedAt === shortRead.capturedAt
      ? { ...entry, accountKey: key } : entry);
  }
  const merged = mergeRecord(previous, { ...record, accountKey: key, ...(owner && { profile: owner }), ...(progressOff && { progressOff }) });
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
  return {
    records: all, history: [entry, ...(history || [])].slice(0, HISTORY_LIMIT),
    saved: { before, after: merged, ...(promote && { replacedKey: shortKey }) },
  };
}

// One rule for "expiring soon" everywhere: the summary at the top, the badge colours on the
// cards and the toolbar count. Red within a week, orange within UPCOMING_EXPIRY_DAYS.
export function urgencyOf(daysLeft) {
  if (daysLeft == null) return 'unknown';
  if (daysLeft < 0) return 'expired';
  if (daysLeft <= 7) return 'critical';
  if (daysLeft <= UPCOMING_EXPIRY_DAYS) return 'soon';
  return 'ok';
}

const rank = (a) => (a.urgency === 'expired' ? 2 : a.urgency === 'unknown' ? 1 : 0);

// Everything across accounts that has not expired yet and has a date: awards and credits, and
// points that do expire. Soonest first.
function datedItems(accounts) {
  const all = [];
  for (const acc of accounts) {
    const items = acc.awards.filter(({ daysLeft }) => daysLeft != null && daysLeft >= 0);
    const { points, pointsDaysLeft } = acc;
    const program = programById(acc.program);
    if (pointsDaysLeft != null && pointsDaysLeft >= 0 && (points.balance == null || points.balance > 0) &&
        !pointsExpiryExempt(program, acc.account?.tier, points)) {
      items.push({
        id: null,
        type: 'points',
        label: program?.balanceLabel || '积分',
        balance: points.balance,
        expiresAt: points.expiresAt,
        expiresInferred: points.expiresInferred,
        daysLeft: pointsDaysLeft,
        urgency: urgencyOf(pointsDaysLeft),
      });
    }
    for (const item of items) {
      all.push({ item, accountKey: acc.accountKey, program: acc.program, programName: acc.programName, memberSuffix: acc.account?.memberSuffix });
    }
  }
  return all.sort((a, b) => a.item.daysLeft - b.item.daysLeft);
}

// Two entries that read the same (two Cat 1-4 certificates expiring the same day in one account).
const sameEntry = ({ item }) => [item.type, item.label, item.amount, item.currency, item.quantity, item.balance,
  item.expiresAt, item.deadlineLabel, item.expiresInferred].join('|');

// What expires within UPCOMING_EXPIRY_DAYS, soonest first, identical entries of one account as one
// line with a count: [{ item, count, accountKey, programName, memberSuffix }].
export function upcomingExpirationsFor(accounts) {
  const lines = new Map();
  for (const entry of datedItems(accounts).filter(({ item }) => item.daysLeft <= UPCOMING_EXPIRY_DAYS)) {
    const key = `${entry.accountKey}|${sameEntry(entry)}`;
    const line = lines.get(key);
    if (line) line.count += 1;
    else lines.set(key, { ...entry, count: 1 });
  }
  return [...lines.values()];
}

export const upcomingCount = (upcoming) => upcoming.reduce((n, { count }) => n + count, 0);

// The first thing to expire after UPCOMING_EXPIRY_DAYS, for "nothing soon; next is …".
export const nextExpirationFor = (accounts) =>
  datedItems(accounts).find(({ item }) => item.daysLeft > UPCOMING_EXPIRY_DAYS) || null;

// Accounts whose data is older than the stale period (or was never fully read): the summary can
// miss what expires there, so it says so instead of reassuring.
export const staleAccountsFor = (accounts) => accounts.filter((acc) => acc.stale);

export function accountGroupsForDisplay(accounts) {
  const groups = new Map();
  for (const account of accounts) {
    const chaseGroup = chaseAccountGroup(account);
    const key = chaseGroup ? `chase@${chaseGroup}` : account.accountKey;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(account);
  }
  return [...groups.values()];
}

// profiles / profile: only that profile's accounts (lib/profiles.js); without one, everyone's.
export function buildDashboard(records, settings, today, { profiles = null, profile = null } = {}) {
  const saved = Object.values(records || {})
    .map((record) => (profiles ? { ...record, profile: profileIdOf(record, profiles) } : record))
    .filter((record) => !profile || record.profile === profile);
  const accounts = saved
    .filter((record) => canSyncProgram(settings, record.program))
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
        // A Chase card gone from its list (chase.js markMissingChaseCards) can't be read again.
        stale: listed(r) && (refreshAge == null || refreshAge >= settings.staleDays),
        pointsDaysLeft: r.points?.expiresAt ? daysBetween(today, r.points.expiresAt) : null,
      };
    })
    .sort((a, b) => a.accountKey.localeCompare(b.accountKey));
  // The toolbar count: the same items as the summary, points included.
  const expiringSoon = upcomingCount(upcomingExpirationsFor(accounts));
  return { accounts, hasSavedAccounts: saved.length > 0, expiringSoon, settings, today };
}

// The popup's view with profiles (lib/profiles.js): the current profile's dashboard, plus
// allAccounts (every profile's, to tell who a site is signed in as), anySavedAccounts, and
// profileStats (per profile: its cards as the main page shows them, a Chase sign-in's cards as one;
// how many of those are out of date; what expires soon).
export function profileDashboard(records, settings, today, profileList, current) {
  const profiles = normalizeProfiles(profileList);
  const currentProfile = currentProfileOf(current, profiles);
  const view = (profile) => buildDashboard(records, settings, today, { profiles, profile });
  const everyone = view(null);
  const profileStats = Object.fromEntries(profiles.map(({ id }) => {
    const { accounts, expiringSoon } = view(id);
    const cards = accountGroupsForDisplay(accounts);
    return [id, { accounts: cards.length, stale: cards.filter((card) => card.some((acc) => acc.stale)).length, expiringSoon }];
  }));
  return {
    ...view(currentProfile), allAccounts: everyone.accounts, anySavedAccounts: everyone.hasSavedAccounts, profiles, currentProfile, profileStats,
  };
}
