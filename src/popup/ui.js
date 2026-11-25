// Popup state shared by every view, the popup-only preferences (theme, hidden numbers) and
// value formatting. Views change `ui` and call render(); popup.js supplies the renderer.

import { creditAmount, pointsCount, rewardParts } from '../lib/awards.js';
import { spanText } from '../lib/dates.js';
import { MASK, MEMBER_MASK, maskMoney, maskText, memberText } from '../lib/mask.js';
import { oneClickStatus } from '../lib/one-click-status.js';
import { applyOrder } from '../lib/order.js';
import { programById } from '../lib/programs.js';
import { LANGUAGE_KEY, languagePref, listText, setLanguage, t } from '../lib/i18n.js';

export const ui = {
  dashboard: null,
  status: null, // A display status or { captureResult } for a completed run.
  page: 'main', // 'main' or 'settings'
  busy: false,
  ownRun: false, // this popup is waiting for the one-click run it started
  runPrograms: null, // ids the run this popup started reads: their refresh icons turn
  chaseLogin: null,
  loginWaits: null, // session `loginWaits`: sites opened for signing in again (lib/login-wait.js)
  activeTabId: null, // the tab behind the popup (its id only: AwardOwl may not see its address)
  savingPrograms: false,
  masked: false,
  debugLog: null, // the debug log text while it is shown in settings
  pageOutline: null, // the current page's structure while it is shown in settings (views/settings.js)
  outlineHelp: null, // { note?, pages?, grant? }: where to look for it, from the same request
  openMenu: null, // account key whose "…" menu is open
  editing: null, // account key whose card is in edit mode, choosing its parts (views/account.js)
  summaryAccounts: null, // while a card is edited: the accounts the summary at the top keeps showing
  statusOpen: {}, // program name -> whether the user unfolded its changes in the result box
  notice: null, // { scope, kind, text }: feedback shown under the settings group it belongs to
  notifyCheck: null, // { scope, stage, os?, error? }: the notification check in progress (views/notifications.js)
};

let renderer = () => {};
export const setRenderer = (fn) => { renderer = fn; };
export const render = () => renderer();

export function statusForDisplay() {
  if (!ui.status?.captureResult) return ui.status;
  const status = ui.dashboard ? oneClickStatus(ui.status.captureResult, ui.dashboard.settings) : null;
  // Sites the run left out because their permission was taken back: named, with 重新授权.
  const revoked = (ui.status.revoked || []).map(programById).filter(Boolean);
  if (!status || !revoked.length) return status;
  return {
    ...status,
    kind: status.kind === 'ok' ? 'warn' : status.kind,
    details: [...status.details, { name: t('读取权限已收回'), text: listText(revoked.map((program) => program.name)) }],
    actions: [...status.actions, { type: 'regrant', label: t('重新授权并抓取'), programIds: revoked.map((program) => program.id) }],
  };
}

export const send = (msg) => chrome.runtime.sendMessage(msg);

export async function refresh() {
  const res = await send({ type: 'dashboard' });
  if (res?.ok) ui.dashboard = res.dashboard;
  render();
}

// Popup-only preferences live in the popup's own localStorage, read synchronously before the
// first render (no flash). Storage can be unavailable; the defaults apply then.
export function readPref(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function writePref(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

// The user's own order of the account cards (views/accounts.js), as account keys.
export function savedOrder() {
  try {
    const order = JSON.parse(readPref('accountOrder') || '[]');
    return Array.isArray(order) ? order.filter((key) => typeof key === 'string') : [];
  } catch {
    return [];
  }
}

// Appearance: follow the system (default), or force light or dark.
export const THEMES = [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']]; // labels: t() them where shown
export function savedTheme() {
  const theme = readPref('theme');
  return THEMES.some(([id]) => id === theme) ? theme : 'system';
}
export function applyTheme(theme) {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

// The interface language (lib/i18n.js): 'auto' (Chrome's language), 'zh' or 'en'. Kept in
// chrome.storage.local, where the worker reads it too, for what it words (notifications, results).
export const LANGUAGES = [['auto', '跟随浏览器'], ['zh', '中文'], ['en', 'English']];
ui.languagePref = 'auto';
export function applyLanguage(pref) {
  ui.languagePref = languagePref(pref);
  document.documentElement.lang = setLanguage(ui.languagePref) === 'en' ? 'en' : 'zh-CN';
}
export async function setLanguagePref(pref) {
  applyLanguage(pref);
  render();
  await chrome.storage.local.set({ [LANGUAGE_KEY]: ui.languagePref }).catch((err) => showError(err));
}

// "Hide numbers" mode for screenshots and sharing (see src/lib/mask.js), remembered like the theme.
ui.masked = readPref('masked') === '1';
export function setMasked(on) {
  ui.masked = on;
  writePref('masked', on ? '1' : '0');
  render();
}

export const fmtNumber = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));
// Values that identify the member or show what they hold.
export const shownNumber = (n) => (ui.masked && n != null ? '•••••' : fmtNumber(n));
export const shownMoney = (money) => (ui.masked ? maskMoney(creditAmount(money)) : creditAmount(money));
export const shownMember = (suffix) => (ui.masked ? MEMBER_MASK : suffix);
export const shownText = (text) => (ui.masked ? maskText(text) : text);

// An award's name and value as shown: an amount, or a batch of points ("PlusPoints 40 点"), masked
// in hide-numbers mode; a count of passes is not.
export function shownReward(award) {
  const { name, value } = rewardParts(award);
  if (award.amount != null) return { name, value: shownMoney(award) };
  if (ui.masked && pointsCount(award)) return { name, value: t('{n} 点', { n: MASK }) };
  return { name, value };
}

// How an account is named after its program: "尾号 6789A". With numbers hidden an ending says
// nothing, so it is left out, and where a site has several accounts they are told apart as
// "账户 1", "账户 2", in the order their cards are shown, counting those with a member number (the
// ones that would show one). A card of a sign-in that holds several (Chase, BofA, Discover) goes by
// its line in that sign-in's card.
export function shownAccount(accountKey, suffix) {
  if (!ui.masked) return suffix ? memberText(suffix) : null;
  const [program] = accountKey.split(':');
  if (programById(program)?.groupsCards) return null;
  const keys = applyOrder(ui.dashboard?.accounts || [], savedOrder())
    .filter((acc) => acc.program === program && acc.account?.memberSuffix).map((acc) => acc.accountKey);
  return keys.length > 1 && keys.includes(accountKey) ? t('账户 {n}', { n: keys.indexOf(accountKey) + 1 }) : null;
}

export function badgeText(a) {
  if (a.daysLeft == null) return t('无日期');
  if (a.daysLeft < 0) return t('已过期');
  if (a.daysLeft === 0) return t('今天到期');
  return t('剩 {span}', { span: spanText(ui.dashboard?.today, a.expiresAt) || t('{n} 天', { n: a.daysLeft }) });
}

// "还有 1 年 11 个月" under a date, or null when there is no date or no today to count from.
export function timeLeft(iso) {
  const today = ui.dashboard?.today;
  if (!iso || !today) return null;
  if (iso < today) return t('已过期');
  return iso === today ? t('今天') : t('还有 {span}', { span: spanText(today, iso) });
}

// Feedback for an action. With a scope (a settings group: 'sites', 'refresh', 'reminders',
// 'debug', 'data') it shows under that group, next to what was clicked; without one it goes in
// the status box at the top of the main page.
export function report(kind, text, scope = null) {
  if (scope) ui.notice = { scope, kind, text };
  else ui.status = { kind, text };
}
// An error shown to the user also goes in the debug log (where=popup), with the settings group it
// came from, or main for the main page.
export function showError(err, scope = null) {
  const message = err?.message || String(err);
  report('error', message, scope);
  send({ type: 'popupDiagnostic', event: 'error', fields: { where: 'popup', request: scope || 'main', message } }).catch(() => {});
}
