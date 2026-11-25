// Signing in again, then reading: shared by the worker (background/login-wait.js) and the popup.
// Pure: no chrome.* here.
//
// session storage `loginWaits`: { [programId]: { status: 'waiting' | 'reading', tabId, expiresAt } }
// for every program whose site AwardOwl opened for the user to sign in to (Chase has its own
// flow, background/chase-login.js, and its own key).

import { CHASE, CHASE_LOGIN_ACTION } from './chase.js';
import { t } from './i18n.js';

export const LOGIN_WAIT_KEY = 'loginWaits';
export const LOGIN_WAIT_ALARM = 'login-wait';
export const LOGIN_WAIT_MS = 10 * 60 * 1000;

export const liveWait = (wait, now = Date.now()) =>
  (wait?.status === 'waiting' || wait?.status === 'reading') && wait.expiresAt > now;

// The waits still going, oldest first: [{ programId, ...wait }].
export function liveWaits(waits, now = Date.now()) {
  return Object.entries(waits || {})
    .filter(([, wait]) => liveWait(wait, now))
    .map(([programId, wait]) => ({ programId, ...wait }))
    .sort((a, b) => a.expiresAt - b.expiresAt);
}

// The button for a program whose sign-in expired: AwardOwl opens the site and reads it once the
// user has signed in.
export function loginAction(program, label = t('去登录')) {
  if (program.id === CHASE.id) return CHASE_LOGIN_ACTION;
  return { type: 'login', programId: program.id, label, detail: t('打开 {site}，登录后会自动读取。', { site: program.site }) };
}
