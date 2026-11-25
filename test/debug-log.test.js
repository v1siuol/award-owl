import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LOG_LIMIT, cleanEnv, logFilename, repeatsLast, cleanEvent, formatLog, outlinesText, notificationFields, sanitizeMessage, settingsChanges, sitePath, trimLog } from '../src/lib/debug-log.js';
import { normalizeSettings } from '../src/lib/store.js';

const AT = Date.UTC(2026, 10, 21, 2, 30, 0);

test('an event keeps only the fields its schema checks', () => {
  const event = cleanEvent('page', {
    program: 'delta', page: 'overview', ok: true, reason: 'blocked-by-dialog', loadMs: 4210.6, ready: false,
    blocked: ['awards', 'coupons'], awards: 3,
    // None of these may get in.
    memberSuffix: '1234', url: 'https://www.delta.com/myskymiles/overview?id=1', balance: 87250, html: '<main>',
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

test('the log keeps the last 2000 events of the last 7 days', () => {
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
    { at: AT + 2000, type: 'page', program: 'delta', memberSuffix: '1234' },
    { at: AT + 3000, type: 'unknown', secret: 'x' },
  ], { version: '0.2.0', chrome: '131', os: 'mac', programs: ['delta', 'evil'], autoCapture: true, notifications: false });
  const lines = text.split('\n');
  assert.equal(lines[1], '插件 0.2.0 · Chrome 131 · mac');
  assert.equal(lines[2], '同步项目：delta · 访问时刷新：开 · 系统通知：关');
  assert.match(lines[3], /^共 4 条，\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} 起$/);
  assert.match(lines[4], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} run\.start program=delta source=one-click foreground=true$/);
  assert.match(lines[5], / page program=delta page=overview blocked=awards,tier-progress$/);
  assert.match(lines[6], / page program=delta$/);
  assert.equal(lines.length, 7, 'an unknown event type is left out');
  assert.doesNotMatch(text, /1234|secret|evil/);
  assert.match(formatLog([], {}), /还没有记录。/);
  assert.deepEqual(cleanEnv({ version: '0.2.0; rm', chrome: 'Chrome/131', os: 'Mac OS 14' }),
    { version: null, chrome: null, os: null, programs: [], autoCapture: false, notifications: false });
});

test('settings and permission changes: what changed and its new value, nothing else', () => {
  const before = normalizeSettings({ syncPrograms: ['hyatt', 'delta'] });
  assert.equal(settingsChanges(before, before), null, 'saving the same settings logs nothing');
  const after = normalizeSettings({ ...before, syncPrograms: ['hyatt', 'marriott'], staleDays: 14, notifications: false, reminderDays: '30, 7' });
  const changes = settingsChanges(before, after);
  assert.deepEqual(changes, { enabled: ['marriott'], disabled: ['delta'], notifications: false, staleDays: 14, reminderDays: [30, 7] });
  const line = formatLog([cleanEvent('settings', changes, AT), cleanEvent('permission', { granted: ['hyatt', 'evil'] }, AT)], {}).split('\n');
  assert.match(line[4], / settings enabled=marriott disabled=delta notifications=false staleDays=14 reminderDays=30,7$/);
  assert.match(line[5], / permission granted=hyatt$/);
});

test('a page line says what the read waited on, what it counted and what the parse found', () => {
  const event = cleanEvent('page', {
    program: 'hyatt', page: 'awards', ok: true, found: ['member', 'balance', 'nickname'],
    checks: { element: false, text: true, 'bad key!': true, signedOut: 'no' },
    anchors: { ready: 0, 'open-1': 2, points: -1, 'Jane Doe': 3 },
  }, AT);
  assert.deepEqual([event.found, event.checks, event.anchors], [['member', 'balance'], { element: false, text: true }, { ready: 0, 'open-1': 2 }]);
  assert.match(formatLog([event], {}), / page program=hyatt page=awards ok=true found=member,balance checks=element:false,text:true anchors=ready:0,open-1:2$/);
  assert.equal(cleanEvent('visit', { program: 'hyatt', checks: {}, anchors: {} }, AT).checks, undefined, 'empty maps are left out');
});

test('a notification is logged by kind and site only', () => {
  assert.deepEqual(notificationFields('award|marriott:1234|abc-9|60'), { kind: 'award', program: 'marriott' });
  assert.deepEqual(notificationFields('capture-timeout|hyatt'), { kind: 'capture-timeout', program: 'hyatt' });
  assert.deepEqual(notificationFields('dialog-blocked|delta:overview'), { kind: 'dialog-blocked', program: 'delta' });
  assert.deepEqual(notificationFields('one-click'), { kind: 'one-click', program: undefined });
  assert.deepEqual(notificationFields('notify-test|8f2c'), { kind: 'notify-test', program: undefined });
  const event = cleanEvent('notify', { ...notificationFields('points|hilton:54321|2027-01-02|60'), shown: false, reason: 'setting-off' }, AT);
  assert.deepEqual(event, { at: AT, type: 'notify', kind: 'points', program: 'hilton', shown: false, reason: 'setting-off' });
  assert.deepEqual(cleanEvent('hint', { kind: 'stale', programs: ['hyatt', 'nope'], reason: 'no-awards', text: 'World of Hyatt 还没读到券' }, AT),
    { at: AT, type: 'hint', kind: 'stale', programs: ['hyatt'], reason: 'no-awards' });
});

test('diagnostic exports keep the requested sites without account details, or whose accounts they are', () => {
  const sensitive = { profile: 'Alice', accountKey: 'bilt:31415', url: 'https://example.com/private' };
  const text = formatLog([
    { at: AT, type: 'capture.click', entry: 'hint', scope: 'selected', requested: ['bilt', 'Alice'], eligible: ['bilt'], ...sensitive },
    { at: AT, type: 'run.end', program: 'bilt', result: 'ok', owner: 'Alice', current: 9000, saved: 1, created: 1, ...sensitive },
    { at: AT, type: 'hint', kind: 'new-program', current: 2, programs: ['bilt'], visible: ['hyatt'], captured: ['hyatt', 'chase'] },
  ], {});
  assert.match(text, /capture\.click entry=hint scope=selected requested=bilt eligible=bilt/);
  assert.match(text, /run\.end program=bilt result=ok saved=1 created=1/);
  assert.match(text, /hint kind=new-program programs=bilt visible=hyatt\n?$/);
  assert.doesNotMatch(text, /Alice|31415|9000|example\.com|current=|owner=|captured=/);
});

test('where a tab went keeps only its path, with ids masked', () => {
  const event = cleanEvent('page', {
    program: 'bilt', page: 'profile', ok: false, reason: 'page-redirect', landed: 'same-site',
    landedPath: 'https://www.bilt.com/account/home?member=1000012345#top',
  }, AT);
  assert.equal(event.landedPath, '/account/home');
  assert.equal(sitePath('https://www.bilt.com/'), '/');
  assert.equal(sitePath('https://www.bilt.com/u/1000012345/verify-identity/'), '/u/#/verify-identity/');
  assert.equal(sitePath('https://example.com/r/aGVsbG8%3D/jane.doe@example.com'), '/r/*/*');
  assert.equal(sitePath('https://example.com/a/b/c/d/e/f/g/h'), '/a/b/c/d/e/f/…');
  for (const path of ['/account/home', '/u/#/verify-identity/', '/r/*/*', '/a/b/c/d/e/f/…']) {
    assert.equal(sitePath(path), path, 'a cleaned path stays the same when the log is shown');
  }
  assert.equal(sitePath('not a url'), undefined);
  assert.equal(cleanEvent('page', { landedPath: 42 }, AT).landedPath, undefined);
  const text = formatLog([event], {});
  assert.match(text, / page program=bilt page=profile ok=false reason=page-redirect landed=same-site landedPath=\/account\/home$/m);
  assert.doesNotMatch(text, /bilt\.com|1000012345|member=/);
});

test("the pages' structure is shown newest first, under a heading of checked fields", () => {
  const pages = {
    'chase:overview': { program: 'chase', page: 'overview', ok: false, reason: 'balance-unavailable', source: 'auto-visit', at: AT + 60_000,
      visibility: 'hidden', readyState: 'complete', outline: 'https://ultimaterewardspoints.chase.com/home\nmain.card-section\n  "Aaaa Aaaa (...9999)"' },
    'hyatt:overview': { program: 'hyatt', page: 'overview', ok: true, source: 'auto-visit', at: AT + 30_000, visibility: 'visible',
      readyState: 'complete', outline: 'section' },
    'bilt:wallet': { program: 'bilt', page: 'wallet', ok: false, reason: 'no data 1234', source: 'one-click', at: AT, visibility: 'visible',
      readyState: 'loading', outline: 'main' },
    nope: { program: 'nope', page: 'x', outline: 'secret' },
  };
  const text = outlinesText(pages);
  const [heading, chase, hyatt, bilt] = text.split('\n\n');
  assert.equal(heading, '读过的页面结构（不含文字内容，每页只留最近一次）：3 页');
  assert.match(chase, /^== chase · overview · \/home · balance-unavailable · auto-visit · \d{4}-\d\d-\d\d \d\d:\d\d:\d\d · 标签页在后台 · readyState complete\nmain\.card-section\n/, 'the address becomes its path in the heading');
  assert.doesNotMatch(text, /https?:/);
  assert.match(hyatt, /^== hyatt · overview · 读到了 · auto-visit · .* · 标签页在前台 · readyState complete\nsection$/);
  assert.match(bilt, /^== bilt · wallet · 没读到 · one-click · .* · 标签页在前台 · readyState loading\nmain$/, 'a reason that is not a code is left out');
  assert.doesNotMatch(text, /secret|1234/);
  assert.equal(outlinesText({}), '');
  // The debug log ends with them; without any it ends with its last event.
  const log = formatLog([{ at: AT, type: 'worker.start', orphanTabs: 0 }], { version: '0.2.0', programs: ['chase'] }, pages);
  assert.ok(log.endsWith(text) && log.includes('orphanTabs=0\n\n读过的页面结构'));
  assert.match(formatLog([{ at: AT, type: 'worker.start', orphanTabs: 0 }], { version: '0.2.0', programs: ['chase'] }), /orphanTabs=0$/);
  // A kept structure is noted on its read's own line, not a line of its own.
  assert.equal(cleanEvent('outline.saved', { program: 'chase' }, AT), null);
  assert.deepEqual(cleanEvent('page', { program: 'chase', page: 'quarterly', ok: false, reason: 'wrong-card', visible: false, outlineChars: 5120, outline: 'x' }, AT),
    { at: AT, type: 'page', program: 'chase', page: 'quarterly', ok: false, reason: 'wrong-card', visible: false, outlineChars: 5120 });
});

test('a popup report that says what the last one said is a repeat; the awards view is one line for every site', () => {
  const view = (shown, at = AT) => cleanEvent('awards.view', { cards: { marriott: 1, hilton: 1 }, stored: { marriott: 2, hilton: 0 }, shown }, at);
  const log = [view({ marriott: 1, hilton: 0 }, AT - 5), cleanEvent('page', { program: 'marriott', page: 'awards', ok: true }, AT - 4)];
  assert.equal(repeatsLast(log, view({ marriott: 1, hilton: 0 })), true, 'other events in between do not matter');
  assert.equal(repeatsLast(log, view({ marriott: 2, hilton: 0 })), false, 'a count changed');
  assert.equal(repeatsLast([cleanEvent('hint', { kind: 'none' }, AT - 1)], cleanEvent('hint', { kind: 'none' }, AT)), true);
  assert.match(formatLog([view({ marriott: 1, hilton: 0 })], {}), / awards\.view cards=marriott:1,hilton:1 stored=marriott:2,hilton:0 shown=marriott:1,hilton:0$/m);
  assert.equal(cleanEvent('login.wait', { program: 'hyatt', phase: 'ended', reason: 'read-failed' }, AT).reason, 'read-failed');
  const reminders = cleanEvent('reminders',{ due: { award: 2, 'amex-credits': 1, 'award|hyatt:1234': 1 }, badge: 3 }, AT);
  assert.deepEqual(reminders.due, { award: 2, 'amex-credits': 1 }, 'kinds only, never a reminder id');
});

test('the saved log is named by the local time to the minute', () => {
  assert.equal(logFilename(new Date(2026, 10, 24, 9, 5, 59).getTime()), 'award-owl-debug-2026-11-24-0905.txt');
});
