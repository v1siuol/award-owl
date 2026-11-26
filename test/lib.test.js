import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { captureChanges, trackCapture } from '../src/lib/capture-changes.js';
import { expiryIsFar, firstReminderDays } from '../src/lib/expiry.js';
import { applyOrder, moveKey, stepKey } from '../src/lib/order.js';
import { addMonths, calendarSpan, daysBetween, findDate, lastDateIn, spanText, todayISO } from '../src/lib/dates.js';
import { csvCell, toCSV, toJSON } from '../src/lib/export.js';
import { dueReminders } from '../src/lib/reminders.js';
import { FRESH_READ_MS, freshRead, shouldRefreshOnVisit } from '../src/lib/schedule.js';
import {
  applyCapture, buildDashboard, nextExpirationFor, normalizeSettings, staleAccountsFor, staleAge, upcomingCount, upcomingExpirationsFor, urgencyOf,
} from '../src/lib/store.js';
import { htmlToLines } from '../src/lib/text.js';
import { maskRecords } from '../src/lib/mask.js';
import { PROGRAMS, programById } from '../src/lib/programs.js';
import { wantedFollow } from '../src/lib/sections.js';

const TODAY = '2026-11-20';
const SETTINGS = normalizeSettings({ syncPrograms: ['hyatt', 'alaska'] });

function record(overrides = {}) {
  return {
    program: 'hyatt',
    programName: 'World of Hyatt',
    accountKey: 'hyatt:789A',
    account: { memberSuffix: '789A', tier: 'Discoverist', status: null },
    points: { balance: 381, lastActivity: null, expiresAt: null, expiresInferred: false },
    awards: [],
    sourcePage: 'awards',
    url: 'https://www.hyatt.com/profile/en-US/awards',
    capturedAt: '2026-11-20T12:00:00.000Z',
    warnings: [],
    ...overrides,
  };
}
const award = (id, expiresAt, label = 'Free Night Award') => ({ id, type: 'free-night', label, category: null, expiresAt, expiresText: null, details: [] });

test('findDate formats and ordering', () => {
  assert.equal(findDate('Expires Nov 20, 2026'), '2026-11-20');
  assert.equal(findDate('Expires November 5th 2026'), '2026-11-05');
  assert.equal(findDate('valid until 5 Dec 2026'), '2026-12-05');
  assert.equal(findDate('2027-02-28'), '2027-02-28');
  assert.equal(findDate('Exp 03/01/27'), '2027-03-01');
  assert.equal(findDate('Feb 30, 2027'), null);
  assert.equal(findDate('Issued Jan 2, 2026 · Expires Jul 1, 2026'), '2026-01-02', 'earliest date in the text wins');
  assert.equal(findDate('no date here'), null);
  assert.equal(findDate('2026年10月14日'), '2026-10-14');
  assert.equal(lastDateIn('Sep 29 - Oct 2, 2026'), '2026-10-02');
  assert.equal(lastDateIn('Dec 30, 2025 – Jan 2, 2026'), '2026-01-02');
  assert.equal(lastDateIn('Oct 14, 2026'), '2026-10-14');
  assert.equal(lastDateIn('2026-10-14'), '2026-10-14', 'ISO dashes are not a range');
});

test('date arithmetic', () => {
  assert.equal(addMonths('2026-10-30', 24), '2028-10-30');
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2027-12-15', 2), '2028-02-15');
  assert.equal(daysBetween('2026-11-20', '2026-11-25'), 5);
  assert.equal(daysBetween('2026-11-20', '2026-11-19'), -1);
  assert.equal(daysBetween('2026-03-07', '2026-03-09'), 2, 'DST changes do not skew the count');
  assert.equal(todayISO(new Date(2026, 10, 20, 23, 59)), '2026-11-20');
});

test('htmlToLines keeps inline text together and drops scripts', () => {
  assert.deepEqual(
    htmlToLines('<div>Expires <span>Dec 10,</span> <b>2026</b></div><script>var x = "<p>no</p>";</script><p>A &amp; B&nbsp;C</p>'),
    ['Expires Dec 10, 2026', 'A & B C'],
  );
});

test('settings normalization', () => {
  const defaults = {
    reminderDays: [180, 60, 7], staleDays: 30, autoCapture: true, syncPrograms: [], notifications: true,
  };
  assert.deepEqual(normalizeSettings(), defaults);
  assert.deepEqual(normalizeSettings({ reminderDays: '7， 30,30 abc 90', staleDays: '14' }), { ...defaults, reminderDays: [90, 30, 7], staleDays: 14 });
  assert.deepEqual(normalizeSettings({ reminderDays: '', staleDays: 'x' }), defaults);
  assert.deepEqual(normalizeSettings({ autoCapture: false }), { ...defaults, autoCapture: false });
  assert.equal('autoRefreshDays' in normalizeSettings({ autoRefreshDays: 7 }), false, 'the scheduled refresh is gone: its setting is not kept');
  assert.equal(normalizeSettings({ autoCapture: 'no' }).autoCapture, true, 'only a real false turns refresh on visit off');
  assert.deepEqual(normalizeSettings({ syncPrograms: ['marriott', 'unknown', 'marriott', 'hyatt'] }).syncPrograms, ['hyatt', 'marriott']);
  assert.deepEqual(normalizeSettings({ syncPrograms: 'hyatt' }).syncPrograms, []);
  assert.equal(normalizeSettings({ notifications: false }).notifications, false);
  assert.equal(normalizeSettings({ notifications: 'no' }).notifications, true, 'only a real false turns them off');
});

test('refresh on visiting hyatt.com: on by default, at most once a day', () => {
  // Local-time timestamps, so the calendar-day check does not depend on the machine's time zone.
  const local = (d, h) => new Date(2026, 10, d, h).toISOString();
  const now = Date.parse(local(20, 21));
  const on = normalizeSettings({ syncPrograms: ['hyatt'] });
  const at = (iso) => applyCapture({}, [], record({ capturedAt: iso })).records;
  assert.deepEqual(shouldRefreshOnVisit({ records: {}, settings: normalizeSettings({ autoCapture: false, syncPrograms: ['hyatt'] }), now }), { due: false, reason: 'off' });
  assert.deepEqual(shouldRefreshOnVisit({ records: {}, settings: on, now }), { due: true, reason: 'never' });
  assert.deepEqual(shouldRefreshOnVisit({ records: at(local(20, 0)), settings: on, now }), { due: false, reason: 'today' }, 'earlier today');
  assert.deepEqual(shouldRefreshOnVisit({ records: at(local(19, 23)), settings: on, now }), { due: true, reason: 'stale' }, 'late yesterday');
  assert.deepEqual(
    shouldRefreshOnVisit({ records: at(local(18, 10)), settings: on, now, auto: { lastAttemptAt: local(20, 8) } }),
    { due: false, reason: 'today' },
    'an attempt today counts even if it failed',
  );
  assert.deepEqual(
    shouldRefreshOnVisit({ records: at(local(18, 10)), settings: on, now, auto: { lastAttemptAt: local(20, 8), signedInAt: local(20, 9) } }),
    { due: true, reason: 'stale' },
    'but not one that found the site signed out, once a read has shown the user signed in',
  );
  assert.deepEqual(
    shouldRefreshOnVisit({ records: at(local(18, 10)), settings: on, now, auto: { lastAttemptAt: local(20, 10), signedInAt: local(20, 9) } }),
    { due: false, reason: 'today' },
    'an attempt after that sign-in counts again',
  );
  const otherPageOnly = applyCapture({}, [], record({ sourcePage: 'other', capturedAt: local(20, 8) })).records;
  assert.deepEqual(shouldRefreshOnVisit({ records: otherPageOnly, settings: on, now }), { due: true, reason: 'never' },
    'only awards-page reads count for a site with awards');
});

test('refresh on visit requires a selected program even when enabled', () => {
  const settings = normalizeSettings({ autoCapture: true, syncPrograms: ['marriott'] });
  assert.deepEqual(shouldRefreshOnVisit({ settings, program: 'hyatt' }), { due: false, reason: 'not-selected' });
  assert.deepEqual(shouldRefreshOnVisit({ settings, program: 'marriott' }), { due: true, reason: 'never' });
  assert.deepEqual(shouldRefreshOnVisit({ settings: { ...settings, syncPrograms: [] }, program: 'marriott' }), { due: false, reason: 'not-selected' });
});

test('a run of every site passes over a site read in full within the hour, every account of it', () => {
  const now = Date.parse('2026-11-20T12:00:00.000Z');
  const ago = (minutes) => new Date(now - minutes * 60_000).toISOString();
  const read = (key, minutes, extra = {}) => ({ [key]: { program: 'hyatt', accountKey: key, capturedAt: ago(minutes), awardsCapturedAt: ago(minutes), ...extra } });
  const ok = (minutes) => ({ lastResult: 'ok', lastAttemptAt: ago(minutes) });
  const fresh = (records, auto) => freshRead({ records, auto, program: 'hyatt', now });
  assert.deepEqual(fresh(read('hyatt:1', 10), ok(10)), { at: ago(10) });
  assert.deepEqual(fresh({ ...read('hyatt:1', 10), ...read('hyatt:2', 30) }, ok(10)), { at: ago(30) }, 'the oldest account');
  assert.equal(fresh({ ...read('hyatt:1', 10), ...read('hyatt:2', 61) }, ok(10)), null, 'another account not read this hour');
  assert.equal(fresh(read('hyatt:1', 10), { ...ok(10), lastResult: 'partial' }), null, 'a run that missed a page');
  assert.equal(fresh(read('hyatt:1', 10), { ...ok(10), lastResult: 'running' }), null, 'a run still going');
  assert.equal(fresh(read('hyatt:1', 10), ok(FRESH_READ_MS / 60_000)), null, 'the run an hour ago');
  assert.equal(fresh(read('hyatt:1', 10), undefined), null, 'no run on record (a visit read in place)');
  assert.equal(fresh(read('hyatt:1', 10, { awardsCapturedAt: null }), ok(10)), null, 'awards never read in full');
  assert.equal(fresh({}, ok(10)), null, 'no account yet');
  assert.equal(fresh({ ...read('hyatt:1', 10), ...read('marriott:1', 300, { program: 'marriott' }) }, ok(10)) && true, true, 'other sites do not count');
});

test('the whole member number stays from the read that showed it, and goes from masked exports', () => {
  const whole = { memberSuffix: '789A', memberNumber: '12345789A', tier: 'Discoverist', status: null };
  let state = applyCapture({}, [], record({ account: whole }));
  state = applyCapture(state.records, state.history, record({ sourcePage: 'activity', capturedAt: '2026-11-21T12:00:00.000Z' }));
  assert.equal(state.records['hyatt:789A'].account.memberNumber, '12345789A', 'a page showing only the ending keeps it');
  const other = applyCapture({}, [], record({ account: { ...whole, memberNumber: '99999999X' } })).records['hyatt:789A'];
  assert.equal(other.account.memberNumber, undefined, 'a number that does not end in the account\'s ending is not kept');
  const masked = maskRecords(state.records);
  assert.doesNotMatch(toJSON(masked) + toCSV(masked, TODAY), /12345789A|789A/);
  assert.equal(Object.hasOwn(Object.values(masked)[0].account, 'memberNumber'), false);
});

test('awards page capture replaces the award list; other pages keep it', () => {
  let state = applyCapture({}, [], record({ awards: [award('a', '2026-12-10'), award('b', '2027-01-01')] }));
  assert.equal(state.records['hyatt:789A'].awards.length, 2);
  assert.equal(state.records['hyatt:789A'].awardsCapturedAt, '2026-11-20T12:00:00.000Z');

  state = applyCapture(state.records, state.history, record({
    sourcePage: 'other',
    awards: [],
    capturedAt: '2026-11-21T12:00:00.000Z',
    points: { balance: 1631, lastActivity: '2026-11-01', expiresAt: '2028-11-01', expiresInferred: true },
  }));
  const r = state.records['hyatt:789A'];
  assert.equal(r.awards.length, 2, 'awards survive a non-awards capture');
  assert.equal(r.points.balance, 1631);
  assert.equal(r.points.expiresAt, '2028-11-01');
  assert.equal(r.awardsCapturedAt, '2026-11-20T12:00:00.000Z');

  state = applyCapture(state.records, state.history, record({ awards: [award('b', '2027-01-01')], points: { balance: null, lastActivity: null, expiresAt: null } }));
  const r2 = state.records['hyatt:789A'];
  assert.deepEqual(r2.awards.map((a) => a.id), ['b'], 'a used award disappears');
  assert.equal(r2.points.balance, 1631, 'a missing balance does not wipe the old one');
  assert.equal(r2.points.expiresAt, '2028-11-01', 'older activity does not replace newer');
  assert.equal(state.history.length, 3);
  assert.equal(state.history[0].source, 'manual');
  state = applyCapture(state.records, state.history, record({ captureSource: 'auto-visit' }));
  assert.equal(state.history[0].source, 'auto-visit');
});

test('capture changes compare the final account to its baseline across pages and key adoption', () => {
  const original = record({
    accountKey: 'hyatt:default',
    account: { memberSuffix: null, tier: 'Discoverist' },
    awards: [award('old', '2026-12-10', 'Old award'), award('expired', '2026-11-01', 'Expired award')],
  });
  const initial = applyCapture({}, [], original);
  const updates = new Map();
  const first = applyCapture(initial.records, initial.history, record({
    points: { balance: 500 },
    awards: [award('new', '2027-01-01', 'New award')],
  }));
  trackCapture(updates, first.saved);
  const second = applyCapture(first.records, first.history, record({
    sourcePage: 'activity',
    points: { balance: 381, lastActivity: '2026-11-01', expiresAt: '2028-11-01', expiresInferred: true },
  }));
  trackCapture(updates, second.saved);
  assert.deepEqual([...updates.keys()], ['hyatt:789A']);
  assert.deepEqual(captureChanges(updates.get('hyatt:789A'), TODAY), [
    '最后一次积分活动 2026-11-01',
    '新增 New award（2027-01-01 到期）',
    '移除 Old award（2026-12-10 到期）',
  ]);
});

test('capture changes show a balance delta and ignore a repeated capture', () => {
  const initial = applyCapture({}, [], record());
  const updated = applyCapture(initial.records, initial.history, record({ points: { balance: 1381 } }));
  assert.deepEqual(captureChanges(updated.saved, TODAY), ['积分 +1,000（381 → 1,381）']);
  const repeated = applyCapture(updated.records, updated.history, record({ points: { balance: 1381 }, capturedAt: '2026-11-21T12:00:00.000Z' }));
  assert.deepEqual(captureChanges(repeated.saved, TODAY), []);
});

test('an Account Activity capture replaces the stored activity date, even a later one', () => {
  let state = applyCapture({}, [], record({
    sourcePage: 'other',
    awards: [],
    points: { balance: 500, lastActivity: '2026-11-08', expiresAt: '2028-11-08', expiresInferred: true },
  }));
  state = applyCapture(state.records, state.history, record({
    sourcePage: 'activity',
    awards: [],
    points: { balance: 500, lastActivity: '2026-10-14', expiresAt: '2028-10-14', expiresInferred: true },
  }));
  assert.equal(state.records['hyatt:789A'].points.expiresAt, '2028-10-14');
  state = applyCapture(state.records, state.history, record({
    sourcePage: 'activity',
    awards: [],
    points: { balance: 500, lastActivity: null, expiresAt: null, expiresInferred: false },
  }));
  assert.equal(state.records['hyatt:789A'].points.expiresAt, '2028-10-14', 'an activity page with no rows keeps the date');
});

test('accounts: default record is adopted, different members stay separate', () => {
  let state = applyCapture({}, [], record({ accountKey: 'hyatt:default', account: { memberSuffix: null, tier: 'Discoverist', status: null } }));
  assert.deepEqual(Object.keys(state.records), ['hyatt:default']);
  state = applyCapture(state.records, state.history, record());
  assert.deepEqual(Object.keys(state.records), ['hyatt:789A']);
  state = applyCapture(state.records, state.history, record({ accountKey: 'hyatt:111B', account: { memberSuffix: '111B', tier: 'Globalist', status: null } }));
  assert.deepEqual(Object.keys(state.records).sort(), ['hyatt:111B', 'hyatt:789A']);
});

test('dashboard sorts awards and counts the ones due within 60 days', () => {
  const { records } = applyCapture({}, [], record({
    awards: [award('later', '2027-01-20'), award('none', null), award('gone', '2026-11-01'),
      award('soon', '2026-11-25'), award('last-day', '2027-01-19')],
  }));
  const dash = buildDashboard(records, SETTINGS, TODAY);
  const acc = dash.accounts[0];
  assert.deepEqual(acc.awards.map((a) => [a.id, a.daysLeft, a.urgency]), [
    ['soon', 5, 'critical'],
    ['last-day', 60, 'soon'],
    ['later', 61, 'ok'],
    ['none', null, 'unknown'],
    ['gone', -19, 'expired'],
  ]);
  assert.equal(dash.expiringSoon, 2);
  assert.equal(acc.stale, false);
});

test('disabled programs are excluded from the dashboard, badge and reminders while their records remain', () => {
  const { records } = applyCapture({}, [], record({ awards: [award('soon', '2026-11-25')] }));
  const paused = normalizeSettings();
  const hidden = buildDashboard(records, paused, TODAY);
  assert.equal(hidden.hasSavedAccounts, true);
  assert.equal(hidden.expiringSoon, 0);
  assert.deepEqual(hidden.accounts, []);
  const reminders = dueReminders({ records, settings: paused, today: TODAY });
  assert.deepEqual(reminders.notifications, []);
  assert.deepEqual(reminders.notified, {});

  const restored = buildDashboard(records, SETTINGS, TODAY);
  assert.equal(restored.accounts[0].points.balance, 381);
  assert.equal(restored.expiringSoon, 1);
  assert.equal(dueReminders({ records, settings: SETTINGS, notified: reminders.notified, today: TODAY }).notifications.length, 1);
});

test('expiry highlights sort points, awards and tracked credits across accounts', () => {
  const hyatt = record({
    points: { balance: 381, expiresAt: TODAY, expiresInferred: true },
    awards: [
      award('expired', '2026-11-19'), award('unknown', null),
      award('soon', '2026-11-28'), award('outside', '2027-01-20'),
    ],
  });
  const alaska = record({
    program: 'alaska', programName: 'Alaska Airlines', accountKey: 'alaska:1234',
    account: { memberSuffix: '1234', tier: 'Atmos Member' },
    points: { balance: 500, expiresAt: '2026-11-21' },
    credits: { alaskaWallet: { entries: [
      { ...award('credit', '2027-01-19', 'Wallet Credit'), amount: 25, currency: 'USD' },
    ] } },
  });
  const dashboard = buildDashboard({ [hyatt.accountKey]: hyatt, [alaska.accountKey]: alaska }, SETTINGS, TODAY);
  const upcoming = upcomingExpirationsFor(dashboard.accounts);
  assert.deepEqual(upcoming.map(({ item, programName, memberSuffix }) =>
    [item.label, item.daysLeft, programName, memberSuffix]), [
    ['积分', 0, 'World of Hyatt', '789A'],
    ['Free Night Award', 8, 'World of Hyatt', '789A'],
    ['Wallet Credit', 60, 'Alaska Airlines', '1234'],
  ]);
  assert.equal(upcoming[0].item.expiresInferred, true);
  assert.equal(upcoming[2].item.amount, 25);
  assert.equal(dashboard.expiringSoon, 3, 'the toolbar counts what the summary lists, points included');
  const empty = buildDashboard({ empty: record({ points: { balance: 0, expiresAt: TODAY } }) }, SETTINGS, TODAY);
  assert.deepEqual(upcomingExpirationsFor(empty.accounts), []);
});

test('"expiring soon" is one rule: red within 7 days, orange within 60', () => {
  assert.deepEqual([0, 7, 8, 60, 61].map(urgencyOf), ['critical', 'critical', 'soon', 'soon', 'ok']);
  assert.equal(urgencyOf(-1), 'expired');
  assert.equal(urgencyOf(null), 'unknown');
});

test('the summary merges identical lines of one account and names the next thing after 60 days', () => {
  const twin = (id) => award(id, '2026-12-10', 'Category 1-4 Free Night Award');
  const hyatt = record({ awards: [twin('a'), twin('b'), award('later', '2027-01-20', 'Suite Upgrade Award')] });
  const other = record({ accountKey: 'hyatt:1111', account: { memberSuffix: '1111', tier: 'Discoverist' }, awards: [twin('c')] });
  const { accounts } = buildDashboard({ [hyatt.accountKey]: hyatt, [other.accountKey]: other }, SETTINGS, TODAY);
  const upcoming = upcomingExpirationsFor(accounts);
  assert.deepEqual(upcoming.map(({ item, count, accountKey }) => [item.label, count, accountKey]), [
    ['Category 1-4 Free Night Award', 1, 'hyatt:1111'],
    ['Category 1-4 Free Night Award', 2, 'hyatt:789A'],
  ], 'the same award in two accounts stays two lines');
  assert.equal(upcomingCount(upcoming), 3);
  assert.equal(nextExpirationFor(accounts).item.label, 'Suite Upgrade Award');
  assert.equal(nextExpirationFor([]), null);
});

test('accounts too old to trust are listed for the summary', () => {
  const fresh = record();
  const old = record({ accountKey: 'hyatt:1111', capturedAt: '2026-09-01T12:00:00.000Z', awardsCapturedAt: '2026-09-01T12:00:00.000Z' });
  const { accounts } = buildDashboard(applyCapture(applyCapture({}, [], fresh).records, [], { ...old, account: { memberSuffix: '1111' } }).records,
    SETTINGS, TODAY);
  assert.deepEqual(staleAccountsFor(accounts).map((acc) => [acc.accountKey, acc.refreshAge]), [['hyatt:1111', 80]]);
});

test('reminders catch up, fire once per threshold, skip expired', () => {
  const { records } = applyCapture({}, [], record({
    awards: [award('soon', '2026-11-25'), award('mid', '2027-02-28'), award('gone', '2026-11-01')],
  }));
  const first = dueReminders({ records, settings: SETTINGS, notified: {}, today: TODAY });
  assert.deepEqual(first.notifications.map((n) => n.id).sort(), [
    'award|hyatt:789A|mid|180',
    'award|hyatt:789A|soon|7',
  ]);
  assert.match(first.notifications.find((n) => n.id.endsWith('|7')).message, /还剩 5 天/);

  const again = dueReminders({ records, settings: SETTINGS, notified: first.notified, today: TODAY });
  assert.equal(again.notifications.length, 0, 'no repeats on the same day');

  const later = dueReminders({ records, settings: SETTINGS, notified: first.notified, today: '2027-01-05' });
  assert.deepEqual(later.notifications.map((n) => n.id).filter((id) => id.startsWith('award')), ['award|hyatt:789A|mid|60']);
});

test('stale reminder fires once per capture', () => {
  const { records } = applyCapture({}, [], record({ capturedAt: '2026-10-01T12:00:00.000Z' }));
  const first = dueReminders({ records, settings: SETTINGS, notified: {}, today: TODAY });
  assert.equal(first.notifications.length, 1);
  assert.match(first.notifications[0].message, /50 天没更新/);
  assert.equal(dueReminders({ records, settings: SETTINGS, notified: first.notified, today: '2026-11-25' }).notifications.length, 0);
});

test('CSV export escapes text and guards formulas', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell(-3), '-3');
  const { records } = applyCapture({}, [], record({ awards: [award('a', '2026-12-10', 'Category 1-4, Free Night')] }));
  const lines = toCSV(records, TODAY).replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^World of Hyatt,尾号 789A,Discoverist,381,,,free-night,"Category 1-4, Free Night",,2026-12-10,20,/);
  assert.equal(JSON.parse(toJSON(records, 'x')).records.length, 1);
});

test('manifest points at files that exist and asks for narrow permissions', () => {
  const root = new URL('../', import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', root), 'utf8'));
  const files = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
  ];
  for (const f of files) assert.ok(existsSync(new URL(f, root)), `missing ${f}`);
  assert.ok(!manifest.permissions.includes('tabs'));
  assert.ok(!manifest.permissions.includes('activeTab'), 'every read goes through the opt-in site permission');
  assert.equal(manifest.host_permissions, undefined, 'no host access until the user opts in');
  assert.deepEqual(manifest.optional_host_permissions, ['https://*.hyatt.com/*', 'https://*.marriott.com/*', 'https://*.hilton.com/*', 'https://*.ihg.com/*', 'https://www.united.com/*', 'https://www.delta.com/*', 'https://www.aa.com/*', 'https://www.alaskaair.com/*', 'https://www.aircanada.com/*', 'https://www.cathaypacific.com/*', 'https://www.jal.co.jp/*', 'https://www121.jal.co.jp/*', 'https://jallogin.jal.co.jp/*', 'https://www.bilt.com/*', 'https://ultimaterewardspoints.chase.com/*', 'https://secure.chase.com/*', 'https://myaccounts.capitalone.com/*', 'https://secure.bankofamerica.com/*', 'https://global.americanexpress.com/*']);
  assert.equal(manifest.content_scripts, undefined);
});

test('time left reads as years, months and days', () => {
  const today = '2026-11-21';
  assert.equal(spanText(today, '2026-11-21'), '');
  assert.equal(spanText(today, '2026-11-30'), '9 天');
  assert.equal(spanText(today, '2026-12-21'), '1 个月');
  assert.equal(spanText(today, '2027-03-11'), '3 个月 18 天', '110 days');
  assert.equal(spanText(today, '2028-10-14'), '1 年 10 个月', 'days are dropped from a year on');
  assert.equal(spanText(today, '2027-11-21'), '1 年');
  assert.equal(spanText(today, '2026-11-20'), null, 'already past');
  assert.deepEqual(calendarSpan('2027-01-31', '2027-03-01'), { years: 0, months: 1, days: 1 }, 'month ends clamp to Feb 28');
  assert.deepEqual(calendarSpan('2028-02-29', '2029-02-28'), { years: 1, months: 0, days: 0 }, 'leap day');
});

test('a far-off activity-based expiry stays quiet until the first reminder', () => {
  const today = '2026-11-21';
  const points = (expiresAt, lastActivity = '2026-10-14') => ({ balance: 100, lastActivity, expiresAt, expiresInferred: true });
  assert.equal(firstReminderDays(undefined), 180);
  assert.equal(firstReminderDays({ reminderDays: [60, 7] }), 60);
  const hyatt = programById('hyatt');
  assert.equal(expiryIsFar(hyatt, points('2028-10-14'), today), true);
  assert.equal(expiryIsFar(hyatt, points('2027-05-01'), today), false, 'within 180 days');
  assert.equal(expiryIsFar(hyatt, points('2027-05-01'), today, { reminderDays: [60] }), true, 'follows the reminder setting');
  assert.equal(expiryIsFar(programById('american'), { expiresAt: '2028-10-14' }, today), true,
    'American shows only the date, and its miles lapse after 24 months without activity too');
  assert.equal(expiryIsFar({ name: 'Fixed' }, { expiresAt: '2028-10-14', lastActivity: '2026-10-14' }, today), false,
    'a program without an inactivity rule always shows its date');

  const capture = (before, after) => captureChanges({ before: before && record({ points: before }), after: record({ points: after }) }, today);
  assert.ok(!capture(points('2028-10-14'), points('2028-11-17', '2026-11-17')).some((l) => l.startsWith('积分到期日')), 'pushed later: routine');
  assert.ok(capture(points('2027-03-01', '2025-03-01'), points('2027-04-01', '2025-04-01')).some((l) => l.startsWith('积分到期日')), 'near: reported');
  assert.ok(capture(points('2028-11-17', '2026-11-17'), points('2028-10-14')).some((l) => l.startsWith('积分到期日')), 'moved earlier: reported');
});

test('the user\'s card order', () => {
  const cards = ['bilt:default', 'hyatt:789A', 'marriott:6789', 'united:3456'].map((accountKey) => ({ accountKey }));
  const keys = (list) => list.map((c) => c.accountKey);
  assert.deepEqual(keys(applyOrder(cards, [])), ['bilt:default', 'hyatt:789A', 'marriott:6789', 'united:3456']);
  assert.deepEqual(keys(applyOrder(cards, ['united:3456', 'hyatt:789A', 'gone:0000'])),
    ['united:3456', 'hyatt:789A', 'bilt:default', 'marriott:6789'], 'unknown keys are ignored, new accounts follow');
  const order = ['a', 'b', 'c', 'd'];
  assert.deepEqual(moveKey(order, 'd', 'a'), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveKey(order, 'a', 'c', true), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveKey(order, 'b', 'b'), order);
  assert.deepEqual(stepKey(order, 'c', -1), ['a', 'c', 'b', 'd']);
  assert.deepEqual(stepKey(order, 'a', -1), order, 'already first');
  assert.deepEqual(stepKey(order, 'd', 1), order, 'already last');
});

test('each piece remembers when it was last read', () => {
  const first = applyCapture({}, [], record({
    capturedAt: '2026-09-01T12:00:00.000Z', sourcePage: 'awards', points: { balance: 500 },
    tierProgress: { nights: 3, year: 2026 },
  }));
  const r1 = first.records['hyatt:789A'];
  assert.equal(r1.pointsCapturedAt, '2026-09-01T12:00:00.000Z');
  assert.equal(r1.tierProgress.capturedAt, '2026-09-01T12:00:00.000Z');
  assert.equal(r1.awardsCapturedAt, '2026-09-01T12:00:00.000Z');

  // A later page that only had the balance: the awards and tier progress keep their older dates.
  const second = applyCapture(first.records, first.history, record({ capturedAt: '2026-11-20T12:00:00.000Z', sourcePage: 'other', points: { balance: 600 } }));
  const r2 = second.records['hyatt:789A'];
  assert.equal(r2.pointsCapturedAt, '2026-11-20T12:00:00.000Z');
  assert.equal(r2.tierProgress.capturedAt, '2026-09-01T12:00:00.000Z');
  assert.equal(r2.awardsCapturedAt, '2026-09-01T12:00:00.000Z');

  assert.equal(staleAge(r2.pointsCapturedAt, '2026-11-21', 30), null, 'fresh');
  assert.equal(staleAge(r2.awardsCapturedAt, '2026-11-21', 30), 81);
  assert.equal(staleAge(null, '2026-11-21', 30), null, 'never read is not "stale"');
});

test("a URL under a program's host permission, any page of the site", async () => {
  const { matchesOrigins, programForOrigin } = await import('../src/lib/programs.js');
  assert.equal(programForOrigin('https://ultimaterewardspoints.chase.com/travel')?.id, 'chase');
  assert.equal(programForOrigin('https://secure01ea.chase.com/web/auth/'), null);
  assert.equal(programForOrigin('https://world.hyatt.com/loyalty/en-US')?.id, 'hyatt');
  assert.equal(programForOrigin('https://hyatt.com/')?.id, 'hyatt');
  assert.equal(programForOrigin('https://evilhyatt.com/'), null);
  assert.equal(programForOrigin('http://www.hyatt.com/'), null);
  assert.equal(programForOrigin('https://bilt.com/'), null, 'Bilt is www.bilt.com only');
  assert.equal(matchesOrigins('not a url', ['https://*.hyatt.com/*']), false);
});

test("an account's tier progress the user turned off stays stored, and is neither reported nor exported", () => {
  const read = (records, nights, at) => applyCapture(records, [], record({ capturedAt: at, sourcePage: 'overview',
    tierProgress: { nights, basePoints: 1000, year: 2026 } }));
  let { records } = read({}, 3, '2026-09-01T12:00:00.000Z');
  records['hyatt:789A'].hidden = ['progress'];
  const next = read(records, 5, '2026-11-20T12:00:00.000Z');
  const after = next.records['hyatt:789A'];
  assert.deepEqual(after.hidden, ['progress'], 'the choice stays with the account');
  assert.equal(after.tierProgress.nights, 5, 'the progress is still kept');
  assert.equal(captureChanges(next.saved, TODAY, SETTINGS).some((line) => /房晚/.test(line)), false);
  assert.doesNotMatch(toCSV(next.records, TODAY), /tier-nights|nights/);
  delete next.records['hyatt:789A'].hidden;
  assert.match(toCSV(next.records, TODAY), /tier-nights,2026 5 nights/);
  const tracked = read(next.records, 7, '2026-11-21T12:00:00.000Z');
  assert.ok(captureChanges(tracked.saved, TODAY, SETTINGS).some((line) => /房晚 5 → 7/.test(line)));
});

test('a part of a card the user turned off leaves the summary, the toolbar count, reminders, the changes and the CSV, and is still kept', () => {
  const award = { id: 'free-night|cat-1-4|2026-12-01|1', type: 'free-night', label: 'Free Night Award Category 1-4', category: 'Category 1-4',
    expiresAt: '2026-12-01', details: [] };
  const base = record({ points: { balance: 381, lastActivity: '2024-12-10', expiresAt: '2026-12-10', expiresInferred: false }, awards: [award] });
  const records = (hidden) => ({ 'hyatt:789A': { ...base, ...(hidden && { hidden }) } });
  const items = (hidden) => buildDashboard(records(hidden), SETTINGS, TODAY);
  const due = (hidden) => dueReminders({ records: records(hidden), settings: SETTINGS, notified: {}, today: TODAY }).notifications.map(({ id }) => id.split('|')[0]);

  assert.equal(items().expiringSoon, 2);
  assert.deepEqual(due(), ['award', 'points']);
  assert.equal(items(['awards']).expiringSoon, 1, 'the award is not counted');
  assert.deepEqual(due(['awards']), ['points'], 'nor reminded');
  assert.deepEqual(due(['points', 'awards']), []);
  assert.equal(items(['points', 'awards']).expiringSoon, 0);
  // The card still has it, to show while its parts are chosen.
  assert.deepEqual(items(['awards']).accounts[0].awards.map(({ section }) => section), ['awards']);
  assert.doesNotMatch(toCSV(records(['awards']), TODAY), /Free Night/);
  assert.match(toCSV(records(), TODAY), /Free Night/);

  // A read: what changed in a part turned off is not news, and the choice stays with the account.
  const saved = { 'hyatt:789A': { ...base, awards: [], hidden: ['awards'] } };
  const read = applyCapture(saved, [], record({ awards: [award] }));
  assert.deepEqual(read.records['hyatt:789A'].hidden, ['awards']);
  assert.equal(read.records['hyatt:789A'].awards.length, 1, 'the award is still kept');
  assert.equal(captureChanges(read.saved, TODAY, SETTINGS).some((line) => /Free Night/.test(line)), false);
});

test("a balance turned off takes its dated entries with it: United's TravelBank", () => {
  const united = { program: 'united', programName: 'United MileagePlus', accountKey: 'united:12345', account: { memberSuffix: '12345' },
    awards: [], capturedAt: '2026-11-20T12:00:00.000Z',
    credits: { travelBank: { balance: { amount: 22.45, currency: 'USD' }, capturedAt: '2026-11-20T12:00:00.000Z',
      entries: [{ id: 'travel-bank|2026-12-05|1', type: 'travel-bank', label: 'TravelBank', amount: 22.45, currency: 'USD', expiresAt: '2026-12-05' }] } } };
  const settings = normalizeSettings({ syncPrograms: ['united'] });
  const dashboard = (hidden) => buildDashboard({ [united.accountKey]: { ...united, ...(hidden && { hidden }) } }, settings, TODAY);
  assert.equal(dashboard().expiringSoon, 1);
  assert.equal(dashboard(['travelBank']).expiringSoon, 0);
  assert.equal(dashboard(['travelBank']).accounts[0].awards[0].section, 'travelBank');
  assert.doesNotMatch(toCSV({ [united.accountKey]: { ...united, hidden: ['travelBank'] } }, TODAY), /TravelBank/);
});

test("credits with no balance of their own go with the card's list: United's travel credits and Club passes", () => {
  const pass = { id: 'club-pass|2026-12-01|1', type: 'club-pass', label: 'United Club 单次通行证', quantity: 1, expiresAt: '2026-12-01' };
  const united = { program: 'united', programName: 'United MileagePlus', accountKey: 'united:12345', account: { memberSuffix: '12345' },
    awards: [], capturedAt: '2026-11-20T12:00:00.000Z', credits: { clubPasses: { entries: [pass], capturedAt: '2026-11-20T12:00:00.000Z' } } };
  const settings = normalizeSettings({ syncPrograms: ['united'] });
  const dashboard = (hidden) => buildDashboard({ [united.accountKey]: { ...united, ...(hidden && { hidden }) } }, settings, TODAY);
  assert.equal(dashboard().accounts[0].awards[0].section, 'awards');
  assert.equal(dashboard().expiringSoon, 1);
  assert.equal(dashboard(['awards']).expiringSoon, 0);
});

test("Chase's hotel credit is a part of its own: turned off, its entry is neither counted nor reminded", () => {
  const entry = { id: 'chase-hotel-credit|2026-12-10|1', type: 'chase-hotel-credit', label: 'Chase Travel 酒店额度', amount: 60, currency: 'USD', expiresAt: '2026-12-10' };
  const csp = { program: 'chase', programName: 'Chase Ultimate Rewards', accountKey: 'chase:2468', account: { memberSuffix: '2468' }, awards: [],
    chaseCardName: 'Sapphire Preferred', capturedAt: '2026-11-20T12:00:00.000Z',
    credits: { chaseHotelCredit: { earned: 40, max: 100, renewsAt: '2026-12-10', entries: [entry], capturedAt: '2026-11-20T12:00:00.000Z' } } };
  const settings = normalizeSettings({ syncPrograms: ['chase'] });
  const records = (hidden) => ({ [csp.accountKey]: { ...csp, ...(hidden && { hidden }) } });
  assert.equal(buildDashboard(records(), settings, TODAY).accounts[0].awards[0].section, 'chaseHotelCredit');
  assert.equal(buildDashboard(records(), settings, TODAY).expiringSoon, 1);
  assert.equal(buildDashboard(records(['chaseHotelCredit']), settings, TODAY).expiringSoon, 0);
  assert.equal(buildDashboard(records(['awards']), settings, TODAY).expiringSoon, 1, 'not with the list any more');
  assert.equal(dueReminders({ records: records(['chaseHotelCredit']), settings, notified: {}, today: TODAY }).notifications.length, 0);
});

test('an award list turned off is not read, so its old date does not make the account look out of date', () => {
  const settings = normalizeSettings({ syncPrograms: ['ihg'] });
  const ihg = { program: 'ihg', programName: 'IHG One Rewards', accountKey: 'ihg:12345', account: { memberSuffix: '12345' },
    points: { balance: 1000 }, awards: [], capturedAt: '2026-11-19T12:00:00.000Z', awardsCapturedAt: '2026-08-01T12:00:00.000Z' };
  const state = (hidden) => ({ [ihg.accountKey]: { ...ihg, ...(hidden && { hidden }) } });
  const stale = (hidden) => dueReminders({ records: state(hidden), settings, notified: {}, today: TODAY }).notifications.filter(({ id }) => id.startsWith('stale|'));
  assert.equal(buildDashboard(state(), settings, TODAY).accounts[0].stale, true, 'the award list is months old');
  assert.equal(stale().length, 1);
  assert.equal(buildDashboard(state(['awards']), settings, TODAY).accounts[0].stale, false, 'turned off: the account read yesterday is what counts');
  assert.equal(stale(['awards']).length, 0);
});

test('follow-up pages are kept only for parts a card still shows', () => {
  const chase = PROGRAMS.find((program) => program.id === 'chase');
  const card = (suffix, hidden) => ({ program: 'chase', accountKey: `chase:${suffix}`, account: { memberSuffix: suffix }, ...(hidden && { hidden }) });
  const follow = { pages: [{ url: 'home-0075', card: '0075' }, { url: 'home-6004', card: '6004' },
    { url: 'benefits-2468', card: '2468', page: 'benefits', open: true }], back: 'home-1111' };
  const kept = (saved) => wantedFollow(chase, follow, saved);
  assert.deepEqual(kept([card('0075'), card('6004'), card('2468')]), follow);
  assert.deepEqual(kept([card('0075'), card('6004', ['quarterly']), card('2468', ['chaseHotelCredit'])]),
    { pages: [follow.pages[0]], back: 'home-1111' });
  assert.deepEqual(kept([card('0075', ['quarterly']), card('6004', ['quarterly']), card('2468')]),
    { pages: [follow.pages[2]], back: null }, 'no home opened: nothing to go back from');
  assert.equal(kept([card('0075', ['quarterly']), card('6004', ['quarterly']), card('2468', ['chaseHotelCredit'])]), null);
  assert.deepEqual(kept([]), follow, 'cards not saved yet: every page');
});
