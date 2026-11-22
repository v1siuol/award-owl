import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LOG_LIMIT, cleanEnv, cleanEvent, formatLog, sanitizeMessage, trimLog } from '../src/lib/debug-log.js';

const AT = Date.UTC(2026, 10, 21, 2, 30, 0);

test('an event keeps only the fields its schema checks', () => {
  const event = cleanEvent('page', {
    program: 'delta', page: 'overview', ok: true, reason: 'blocked-by-dialog', loadMs: 4210.6, ready: false,
    blocked: ['awards', 'coupons'], awards: 3,
    // None of these may get in.
    memberLast4: '1234', url: 'https://www.delta.com/myskymiles/overview?id=1', balance: 87250, html: '<main>',
  }, AT);
  assert.deepEqual(event, {
    at: AT, type: 'page', program: 'delta', page: 'overview', ok: true, reason: 'blocked-by-dialog', loadMs: 4211, ready: false,
    blocked: ['awards'], awards: 3,
  });
});

test('ids, codes and numbers that could carry personal data are dropped', () => {
  const event = cleanEvent('timeout', {
    program: 'skymiles', page: 'myskymiles/overview', phase: 'loading 1234', phaseMs: -1, tab: 'complete', stage: 'ready',
    dataSeen: 'yes', signedOut: false,
  }, AT);
  assert.deepEqual(event, { at: AT, type: 'timeout', tab: 'complete', stage: 'ready', signedOut: false });
  assert.equal(cleanEvent('page', { reason: 'member-1234' }, AT).reason, undefined, 'codes have no digits');
  assert.equal(cleanEvent('page', { reason: 'Gold Medallion member' }, AT).reason, undefined, 'codes have no spaces');
  assert.equal(cleanEvent('page', { balance: 87250 }, AT).balance, undefined, 'balance is only whether one was read');
  assert.equal(cleanEvent('nope', {}, AT), null);
});

test('error messages lose URLs, e-mail addresses and numbers', () => {
  assert.equal(sanitizeMessage('Cannot access contents of url "https://www.delta.com/myskymiles/overview?member=9001234567".'),
    'Cannot access contents of url "https://www.delta.com".');
  assert.equal(sanitizeMessage('No tab with id: 1234567. Member 9001234 jane.doe@example.com'), 'No tab with id: #. Member # [email]');
  assert.equal(sanitizeMessage('x'.repeat(300)).length, 120);
  assert.equal(sanitizeMessage(''), undefined);
  assert.equal(sanitizeMessage({ toString: () => 'secret' }), undefined);
});

test('the log keeps the last 500 events of the last 7 days', () => {
  const day = 24 * 60 * 60 * 1000;
  const events = Array.from({ length: LOG_LIMIT + 10 }, (_, i) => ({ at: AT - 2 * day + i, type: 'page' }));
  const kept = trimLog([{ at: AT - 8 * day, type: 'page' }, ...events], AT);
  assert.equal(kept.length, LOG_LIMIT);
  assert.equal(kept.at(-1), events.at(-1));
});

test('the copied text: a header about the setup, then one line per event', () => {
  const text = formatLog([
    { at: AT, type: 'run.start', program: 'delta', source: 'one-click', foreground: true },
    { at: AT + 1000, type: 'page', program: 'delta', page: 'overview', blocked: ['awards', 'tier-progress'] },
    // Stored data is checked again on the way out.
    { at: AT + 2000, type: 'page', program: 'delta', memberLast4: '1234' },
    { at: AT + 3000, type: 'unknown', secret: 'x' },
  ], { version: '0.2.0', chrome: '131', os: 'mac', programs: ['delta', 'evil'], autoCapture: true, autoRefreshDays: 7 });
  const lines = text.split('\n');
  assert.equal(lines[1], '插件 0.2.0 · Chrome 131 · mac');
  assert.equal(lines[2], '同步项目：delta · 访问时刷新：开 · 定时刷新：每 7 天');
  assert.match(lines[3], /^共 4 条，\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} 起$/);
  assert.match(lines[4], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} run\.start program=delta source=one-click foreground=true$/);
  assert.match(lines[5], / page program=delta page=overview blocked=awards,tier-progress$/);
  assert.match(lines[6], / page program=delta$/);
  assert.equal(lines.length, 7, 'an unknown event type is left out');
  assert.doesNotMatch(text, /1234|secret|evil/);
  assert.match(formatLog([], {}), /还没有记录。/);
  assert.deepEqual(cleanEnv({ version: '0.2.0; rm', chrome: 'Chrome/131', os: 'Mac OS 14' }),
    { version: null, chrome: null, os: null, programs: [], autoCapture: false, autoRefreshDays: 0 });
});
