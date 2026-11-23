// Profiles (lib/profiles.js): whose accounts these are, and what that changes in the shared logic:
// which profile a new account joins, the popup's view of one profile, the top line, the schedule,
// reminders and the export.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { toCSV, toJSON } from '../src/lib/export.js';
import { nextStep } from '../src/lib/next-step.js';
import {
  currentProfileOf, freeProfileName, multipleProfiles, normalizeProfiles, profileIdOf, stampProfiles, whoseText,
} from '../src/lib/profiles.js';
import { dueReminders } from '../src/lib/reminders.js';
import { shouldAutoRefresh } from '../src/lib/schedule.js';
import { readWanted, waitTarget } from '../src/lib/signed-in.js';
import { applyCapture, normalizeSettings, profileDashboard } from '../src/lib/store.js';

const TODAY = '2026-11-22';
const PROFILES = [{ id: 'me', name: '我' }, { id: 'pw', name: '老婆' }];
const settings = normalizeSettings({ syncPrograms: ['hyatt', 'marriott'] });
const hyatt = (suffix, capturedAt = '2026-11-20T10:00:00.000Z', extra = {}) => ({
  program: 'hyatt', programName: 'World of Hyatt', accountKey: `hyatt:${suffix}`, capturedAt, sourcePage: 'awards',
  account: { memberSuffix: suffix, tier: 'Discoverist' }, points: { balance: 1000 }, awards: [], ...extra,
});

test('there is always a profile; names are cleaned, and an unknown profile means the first', () => {
  assert.deepEqual(normalizeProfiles(undefined), [{ id: 'me', name: '我' }]);
  assert.deepEqual(normalizeProfiles([{ id: 'a', name: '  小 \n 明  ' }, { id: 'a', name: 'twice' }, { id: 'bad id!', name: 'x' }, { id: 'b' }]),
    [{ id: 'a', name: '小 明' }, { id: 'b', name: '未命名' }]);
  assert.equal(profileIdOf({ profile: 'pw' }, PROFILES), 'pw');
  assert.equal(profileIdOf({ profile: 'gone' }, PROFILES), 'me');
  assert.equal(profileIdOf({}, PROFILES), 'me');
  assert.equal(currentProfileOf('gone', PROFILES), 'me');
  assert.deepEqual(Object.values(stampProfiles({ a: {}, b: { profile: 'pw' } }, PROFILES)).map(({ profile }) => profile), ['me', 'pw']);
  assert.equal(freeProfileName(PROFILES, ' 老婆 '), '老婆 2');
  assert.equal(freeProfileName(PROFILES, '  '), null);
  assert.equal(whoseText(PROFILES, 'pw'), '老婆的');
  assert.equal(whoseText(PROFILES.slice(0, 1), 'me'), '', 'with one profile nobody needs naming');
  assert.equal(multipleProfiles(PROFILES), true);
});

test("a new account joins the profile it was read for; a stored one keeps its own", () => {
  let { records } = applyCapture({}, [], hyatt('1111A'), null, 'pw');
  assert.equal(records['hyatt:1111A'].profile, 'pw');
  ({ records } = applyCapture(records, [], hyatt('1111A', '2026-11-21T10:00:00.000Z'), null, 'me'));
  assert.equal(records['hyatt:1111A'].profile, 'pw', 'read again while another profile is shown');
  ({ records } = applyCapture(records, [], hyatt('2222B'), null, 'me'));
  assert.equal(records['hyatt:2222B'].profile, 'me');
  const plain = applyCapture({}, [], hyatt('3333C')).records['hyatt:3333C'];
  assert.equal('profile' in plain, false, 'no profile given, none written');
});

test("the popup sees one profile; every profile's accounts tell who a site is signed in as", () => {
  const records = {
    'hyatt:1111A': { ...hyatt('1111A'), profile: 'me' },
    'hyatt:2222B': { ...hyatt('2222B', '2026-09-01T10:00:00.000Z'), awardsCapturedAt: '2026-09-01T10:00:00.000Z', profile: 'pw' },
    'marriott:5555': { ...hyatt('5555'), program: 'marriott', accountKey: 'marriott:5555' },
  };
  const view = profileDashboard(records, settings, TODAY, PROFILES, 'pw');
  assert.deepEqual(view.accounts.map(({ accountKey }) => accountKey), ['hyatt:2222B']);
  assert.deepEqual(view.allAccounts.map(({ accountKey, profile }) => `${accountKey}@${profile}`).sort(),
    ['hyatt:1111A@me', 'hyatt:2222B@pw', 'marriott:5555@me'], 'a record without a profile is the first one\'s');
  assert.equal(view.currentProfile, 'pw');
  assert.deepEqual(view.profileStats.pw, { accounts: 1, stale: 1, expiringSoon: 0 });
  assert.equal(view.profileStats.me.accounts, 2);
  assert.equal(profileDashboard(records, settings, TODAY, PROFILES, 'gone').currentProfile, 'me');

  // A Chase sign-in's cards are one card on the main page, and one account in the count.
  const chase = (ending) => ({ ...hyatt(ending), program: 'chase', programName: 'Chase Ultimate Rewards', accountKey: `chase:${ending}`,
    chaseGroupAt: '2026-11-20T10:00:00.000Z', profile: 'me' });
  const withChase = { ...records, 'chase:2468': chase('2468'), 'chase:0075': chase('0075'), 'chase:6004': chase('6004') };
  const both = normalizeSettings({ syncPrograms: ['hyatt', 'marriott', 'chase'] });
  assert.equal(profileDashboard(withChase, both, TODAY, PROFILES, 'me').profileStats.me.accounts, 3);
});

test('a profile without accounts asks for its sign-ins; an old account signed in elsewhere asks for the switch', () => {
  const mine = { ...hyatt('1111A'), profile: 'me' };
  const empty = profileDashboard({ 'hyatt:1111A': mine }, settings, TODAY, PROFILES, 'pw');
  assert.equal(nextStep({ dashboard: { ...empty, grantedPrograms: ['hyatt', 'marriott'], revokedPrograms: [] } }).kind, 'profile-empty');

  // Her Hyatt is old, and the site is signed in as mine: the line offers the switch to hers.
  const hers = { ...hyatt('2222B', '2026-09-01T10:00:00.000Z'), awardsCapturedAt: '2026-09-01T10:00:00.000Z', profile: 'pw' };
  const records = { 'hyatt:1111A': mine, 'hyatt:2222B': hers };
  const auto = { hyatt: { lastResult: 'ok', signedInAccounts: ['hyatt:1111A'] } };
  const hyattOnly = normalizeSettings({ syncPrograms: ['hyatt'] });
  const dashboard = { ...profileDashboard(records, hyattOnly, TODAY, PROFILES, 'pw'), auto, grantedPrograms: ['hyatt'], revokedPrograms: [] };
  const step = nextStep({ dashboard });
  assert.equal(step.kind, 'stale-switch');
  assert.equal(step.text, 'World of Hyatt 82 天没更新');
  assert.deepEqual([step.action.type, step.action.expect, step.action.label, step.action.prominent], ['login', 'hyatt:2222B', '切换账户并抓取', true]);
  // Signed in as hers (or nobody known): the usual refresh.
  const readable = nextStep({ dashboard: { ...dashboard, auto: { hyatt: { lastResult: 'ok', signedInAccounts: ['hyatt:2222B'] } } } });
  assert.deepEqual([readable.kind, readable.action.label], ['stale', '全部刷新']);
  // A site that another profile already has is not "never captured" for this one.
  const other = profileDashboard({ 'hyatt:1111A': mine, 'marriott:5555': { ...hyatt('5555'), program: 'marriott', accountKey: 'marriott:5555', profile: 'pw' } },
    settings, TODAY, PROFILES, 'me');
  assert.notEqual(nextStep({ dashboard: { ...other, grantedPrograms: ['hyatt', 'marriott'], revokedPrograms: [] } })?.kind, 'new-program');
});

test("a profile's sign-in waits for one of its accounts, or a new one given to it", () => {
  const owners = { 'hyatt:1111A': 'me', 'hyatt:2222B': 'pw' };
  const ownerOf = (key) => owners[key];
  assert.equal(readWanted(['hyatt:1111A'], { profile: 'pw' }, ownerOf), false);
  assert.equal(readWanted(['hyatt:2222B'], { profile: 'pw' }, ownerOf), true);
  assert.equal(readWanted(['hyatt:1111A'], { expect: 'hyatt:1111A' }, ownerOf), true);
  assert.equal(readWanted(['hyatt:1111A'], {}, ownerOf), true);
  const state = (signedInAccounts, lastResult = 'ok') => ({
    profiles: PROFILES, records: { 'hyatt:1111A': { profile: 'me' }, 'hyatt:2222B': { profile: 'pw' } }, auto: { hyatt: { lastResult, signedInAccounts } },
  });
  assert.deepEqual(waitTarget(state(['hyatt:1111A']), 'hyatt', null, 'pw'), { profile: 'pw', sawSignedOut: false }, 'mine is signed in: sign out first');
  assert.deepEqual(waitTarget(state(['hyatt:2222B']), 'hyatt', null, 'pw'), { profile: 'pw', sawSignedOut: true });
  assert.deepEqual(waitTarget(state(['hyatt:1111A'], 'login-needed'), 'hyatt', null, 'pw'), { profile: 'pw', sawSignedOut: true });
  assert.deepEqual(waitTarget(state(['hyatt:1111A']), 'hyatt', null, 'gone'), {}, 'an unknown profile waits for anyone');
  assert.deepEqual(waitTarget(state(['hyatt:1111A']), 'hyatt', 'hyatt:2222B', 'pw'), { expect: 'hyatt:2222B', sawSignedOut: false });
});

test('the scheduled refresh goes by the account a read would get, and by the oldest when that is unknown', () => {
  const on = normalizeSettings({ autoRefreshDays: 7, syncPrograms: ['hyatt'] });
  const now = Date.parse('2026-11-22T12:00:00.000Z');
  const records = {
    'hyatt:1111A': hyatt('1111A', '2026-11-01T10:00:00.000Z', { awardsCapturedAt: '2026-11-01T10:00:00.000Z' }),
    'hyatt:2222B': hyatt('2222B', '2026-11-21T10:00:00.000Z', { awardsCapturedAt: '2026-11-21T10:00:00.000Z' }),
  };
  const plan = (auto) => shouldAutoRefresh({ records, settings: on, auto, now, program: 'hyatt' });
  assert.deepEqual(plan({ lastResult: 'ok', signedInAccounts: ['hyatt:1111A'] }), { due: true, reason: 'stale' },
    "another account's fresh read does not hold back the one signed in");
  assert.deepEqual(plan({ lastResult: 'ok', signedInAccounts: ['hyatt:2222B'] }), { due: false, reason: 'fresh' });
  assert.deepEqual(plan({ lastResult: 'ok' }), { due: true, reason: 'stale' }, 'nobody known: every account counts');
});

test("reminders name the profile, and an old account signed in elsewhere says to switch", () => {
  const records = {
    'hyatt:2222B': { ...hyatt('2222B', '2026-09-01T10:00:00.000Z'), awardsCapturedAt: '2026-09-01T10:00:00.000Z', profile: 'pw' },
  };
  const { notifications } = dueReminders({
    records, settings, notified: {}, today: TODAY, profiles: PROFILES, auto: { hyatt: { signedInAccounts: ['hyatt:1111A'] } },
  });
  const [stale] = notifications;
  assert.equal(stale.title, '老婆 · World of Hyatt 尾号 2222B：该刷新了');
  assert.match(stale.message, /网站当前登录的是别的账户/);
  const single = dueReminders({ records, settings, notified: {}, today: TODAY, profiles: PROFILES.slice(0, 1) }).notifications[0];
  assert.equal(single.title, 'World of Hyatt 尾号 2222B：该刷新了');
  assert.match(single.message, /打开插件点刷新图标再抓一次/);
});

test('with two profiles or more, the export says whose each account is', () => {
  const records = { a: { ...hyatt('1111A'), profile: 'me' }, b: { ...hyatt('2222B'), profile: 'pw' } };
  const csv = toCSV(records, TODAY, PROFILES).split('\r\n');
  assert.match(csv[0], /^﻿?profile,program,/);
  assert.match(csv[1], /^我,World of Hyatt,尾号 1111A/);
  assert.match(csv[2], /^老婆,World of Hyatt,尾号 2222B/);
  assert.doesNotMatch(toCSV(records, TODAY, PROFILES.slice(0, 1)), /profile/);
  assert.deepEqual(JSON.parse(toJSON(records, 'x', PROFILES)).profiles, PROFILES);
  assert.equal(JSON.parse(toJSON(records, 'x', PROFILES.slice(0, 1))).profiles, undefined);
});
