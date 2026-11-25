// Several accounts of one program: every stored account is shown, a member number not seen before
// adds one, nothing removes one but the user, and a sign-in to add another account waits for any
// account but the one signed in. What that changes in the top line, the schedule, reminders and the export.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { toCSV, toJSON } from '../src/lib/export.js';
import { nextStep } from '../src/lib/next-step.js';
import { dueReminders } from '../src/lib/reminders.js';
import { shouldRefreshOnVisit } from '../src/lib/schedule.js';
import { readWanted, waitTarget } from '../src/lib/signed-in.js';
import { applyCapture, buildDashboard, normalizeSettings } from '../src/lib/store.js';

const TODAY = '2026-11-22';
const settings = normalizeSettings({ syncPrograms: ['hyatt', 'marriott'] });
const hyatt = (suffix, capturedAt = '2026-11-20T10:00:00.000Z', extra = {}) => ({
  program: 'hyatt', programName: 'World of Hyatt', accountKey: `hyatt:${suffix}`, capturedAt, sourcePage: 'awards',
  account: { memberSuffix: suffix, tier: 'Discoverist' }, points: { balance: 1000 }, awards: [], ...extra,
});

test('a member number not seen before adds an account; the others stay, and the popup shows them all', () => {
  let { records, saved } = applyCapture({}, [], hyatt('1111A'));
  assert.equal(saved.before, null);
  ({ records, saved } = applyCapture(records, [], hyatt('2222B')));
  assert.equal(saved.before, null, 'another member number is another account');
  ({ records, saved } = applyCapture(records, [], hyatt('1111A', '2026-11-21T10:00:00.000Z', { points: { balance: 1500 } })));
  assert.equal(saved.before.points.balance, 1000, 'a stored one is updated');
  assert.deepEqual(Object.keys(records).sort(), ['hyatt:1111A', 'hyatt:2222B']);
  assert.equal('profile' in records['hyatt:1111A'], false);
  const view = buildDashboard(records, settings, TODAY);
  assert.deepEqual(view.accounts.map(({ accountKey }) => accountKey), ['hyatt:1111A', 'hyatt:2222B']);
  assert.equal(view.hasSavedAccounts, true);
});

test('a sign-in to add another account does not take over a record saved before its number was known', () => {
  const unnumbered = { ...hyatt('x'), accountKey: 'hyatt:default', account: { memberSuffix: null, tier: 'Discoverist' } };
  const records = { 'hyatt:default': unnumbered };
  assert.deepEqual(Object.keys(applyCapture(records, [], hyatt('1111A')).records), ['hyatt:1111A'],
    'a read with the number adopts the only record, saved before it was known');
  assert.deepEqual(Object.keys(applyCapture(records, [], hyatt('2222B'), null, { another: true }).records).sort(),
    ['hyatt:2222B', 'hyatt:default'], 'signed in to add another: that record may be someone else\'s, and stays');
});

test('a sign-in to add another account waits for any account but the one signed in when it began', () => {
  const state = (signedInAccounts, lastResult = 'ok') => ({ auto: { hyatt: { lastResult, signedInAccounts } } });
  assert.deepEqual(waitTarget(state(['hyatt:1111A']), 'hyatt', null, true), { another: true, from: ['hyatt:1111A'], sawSignedOut: false },
    'someone is signed in: sign out first');
  assert.deepEqual(waitTarget(state([]), 'hyatt', null, true), { another: true, from: [], sawSignedOut: true });
  assert.deepEqual(waitTarget(state(['hyatt:1111A'], 'login-needed'), 'hyatt', null, true), { another: true, from: [], sawSignedOut: true });
  assert.deepEqual(waitTarget(state(['hyatt:1111A']), 'hyatt', 'hyatt:2222B', true), { expect: 'hyatt:2222B', sawSignedOut: false },
    "a card's own account wins");
  assert.deepEqual(waitTarget(state(['hyatt:1111A']), 'hyatt'), {}, 'anyone');

  const wait = { another: true, from: ['hyatt:1111A'] };
  assert.equal(readWanted(['hyatt:1111A'], wait), false, 'the same account again');
  assert.equal(readWanted(['hyatt:1111'], { another: true, from: ['hyatt:61111'] }), false, 'the same account, shown with fewer characters');
  assert.equal(readWanted(['hyatt:2222B'], wait), true, 'one stored, or new');
  assert.equal(readWanted([], wait), false, 'a read without a member number');
  assert.equal(readWanted(['hyatt:1111A'], { another: true, from: [] }), true, 'nobody was signed in');
  assert.equal(readWanted(['chase:0075-2'], { another: true, from: ['chase:0075', 'chase:2468'] }), true,
    'a Chase card of another sign-in with the same ending');
  assert.equal(readWanted(['hyatt:1111A'], { expect: 'hyatt:1111A' }), true);
  assert.equal(readWanted(['hyatt:1111A'], {}), true);
});

test('a Chase sign-in whose last read was one card\'s own page still counts as all its cards', () => {
  const card = (key, group) => ({ program: 'chase', accountKey: key, account: { memberSuffix: key.slice(6, 10) }, groupAt: group });
  const records = {
    'chase:1111': card('chase:1111', 'A'), 'chase:2222': card('chase:2222', 'A'), 'chase:3333': card('chase:3333', 'A'),
    'chase:1111-2': card('chase:1111-2', 'B'), 'chase:4444': card('chase:4444', 'B'),
  };
  // The quarterly follow-up read the Freedom card's home last: the status keeps that card alone.
  const state = { records, auto: { chase: { lastResult: 'ok', signedInAccounts: ['chase:1111'] } } };
  const wait = waitTarget(state, 'chase', null, true);
  assert.deepEqual(wait.from.sort(), ['chase:1111', 'chase:2222', 'chase:3333'], 'the whole sign-in, not the other with the same ending');
  assert.equal(readWanted(['chase:1111', 'chase:2222', 'chase:3333'], wait), false, 'the same sign-in again');
  assert.equal(readWanted(['chase:1111-2', 'chase:4444'], wait), true, 'the other sign-in');
  assert.equal(waitTarget(state, 'chase', 'chase:3333').sawSignedOut, true, 'already signed in as the expected card\'s sign-in');
  assert.equal(waitTarget(state, 'chase', 'chase:4444').sawSignedOut, false, 'another sign-in has to sign out first');
});

test('an old account whose site is signed in as another one asks for the switch', () => {
  const records = {
    'hyatt:1111A': hyatt('1111A', undefined, { awardsCapturedAt: '2026-11-20T10:00:00.000Z' }),
    'hyatt:2222B': hyatt('2222B', '2026-09-01T10:00:00.000Z', { awardsCapturedAt: '2026-09-01T10:00:00.000Z' }),
  };
  const auto = { hyatt: { lastResult: 'ok', signedInAccounts: ['hyatt:1111A'] } };
  const hyattOnly = normalizeSettings({ syncPrograms: ['hyatt'] });
  const dashboard = { ...buildDashboard(records, hyattOnly, TODAY), auto, grantedPrograms: ['hyatt'], revokedPrograms: [] };
  const step = nextStep({ dashboard });
  assert.equal(step.kind, 'stale-switch');
  assert.equal(step.text, 'World of Hyatt 82 天没更新');
  assert.deepEqual([step.action.type, step.action.expect, step.action.label, step.action.prominent], ['login', 'hyatt:2222B', '切换账户并抓取', true]);
  // Signed in as that one (or nobody known): the usual refresh.
  const readable = nextStep({ dashboard: { ...dashboard, auto: { hyatt: { lastResult: 'ok', signedInAccounts: ['hyatt:2222B'] } } } });
  assert.deepEqual([readable.kind, readable.action.label, readable.action.programIds], ['stale', '刷新', ['hyatt']]);
});

test('refresh on visit goes by the account a read would get, and by any account when that is unknown', () => {
  const on = normalizeSettings({ syncPrograms: ['hyatt'] });
  // Local times, so the calendar-day check does not depend on the machine's time zone.
  const local = (d, h) => new Date(2026, 10, d, h).toISOString();
  const now = Date.parse(local(22, 12));
  const records = {
    'hyatt:1111A': hyatt('1111A', local(1, 10), { awardsCapturedAt: local(1, 10) }),
    'hyatt:2222B': hyatt('2222B', local(22, 10), { awardsCapturedAt: local(22, 10) }),
  };
  const plan = (auto) => shouldRefreshOnVisit({ records, settings: on, auto, now, program: 'hyatt' });
  assert.deepEqual(plan({ lastResult: 'ok', signedInAccounts: ['hyatt:1111A'] }), { due: true, reason: 'stale' },
    "another account's read today does not hold back the one signed in");
  assert.deepEqual(plan({ lastResult: 'ok', signedInAccounts: ['hyatt:2222B'] }), { due: false, reason: 'today' });
  assert.deepEqual(plan({ lastResult: 'ok' }), { due: false, reason: 'today' }, 'nobody known: a read of any account today counts');
});

test('reminders name the account, and an old account signed in elsewhere says to switch', () => {
  const records = {
    'hyatt:2222B': hyatt('2222B', '2026-09-01T10:00:00.000Z', { awardsCapturedAt: '2026-09-01T10:00:00.000Z' }),
  };
  const [stale] = dueReminders({ records, settings, notified: {}, today: TODAY, auto: { hyatt: { signedInAccounts: ['hyatt:1111A'] } } }).notifications;
  assert.equal(stale.title, 'World of Hyatt 尾号 2222B：该刷新了');
  assert.match(stale.message, /网站当前登录的是别的账户/);
  const [plain] = dueReminders({ records, settings, notified: {}, today: TODAY }).notifications;
  assert.match(plain.message, /打开插件点刷新图标再抓一次/);
});

test('the export lists every account, by its member number', () => {
  const records = { a: hyatt('1111A'), b: hyatt('2222B') };
  const csv = toCSV(records, TODAY).split('\r\n');
  assert.match(csv[0], /^﻿?program,account,/);
  assert.match(csv[1], /^World of Hyatt,尾号 1111A/);
  assert.match(csv[2], /^World of Hyatt,尾号 2222B/);
  assert.deepEqual(Object.keys(JSON.parse(toJSON(records, 'x'))), ['exportedAt', 'records']);
});
