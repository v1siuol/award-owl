// The debug log: what the worker did, for finding out why a capture failed or was slow.
//
// Privacy by construction: an event keeps only the fields its schema below lists, and every
// field passes a check that lets through program and page ids from programs.js, codes
// (letters, hyphens and dots only: no digits), durations, counts and booleans. Page content, URLs,
// member numbers, names, balances, amounts, award names and dates have no way in. The one free
// text, an exception's message, goes through sanitizeMessage first. Where a tab that left its page
// went keeps only its path, masked by sitePath. Pure: no chrome.* here.

import { PROGRAMS } from './programs.js';
import { FIELDS } from './read-options.js';
import { t } from './i18n.js';

export const LOG_LIMIT = 2000;
export const LOG_DAYS = 7;

const PROGRAM_IDS = new Set(PROGRAMS.map((program) => program.id));
const PAGE_IDS = new Set([
  ...PROGRAMS.flatMap((program) => [...program.pages.map((page) => page.page), ...(program.followUp ? [program.followUp.page] : []),
    ...(program.followUp?.more || []).map((more) => more.page)]), 'error',
]);

// Each check returns the value to keep, or undefined to drop it.
const program = (v) => (PROGRAM_IDS.has(v) ? v : undefined);
const page = (v) => (PAGE_IDS.has(v) ? v : undefined);
const code = (v) => (typeof v === 'string' && v.length <= 40 && /^[a-z]+(?:[-.][a-z]+)*$/i.test(v) ? v : undefined);
const ms = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
const count = (v) => (Number.isInteger(v) && v >= 0 ? Math.min(v, 1_000_000) : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const fields = (v) => (Array.isArray(v) ? v.filter((field) => FIELDS.includes(field)) : undefined);
const isMap = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const key = (k) => k.length <= 40 && /^[a-z]+(?:-[a-z0-9]+)*$/i.test(k);
// { code: boolean } and { code: count }: readPage's wait conditions and element counts.
const flags = (v) => (isMap(v) ? Object.fromEntries(Object.entries(v).filter(([k, x]) => key(k) && typeof x === 'boolean')) : undefined);
const counts = (v) => (isMap(v)
  ? Object.fromEntries(Object.entries(v).filter(([k, x]) => key(k) && count(x) !== undefined).map(([k, x]) => [k, count(x)]))
  : undefined);
const FOUND = ['member', 'tier', 'balance', 'expiry', 'activity', 'progress', 'awards', 'credits', 'cardName'];
const found = (v) => (Array.isArray(v) ? v.filter((item) => FOUND.includes(item)) : undefined);
const programs = (v) => (Array.isArray(v) ? v.filter((id) => PROGRAM_IDS.has(id)) : undefined);
const days = (v) => (Array.isArray(v) ? v.filter((d) => Number.isInteger(d) && d >= 0 && d <= 3650) : undefined);
const oneOf = (...values) => (v) => (values.includes(v) ? v : undefined);

// An exception's message, without what could identify the user: URLs keep only their origin,
// e-mail addresses go, runs of three or more digits become "#".
export function sanitizeMessage(value) {
  if (typeof value !== 'string' || !value) return undefined;
  return value
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/"'<>]+[^\s"'<>]*/gi, (url) => {
      try {
        return new URL(url).origin;
      } catch {
        return '[url]';
      }
    })
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, '[email]')
    .replace(/\d{3,}/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

// Where a tab went, as the path alone ("/account/home"): no host, query or fragment. Runs of
// digits become "#", a segment that is not plain words (an id, a token, encoded text) becomes "*",
// and past six segments "…" stands for the rest. Takes a URL, or a path this already cleaned (the
// log is checked again when it is shown).
const PATH_SEGMENTS = 6;
export function sitePath(value) {
  if (typeof value !== 'string' || !value) return undefined;
  let path = value;
  if (!value.startsWith('/')) {
    try {
      path = new URL(value).pathname;
    } catch {
      return undefined;
    }
  }
  const segments = path.split('/').slice(1);
  const shown = segments.slice(0, PATH_SEGMENTS).map((segment) => {
    const masked = segment.replace(/\d+/g, '#');
    return !segment || (masked.length <= 40 && /^[a-z#]+(?:[-_.][a-z#]+)*$/i.test(masked)) ? masked : '*';
  });
  return `/${shown.join('/')}${segments.length > PATH_SEGMENTS ? '/…' : ''}`;
}

const entry = oneOf('toolbar', 'setup', 'account', 'hint', 'regrant');
const EVENTS = {
  'run.join': { program, source: code, running: code },
  // A wait for the user to sign in (login-wait.js, chase-login.js): started, aimed at another account,
  // the sign-out it waits for first seen (signed-out), another of the user's accounts read instead
  // (other-account), and how it ended: read (with the changes it found), read-failed (the read
  // after the sign-in did not work: its run.end says why), expired, tab-closed, blocked (the site
  // switched off or its permission taken back) or cancelled.
  'login.wait': {
    program, phase: oneOf('started', 'retargeted', 'signed-out', 'other-account', 'ended'), targetedAccount: bool, targetedAnother: bool,
    reason: oneOf('read', 'read-failed', 'expired', 'tab-closed', 'blocked', 'cancelled'), changes: count,
  },
  'capture.click': { entry, scope: oneOf('all', 'selected'), requested: programs, eligible: programs },
  // A one-click request that did not start from a click (start: after a permission prompt), or did
  // not start at all; fresh: the sites a run of every site passed over, read in full a moment ago.
  'capture.dispatch': { programs, reason: oneOf('start', 'joined', 'fresh', 'no-selection', 'no-permission') },
  'account.delete': { program, count },
  // A backup restored (lib/backup.js restoredState): into an empty browser, or merged with its accounts.
  'data.import': { mode: oneOf('replace', 'merge'), added: count, updated: count, kept: count },
  // A span of an account's history the user deleted (lib/series.js withoutSpan): which kind of number.
  'series.delete': { metric: oneOf('points', 'tier', 'credit', 'nights', 'basePoints', 'qualifyingPoints', 'stays', 'eligibleSpend', 'mqd',
    'loyaltyPoints', 'statusPoints', 'sqc', 'flyOnPoints', 'pqp', 'pqf') },
  // Whether a visit to a site reads it (lib/schedule.js shouldRefreshOnVisit, background/auto.js).
  'auto.check': { program, trigger: oneOf('visit', 'follow-up'), due: bool,
    reason: oneOf('busy', 'recent-visit', 'off', 'not-selected', 'no-permission', 'today', 'signed-out', 'never', 'stale', 'check-failed') },
  // The service worker started; tabs a stopped worker left open were closed.
  'worker.start': { orphanTabs: count },
  'run.start': { program, source: code, foreground: bool },
  // One account page of a run: how long it took and what came of it.
  // checks: the conditions the read waited on (element, elementText, text, signedOut) as last seen;
  // anchors: how many elements each selector it relies on found; found: what the parse got;
  // landed: where a tab that left the page went instead (a sign-in page, elsewhere on the site…);
  // landedPath: that page's path, for a sign-in page or one on the same site; follow: how many
  // pages the read picked to read next (programs.js followUp: Chase's Freedom Flex / Freedom homes);
  // visible, outlineChars: the page's structure was kept (outlinesText), the tab on screen or not,
  // and how long the structure is; created: accounts new to AwardOwl (a read outside a run).
  page: {
    program, page, ok: bool, reason: code, loadMs: ms, readMs: ms, dataAfterMs: ms, waitedMs: ms, ready: bool,
    blocked: fields, balance: bool, awards: count, warnings: count, found, checks: flags, anchors: counts, source: code,
    landed: oneOf('sign-in', 'same-site', 'other-site', 'hidden'), landedPath: sitePath, follow: count,
    visible: bool, outlineChars: count, created: count,
  },
  // Where a run stood when its time ran out (see capture-policy.js timeoutDetail), and the page's
  // structure kept then (as on `page`).
  timeout: {
    program, page, phase: code, phaseMs: ms, tab: code, stage: code, dataSeen: bool, signedOut: bool, checks: flags,
    visible: bool, outlineChars: count,
  },
  // A run's end: its result, the accounts it saved (created: new to AwardOwl), the changes it found
  // and, for a site with awards, how many came and went.
  'run.end': { program, result: code, ms, changes: count, saved: count, created: count, added: count, removed: count },
  'awards.apply': {
    program, source: code, action: oneOf('replace', 'keep'),
    reason: oneOf('current-list', 'confirmed-empty', 'incomplete', 'blocked-by-dialog', 'partial'),
    incoming: count, before: count, after: count,
  },
  // The popup's awards, per site, when they change: account cards, awards stored, award rows shown,
  // expired ones stored, cards never read from an award page, rows in the expiry summary, and sites
  // named by its "下一项" note.
  'awards.view': { cards: counts, stored: counts, shown: counts, expired: counts, unread: counts, upcomingRows: counts, next: programs },
  // Reminders as the last check left them, when that changes: how many are due today by kind
  // (award, points, amex-credits, discover-activate, stale) whether shown or sent before, and the toolbar count.
  reminders: { due: counts, badge: count },
  'awards.status': {
    program, result: oneOf('ok', 'partial', 'failed', 'timeout', 'blocked-by-dialog', 'login-needed', 'not-selected'),
    layout: oneOf('inline', 'list'), changes: count, extra: count,
  },
  // An account page read in place when the user opened it (fields as on `page`).
  visit: { program, ok: bool, reason: code, found, checks: flags, anchors: counts, created: count, visible: bool, outlineChars: count },
  // A setting the user changed: only what changed, with its new value (sites switched on or off,
  // switches, day counts).
  settings: {
    enabled: programs, disabled: programs, autoCapture: bool, notifications: bool,
    staleDays: count, reminderDays: days,
  },
  // The line at the top of the popup (lib/next-step.js), when it changes: which kind, for which
  // sites and why (stale: no-awards, old or mixed). kind=none: it went away while the popup was open.
  hint: { kind: code, programs, reason: code, visible: programs },
  // A system notification: its kind (the first part of its id, see notificationFields) and site,
  // and whether it was handed to Chrome. reason when not: setting-off, chrome-denied, create-failed.
  notify: { kind: code, program, shown: bool, reason: code },
  // One-click reopened the popup a read in front had closed (in place of its notification), or why not.
  'popup.reopen': { ok: bool, reason: oneOf('moved-on', 'unfocused', 'unsupported', 'failed') },
  // Site permissions granted or taken back, in the popup or in Chrome's own extension menu.
  permission: { granted: programs, revoked: programs, denied: programs },
  // where: run, message (a request to the worker), notify, visit-script, or popup (an error the popup
  // showed; request: what the user was doing).
  error: { where: code, program, request: code, message: sanitizeMessage },
};

// A notification id's kind and site, for a `notify` event: "award|marriott:1234|…" → award,
// marriott; "capture-timeout|hyatt" → capture-timeout, hyatt; "one-click" → one-click. The rest of the id (account
// endings, award ids, dates) stays out.
export function notificationFields(id) {
  const [kind, rest = ''] = String(id).split('|');
  return { kind, program: program(rest.split(':')[0]) };
}

// The fields of a `settings` event for a change from `before` to `after` (normalized settings),
// or null when nothing changed.
export function settingsChanges(before, after) {
  const changes = {
    enabled: after.syncPrograms.filter((id) => !before.syncPrograms.includes(id)),
    disabled: before.syncPrograms.filter((id) => !after.syncPrograms.includes(id)),
  };
  for (const key of ['autoCapture', 'notifications', 'staleDays']) {
    if (before[key] !== after[key]) changes[key] = after[key];
  }
  if (before.reminderDays.join() !== after.reminderDays.join()) changes.reminderDays = after.reminderDays;
  return Object.values(changes).some((v) => !Array.isArray(v) || v.length) ? changes : null;
}

// The event as stored: { at, type, ...the fields that passed }, or null for an unknown type.
export function cleanEvent(type, values, at) {
  const schema = EVENTS[type];
  if (!schema) return null;
  const event = { at, type };
  for (const [field, check] of Object.entries(schema)) {
    const value = check(values?.[field]);
    const empty = (Array.isArray(value) && !value.length) || (isMap(value) && !Object.keys(value).length);
    if (value !== undefined && !empty) event[field] = value;
  }
  return event;
}

// Whether `event` (cleaned) says just what the last logged event of its type and program said:
// the popup reports what it shows each time it opens, which the log needs only when it changed.
export function repeatsLast(events, event) {
  const last = events.findLast((e) => e.type === event.type && e.program === event.program);
  if (!last) return false;
  const fieldsOf = ({ at: _, ...rest }) => JSON.stringify(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)));
  return fieldsOf(last) === fieldsOf(event);
}

// The most recent LOG_LIMIT events of the last LOG_DAYS days.
export function trimLog(events, now) {
  const since = now - LOG_DAYS * 24 * 60 * 60 * 1000;
  return events.filter((event) => event.at >= since).slice(-LOG_LIMIT);
}

// What the copied text says about the setup, checked like the events.
export function cleanEnv(env) {
  return {
    version: /^\d+(?:\.\d+){0,3}$/.test(env?.version || '') ? env.version : null,
    chrome: /^\d{2,4}$/.test(env?.chrome || '') ? env.chrome : null,
    os: code(env?.os) ?? null,
    programs: (env?.programs || []).filter((id) => PROGRAM_IDS.has(id)),
    autoCapture: env?.autoCapture === true,
    notifications: env?.notifications === true,
  };
}

const pad = (n) => String(n).padStart(2, '0');
// Local time to the second, so a line can be matched with "the first capture this morning".
const timeText = (at) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const valueText = (value) => (Array.isArray(value) ? value.join(',')
  : isMap(value) ? Object.entries(value).map(([k, v]) => `${k}:${v}`).join(',') : String(value));

// The file the log is saved as: award-owl-debug-2026-11-24-1018.txt, local time to the minute, so
// saves of the same day sort and do not overwrite each other.
export function logFilename(at) {
  const d = new Date(at);
  return `award-owl-debug-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.txt`;
}

// The pages' structure, as the debug log ends with it (formatLog), newest first: a heading per page
// (site, page, its path, read or why not, which read, when, whether the tab was on screen), then
// the structure, which the page itself reduced to tags and the shape of each text (read-page.js
// pageOutline). The heading's fields pass the same checks as the log's: the address pageOutline
// starts with becomes its path there, as the log's other paths (sitePath). Empty when none was kept.
const VISIBILITY = { visible: '标签页在前台', hidden: '标签页在后台' };
export const outlineEntries = (pages) => Object.values(pages || {})
  .filter((entry) => program(entry?.program) && typeof entry.outline === 'string')
  .sort((a, b) => (b.at || 0) - (a.at || 0));
export function outlinesText(pages) {
  const entries = outlineEntries(pages);
  if (!entries.length) return '';
  return [t('读过的页面结构（不含文字内容，每页只留最近一次）：{n} 页', { n: entries.length }), ...entries.map((entry) => {
    const [first, ...rest] = entry.outline.split('\n');
    const address = /^https?:\/\//.test(first);
    const facts = [entry.program, page(entry.page), address && sitePath(first), entry.ok === true ? t('读到了') : code(entry.reason) || t('没读到'),
      code(entry.source),
      Number.isFinite(entry.at) && timeText(entry.at), VISIBILITY[entry.visibility] && t(VISIBILITY[entry.visibility]),
      code(entry.readyState) && `readyState ${entry.readyState}`].filter(Boolean);
    return `== ${facts.join(' · ')}\n${(address ? rest : [first, ...rest]).join('\n')}`;
  })].join('\n\n');
}

// The text the settings page shows and copies: the events, then the structure of the pages reads
// reached (outlinesText), so one copy carries both.
export function formatLog(events, rawEnv, outlines = {}) {
  const env = cleanEnv(rawEnv);
  const lines = [
    t('AwardOwl 调试日志（不含会员号、余额、券和网址）'),
    t('插件 {version} · Chrome {chrome} · {os}', { version: env.version ?? '?', chrome: env.chrome ?? '?', os: env.os ?? '?' }),
    t('同步项目：{programs} · 访问时刷新：{auto} · 系统通知：{notify}', { programs: env.programs.join(', ') || t('无'),
      auto: env.autoCapture ? t('开') : t('关'), notify: env.notifications ? t('开') : t('关') }),
    events.length ? t('共 {n} 条，{from} 起', { n: events.length, from: timeText(events[0].at) }) : t('还没有记录。'),
  ];
  for (const { at, type, ...rest } of events) {
    // Re-checked on the way out, in case stored data was written by something else.
    const event = cleanEvent(type, rest, at);
    if (!event) continue;
    const { at: _, type: __, ...shown } = event;
    lines.push([timeText(at), type, ...Object.entries(shown).map(([key, value]) => `${key}=${valueText(value)}`)].join(' '));
  }
  const pages = outlinesText(outlines);
  return pages ? `${lines.join('\n')}\n\n${pages}` : lines.join('\n');
}
