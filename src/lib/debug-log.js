// The debug log: what the worker did, for finding out why a capture failed or was slow.
//
// Privacy by construction: an event keeps only the fields its schema below lists, and every
// field passes a check that lets through program and page ids from programs.js, codes
// (letters, hyphens and dots only: no digits), durations, counts and booleans. Page content, URLs,
// member numbers, names, balances, amounts, award names and dates have no way in. The one free
// text, an exception's message, goes through sanitizeMessage first. Pure: no chrome.* here.

import { PROGRAMS } from './programs.js';
import { FIELDS } from './read-options.js';

export const LOG_LIMIT = 500;
export const LOG_DAYS = 7;

const PROGRAM_IDS = new Set(PROGRAMS.map((program) => program.id));
const PAGE_IDS = new Set([...PROGRAMS.flatMap((program) => program.pages.map((page) => page.page)), 'error']);

// Each check returns the value to keep, or undefined to drop it.
const program = (v) => (PROGRAM_IDS.has(v) ? v : undefined);
const page = (v) => (PAGE_IDS.has(v) ? v : undefined);
const code = (v) => (typeof v === 'string' && v.length <= 40 && /^[a-z]+(?:[-.][a-z]+)*$/i.test(v) ? v : undefined);
const ms = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
const count = (v) => (Number.isInteger(v) && v >= 0 ? Math.min(v, 1_000_000) : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const fields = (v) => (Array.isArray(v) ? v.filter((field) => FIELDS.includes(field)) : undefined);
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

const EVENTS = {
  // The service worker started; tabs a stopped worker left open were closed.
  'worker.start': { orphanTabs: count },
  'run.start': { program, source: code, foreground: bool },
  // One account page of a run: how long it took and what came of it.
  page: {
    program, page, ok: bool, reason: code, loadMs: ms, readMs: ms, dataAfterMs: ms, waitedMs: ms, ready: bool,
    blocked: fields, balance: bool, awards: count, warnings: count,
  },
  // Where a run stood when its time ran out (see capture-policy.js timeoutDetail).
  timeout: { program, page, phase: code, phaseMs: ms, tab: code, stage: code, dataSeen: bool, signedOut: bool },
  'run.end': { program, result: code, ms, changes: count },
  'awards.apply': {
    program, source: code, action: oneOf('replace', 'keep'),
    reason: oneOf('current-list', 'confirmed-empty', 'incomplete', 'blocked-by-dialog'),
    incoming: count, before: count, after: count,
  },
  'awards.diff': { program, source: code, added: count, removed: count, changes: count },
  'awards.view': { program, cards: count, stored: count, shown: count, expired: count, unread: count, upcomingRows: count, next: bool },
  'awards.status': {
    program, result: oneOf('ok', 'partial', 'failed', 'timeout', 'blocked-by-dialog', 'login-needed', 'not-selected'),
    layout: oneOf('inline', 'list'), changes: count, extra: count,
  },
  // An account page read in place when the user opened it.
  visit: { program, ok: bool, reason: code },
  error: { where: code, program, request: code, message: sanitizeMessage },
};

// The event as stored: { at, type, ...the fields that passed }, or null for an unknown type.
export function cleanEvent(type, values, at) {
  const schema = EVENTS[type];
  if (!schema) return null;
  const event = { at, type };
  for (const [key, check] of Object.entries(schema)) {
    const value = check(values?.[key]);
    if (value !== undefined && !(Array.isArray(value) && !value.length)) event[key] = value;
  }
  return event;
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
    autoRefreshDays: count(env?.autoRefreshDays) ?? 0,
  };
}

const pad = (n) => String(n).padStart(2, '0');
// Local time to the second, so a line can be matched with "the first capture this morning".
const timeText = (at) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const valueText = (value) => (Array.isArray(value) ? value.join(',') : String(value));

// The text the settings page shows and copies.
export function formatLog(events, rawEnv) {
  const env = cleanEnv(rawEnv);
  const lines = [
    'AwardOwl 调试日志（不含会员号、余额、券和网址）',
    `插件 ${env.version ?? '?'} · Chrome ${env.chrome ?? '?'} · ${env.os ?? '?'}`,
    `同步项目：${env.programs.join(', ') || '无'} · 访问时刷新：${env.autoCapture ? '开' : '关'} · 定时刷新：${env.autoRefreshDays ? `每 ${env.autoRefreshDays} 天` : '关'}`,
    events.length ? `共 ${events.length} 条，${timeText(events[0].at)} 起` : '还没有记录。',
  ];
  for (const { at, type, ...rest } of events) {
    // Re-checked on the way out, in case stored data was written by something else.
    const event = cleanEvent(type, rest, at);
    if (!event) continue;
    const { at: _, type: __, ...shown } = event;
    lines.push([timeText(at), type, ...Object.entries(shown).map(([key, value]) => `${key}=${valueText(value)}`)].join(' '));
  }
  return lines.join('\n');
}
