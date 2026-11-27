// Pure functions for merging captures and building the popup view. No chrome.* here.

import { amexMonthEnd } from './amex.js';
import { balanceAmount } from './balances.js';
import { listed } from './chase.js';
import { daysBetween, localDateOf } from './dates.js';
import { withMemberNumber } from './member-suffix.js';
import { accountGroup, canSyncProgram, lastRefreshAt, pointsExpiryExempt, programById, selectedPrograms } from './programs.js';
import { sectionEntries, sectionShown, shownRecord } from './sections.js';
import { withRead } from './series.js';

export const DEFAULT_SETTINGS = Object.freeze({
  reminderDays: [180, 60, 7], staleDays: 30, autoCapture: true, syncPrograms: [], notifications: true,
});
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
  const syncPrograms = selectedPrograms(s).map((program) => program.id);
  // Refresh on visit and system notifications are on unless the user turned them off (the toolbar
  // badge stays either way). Refresh on visit only reads a site that shows the user signed in, and
  // only once the user has granted the site's permission (the first one-click asks for it).
  const autoCapture = typeof s.autoCapture === 'boolean' ? s.autoCapture : DEFAULT_SETTINGS.autoCapture;
  const notifications = s.notifications !== false;
  return { reminderDays, staleDays, autoCapture, syncPrograms, notifications };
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

// record.hidden: the parts of the account's card the user turned off (lib/sections.js). Kept across
// reads.
export function mergeRecord(prev, next) {
  const tookAwards = next.sourcePage === 'awards';
  if (!prev) {
    const { memberNumber, ...account } = next.account || {};
    return {
      ...next,
      ...(next.account && { account: withMemberNumber(account, memberNumber) }),
      ...stamped(next),
      ...(next.credits && { credits: Object.fromEntries(Object.entries(next.credits).map(([kind, { zeroConfirmed, ...credit }]) => [kind, credit])) }),
      awards: tookAwards ? next.awards : [],
      awardsCapturedAt: tookAwards ? next.capturedAt : null,
    };
  }
  const prevPoints = prev.points || {};
  // A 0 where a balance was stored waits for a second read that shows it too: a page that drew its 0
  // before the number loaded is likelier than every point gone at once, and a 0 turns the points'
  // expiry reminders off. Until then the stored balance stays, with its read time (so it can show as
  // old); zeroSeenAt says when the 0 was read.
  const zeroUnconfirmed = next.points?.balance === 0 && prevPoints.balance > 0 && !prevPoints.zeroSeenAt;
  if (zeroUnconfirmed) next = { ...next, points: { ...next.points, balance: null } };
  const nextPoints = next.points || {};
  const zeroSeenAt = zeroUnconfirmed ? next.capturedAt : nextPoints.balance == null ? prevPoints.zeroSeenAt : null;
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
  // A card read by itself (a follow-up, a visit) keeps the group its list read gave it.
  const previousGroup = programById(prev.program)?.groupsCards ? prev.groupAt ?? prev.capturedAt : null;
  const declared = new Set((programById(next.program)?.balances || []).map(({ key }) => key));
  for (const [kind, snapshot] of Object.entries(next.credits || {})) {
    const stored = credits[kind];
    // A declared balance (TravelBank, Bilt Cash, ...) read as 0 where one was stored waits for a
    // second read, as the points do: its page drew $0.00 before the amount came in (United's
    // TravelBank, November 2026). Until then the credit stays as it was, dated rows included.
    // A 0 the page says in words (zeroConfirmed: "you have no PlusPoints") is taken at once.
    if (declared.has(kind) && balanceAmount(snapshot?.balance) === 0 && !snapshot.zeroConfirmed && balanceAmount(stored?.balance) > 0
      && !stored.zeroSeenAt) {
      credits[kind] = { ...stored, zeroSeenAt: next.capturedAt };
      continue;
    }
    const { zeroSeenAt, zeroConfirmed, ...rest } = { ...stored, ...snapshot };
    // A balance read again (the 0 confirmed, or another amount) ends the wait; a read without one keeps it.
    credits[kind] = snapshot?.balance == null && zeroSeenAt ? { ...rest, zeroSeenAt } : rest;
  }
  return {
    ...prev,
    ...next,
    ...stamped(next, prev),
    ...(previousGroup && { groupAt: next.groupAt ?? previousGroup }),
    // The whole member number (an airline's or hotel's, shown whole on some page) is kept from the
    // read that saw it, while it still ends in the account's suffix.
    account: withMemberNumber({
      memberSuffix: next.account?.memberSuffix ?? prev.account?.memberSuffix ?? null,
      tier,
      status: next.account?.status ?? prev.account?.status ?? null,
    }, next.account?.memberNumber ?? prev.account?.memberNumber),
    points: {
      balance: nextPoints.balance ?? prevPoints.balance ?? null,
      lastActivity: activitySource.lastActivity ?? null,
      expiresAt: expiryExempt ? null : activitySource.expiresAt ?? null,
      expiresInferred: !expiryExempt && Boolean(activitySource.expiresInferred),
      // How many of the points expire on that date, where the site lists them by date (JAL).
      ...(!expiryExempt && activitySource.expiresAt && activitySource.expiringBalance != null && { expiringBalance: activitySource.expiringBalance }),
      ...(accountExpiryExempt && { expiryExempt: true }),
      ...(zeroSeenAt && { zeroSeenAt }),
    },
    // The awards page is the only source for awards, and a new capture of it replaces the old list.
    awards: tookAwards ? next.awards : prev.awards || [],
    awardsCapturedAt: tookAwards ? next.capturedAt : prev.awardsCapturedAt ?? null,
    ...(Object.keys(credits).length && { credits }),
  };
}

// Picks which stored record a new capture belongs to. another: the user signed in to add another
// account (login-wait.js), so a record saved before its member number was known may be someone else's.
function targetKey(records, record, another) {
  const sameProgram = Object.keys(records).filter((k) => records[k].program === record.program);
  const defaultKey = `${record.program}:default`;
  if (record.account?.memberSuffix) {
    // First time we see the member number: adopt the record saved before we knew it.
    if (!another && !records[record.accountKey] && records[defaultKey] && sameProgram.length === 1) return { key: record.accountKey, from: defaultKey };
    return { key: record.accountKey, from: record.accountKey };
  }
  // No member number this time: if there is only one account for this program, it must be that one.
  if (sameProgram.length === 1) return { key: sameProgram[0], from: sameProgram[0] };
  return { key: defaultKey, from: defaultKey };
}

// A member number not seen before is a new account: a record of its own, added with nothing asked.
// another: see targetKey.
export function applyCapture(records, series, record, overview, { another = false } = {}) {
  const all = { ...(records || {}) };
  const allSeries = { ...(series || {}) };
  const { key, from } = targetKey(all, record, another);
  const before = all[from] || null;
  const seriesBefore = allSeries[from];
  const shortRead = overview?.saved?.after;
  const shortKey = shortRead?.accountKey;
  const shortSuffix = shortRead?.account?.memberSuffix;
  const suffix = record.account?.memberSuffix;
  const promote = shortSuffix?.length === 4 && suffix?.length === 5 && suffix.endsWith(shortSuffix) &&
    shortRead.program === record.program && all[shortKey]?.capturedAt === shortRead.capturedAt;
  let previous = before;
  // A record found under the shorter ending is that account, read earlier in this same run: the
  // user's choices for it (hidden) come along.
  const shortRecord = promote ? all[shortKey] : null;
  const hidden = before?.hidden ?? shortRecord?.hidden;
  if (from !== key) {
    delete allSeries[from];
    if (seriesBefore) allSeries[key] = seriesBefore;
  }
  if (promote) {
    // The two pages belong to this refresh tab. Transfer only what it actually read,
    // since a record from an earlier run with the short ending could belong to another account.
    const overviewRead = { ...overview.record, accountKey: key, account: { ...overview.record.account, memberSuffix: suffix } };
    previous = mergeRecord(before, overviewRead);
    allSeries[key] = withRead(allSeries[key], overviewRead, before, previous);
    delete all[shortKey];
    delete allSeries[shortKey];
    const oldShort = overview.saved.before;
    if (oldShort) all[oldShort.accountKey] = oldShort;
    if (oldShort && overview.saved.seriesBefore) allSeries[oldShort.accountKey] = overview.saved.seriesBefore;
  }
  const merged = mergeRecord(previous, { ...record, accountKey: key, ...(hidden?.length && { hidden }) });
  if (from !== key) delete all[from];
  all[key] = merged;
  const accountSeries = withRead(allSeries[key], record, previous, merged);
  if (accountSeries) allSeries[key] = accountSeries;
  return {
    records: all, series: allSeries,
    // seriesBefore: the account's series before this read, to put back if a later page of the run
    // shows the read was another account's (promote, above).
    saved: { before, after: merged, ...(seriesBefore && { seriesBefore }), ...(promote && { replacedKey: shortKey }) },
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
// points that do expire. Soonest first. Parts of a card the user turned off are left out.
function datedItems(accounts) {
  const all = [];
  for (const acc of accounts) {
    const items = [...acc.awards.filter(({ daysLeft, section }) => daysLeft != null && daysLeft >= 0 && sectionShown(acc, section)),
      ...acc.monthEndCredits];
    const { points, pointsDaysLeft } = acc;
    const program = programById(acc.program);
    if (pointsDaysLeft != null && pointsDaysLeft >= 0 && (points.balance == null || points.balance > 0) &&
        !pointsExpiryExempt(program, acc.account?.tier, points)) {
      items.push({
        id: null,
        type: 'points',
        // In Chinese: the worker builds this, the popup shows it in its own language (awards.js rewardParts).
        label: program?.balanceWord || '积分',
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
    const key = accountGroup(account) ?? account.accountKey;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(account);
  }
  return [...groups.values()];
}

// Every stored account, whoever's it is: the popup shows them all.
export function buildDashboard(records, settings, today) {
  const saved = Object.values(records || {});
  const accounts = saved
    .filter((record) => canSyncProgram(settings, record.program))
    .map((r) => {
      // Every entry, a hidden part's too (the card shows it while its parts are being chosen); the
      // summary and the count leave those out (datedItems).
      const awards = sectionEntries(r)
        .map((a) => {
          const daysLeft = a.expiresAt ? daysBetween(today, a.expiresAt) : null;
          return { ...a, daysLeft, urgency: urgencyOf(daysLeft) };
        })
        .sort((a, b) => rank(a) - rank(b) || String(a.expiresAt).localeCompare(String(b.expiresAt)));
      // Monthly credits not used up, in their month's last days (amexMonthEnd): in the summary and
      // the toolbar count then, and only then. One not read this month is only in the reminder.
      const shown = shownRecord(r);
      const monthEnd = amexMonthEnd(shown, today);
      const monthEndCredits = (monthEnd?.unused || []).map(({ name, amount }) => ({
        id: null, type: 'amex-credit', label: name, amount, currency: 'USD',
        expiresAt: monthEnd.deadline, daysLeft: monthEnd.left, urgency: urgencyOf(monthEnd.left),
      }));
      const refreshDay = localDateOf(lastRefreshAt(r));
      const refreshAge = refreshDay ? daysBetween(refreshDay, today) : null;
      return {
        ...r,
        awards,
        monthEndCredits,
        refreshAge,
        // A Chase card gone from its list (chase.js markMissingChaseCards) can't be read again.
        stale: listed(r) && (refreshAge == null || refreshAge >= settings.staleDays),
        pointsDaysLeft: shown.points?.expiresAt ? daysBetween(today, shown.points.expiresAt) : null,
      };
    })
    .sort((a, b) => a.accountKey.localeCompare(b.accountKey));
  // The toolbar count: the same items as the summary, points included.
  const expiringSoon = upcomingCount(upcomingExpirationsFor(accounts));
  return { accounts, hasSavedAccounts: saved.length > 0, expiringSoon, settings, today };
}
