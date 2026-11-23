// Decides whether a visit to a site should read it now. Pure: no chrome.* here.

import { localDateOf } from './dates.js';
import { canSyncProgram, lastRefreshAt } from './programs.js';
import { sameAccount } from './signed-in.js';
import { listed } from './chase.js';

// The program's records a read now would refresh: the accounts the site was last signed in as,
// when that is known (several of the user's accounts can share a site, lib/signed-in.js), since a
// read gets only those; else every account of the program.
function signedInRecords(records, auto, program) {
  // A Chase card gone from its list (chase.js markMissingChaseCards) is not read again.
  const mine = Object.values(records || {}).filter((r) => r.program === program && listed(r));
  const keys = auto?.lastResult === 'login-needed' ? [] : auto?.signedInAccounts || [];
  const current = mine.filter((r) => keys.some((key) => sameAccount(key, r.accountKey)));
  return current.length ? current : mine;
}

// For the "refresh when I open hyatt.com" switch (settings.autoCapture): at most once per
// local calendar day, so the first signed-in visit each day refreshes. Due when neither a
// refresh attempt nor an awards capture happened today. An attempt that found the site signed out,
// followed by a read that showed the user signed in (auto.signedInAt), does not count: it read
// nothing, and the user has signed in since.
export function shouldRefreshOnVisit({ records, settings, auto, now = Date.now(), program = 'hyatt' }) {
  if (!settings?.autoCapture) return { due: false, reason: 'off' };
  if (!canSyncProgram(settings, program)) return { due: false, reason: 'not-selected' };
  const attempt = auto?.signedInAt && auto.signedInAt > (auto.lastAttemptAt || '') ? null : auto?.lastAttemptAt;
  const days = [attempt, ...signedInRecords(records, auto, program).map(lastRefreshAt)]
    .filter(Boolean)
    .map(localDateOf)
    .filter(Boolean);
  if (days.includes(localDateOf(now))) return { due: false, reason: 'today' };
  return { due: true, reason: days.length ? 'stale' : 'never' };
}
