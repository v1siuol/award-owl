// Decides whether the opt-in background refresh should run now. Pure: no chrome.* here.

import { daysBetween, localDateOf } from './dates.js';
import { canSyncProgram, lastRefreshAt } from './programs.js';

// After any attempt (success or not), wait this long before trying again,
// so a logged-out account does not cause a tab to open every few hours.
export const RETRY_AFTER_HOURS = 20;
// Scheduled refreshes in a row that found the site signed out, after which they stop opening tabs
// for it. Signing in (and the read that follows) starts them again.
export const PAUSE_AFTER_LOGIN_FAILURES = 2;
export const refreshPaused = (auto) => (auto?.loginFailures ?? 0) >= PAUSE_AFTER_LOGIN_FAILURES;

// For the "refresh when I open hyatt.com" switch (settings.autoCapture): at most once per
// local calendar day, so the first signed-in visit each day refreshes. Due when neither a
// refresh attempt nor an awards capture happened today. An attempt that found the site signed out,
// followed by a read that showed the user signed in (auto.signedInAt), does not count: it read
// nothing, and the user has signed in since.
export function shouldRefreshOnVisit({ records, settings, auto, now = Date.now(), program = 'hyatt' }) {
  if (!settings?.autoCapture) return { due: false, reason: 'off' };
  if (!canSyncProgram(settings, program)) return { due: false, reason: 'not-selected' };
  const attempt = auto?.signedInAt && auto.signedInAt > (auto.lastAttemptAt || '') ? null : auto?.lastAttemptAt;
  const days = [attempt, ...Object.values(records || {}).filter((r) => r.program === program).map(lastRefreshAt)]
    .filter(Boolean)
    .map(localDateOf)
    .filter(Boolean);
  if (days.includes(localDateOf(now))) return { due: false, reason: 'today' };
  return { due: true, reason: days.length ? 'stale' : 'never' };
}

export function shouldAutoRefresh({ records, settings, auto, now = Date.now(), program = 'hyatt' }) {
  if (!settings?.autoRefreshDays) return { due: false, reason: 'off' };
  if (!canSyncProgram(settings, program)) return { due: false, reason: 'not-selected' };
  if (refreshPaused(auto)) return { due: false, reason: 'needs-login' };

  const lastAttempt = auto?.lastAttemptAt ? Date.parse(auto.lastAttemptAt) : NaN;
  if (Number.isFinite(lastAttempt) && now - lastAttempt < RETRY_AFTER_HOURS * 3600 * 1000) {
    return { due: false, reason: 'recent-attempt' };
  }

  const latest = Object.values(records || {})
    .filter((r) => r.program === program)
    .map(lastRefreshAt)
    .filter(Boolean)
    .sort()
    .pop();
  if (latest) {
    const age = daysBetween(localDateOf(latest), localDateOf(now));
    if (age < settings.autoRefreshDays) return { due: false, reason: 'fresh' };
    return { due: true, reason: 'stale' };
  }
  return { due: true, reason: 'never' };
}
