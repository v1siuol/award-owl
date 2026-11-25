import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { toCSV } from '../src/lib/export.js';
import { IHG, isIhgActivityPage, isIhgAwardsPage, isIhgUrl, parseIhgPage } from '../src/lib/ihg.js';
import { pointsExpiryExempt, programById, programFor } from '../src/lib/programs.js';
import { dueReminders } from '../src/lib/reminders.js';
import { applyCapture, normalizeSettings } from '../src/lib/store.js';

const read = (name) => readFileSync(new URL(`./fixtures/ihg-${name}.html`, import.meta.url), 'utf8');
const today = '2026-11-21';
const capturedAt = `${today}T20:00:00Z`;
const parse = (html, url = IHG.overviewUrl, context = {}) => parseIhgPage({ html, url, today, capturedAt, ...context });
const member = { overviewMember: '93456', overviewTier: 'Silver Elite' };

test('IHG matches only HTTPS IHG account routes and registers optional sync', () => {
  const program = programById('ihg');
  assert.equal(programFor(IHG.overviewUrl), program);
  assert.equal(isIhgUrl('https://ihg.com.example/'), false);
  assert.equal(isIhgUrl('http://www.ihg.com/'), false);
  assert.equal(isIhgAwardsPage(IHG.walletUrl), true);
  assert.equal(isIhgAwardsPage(IHG.freeNightsUrl), true);
  assert.equal(isIhgActivityPage(IHG.activityUrl), true);
  assert.deepEqual(normalizeSettings({ syncPrograms: ['ihg'] }).syncPrograms, ['ihg']);
  const activity = program.pages.find(({ page }) => page === 'activity');
  assert.equal(activity.shouldVisit({ account: { tier: 'Silver Elite' } }), false);
  assert.equal(activity.shouldVisit({ account: { tier: 'Club Member' } }), true);
});

test('the overview reads the actual member, tier and points, including zero', () => {
  const r = parse(read('overview'), `${IHG.overviewUrl}?session=private`).record;
  assert.deepEqual(r.account, { memberSuffix: '93456', memberNumber: '718293456', tier: 'Silver Elite', status: null });
  assert.equal(r.points.balance, 24760);
  assert.equal(r.points.expiresAt, null);
  assert.equal(r.url, IHG.overviewUrl);
  assert.doesNotMatch(JSON.stringify({ ...r, account: { ...r.account, memberNumber: null } }), /718293456|session=|Hello/, 'the whole number only for copying');
  assert.equal(parse(read('overview').replace('24,760', '0')).record.points.balance, 0);
});

test('legacy Free Nights keeps booking and stay deadlines scoped to the same certificate', () => {
  const r = parse(read('free-nights'), IHG.freeNightsUrl, member).record;
  assert.equal(r.sourcePage, 'awards');
  assert.equal(r.points.balance, 18232);
  assert.deepEqual(r.awards.map((a) => [a.type, a.expiresAt, a.deadlineLabel]), [
    ['free-night', '2026-12-02', '预订截止'], ['free-night', '2027-07-06', '住宿截止'],
  ]);
  assert.match(r.awards[0].details.join(' '), /2027-02-02/);
  assert.doesNotMatch(r.awards[1].details.join(' '), /2026-12-02/);
});

test('the wallet confirms the real empty state and keeps awards when only a shell has rendered', () => {
  const before = applyCapture({}, [], parse(read('free-nights'), IHG.freeNightsUrl, member).record);
  const empty = parse(read('wallet-empty'), IHG.walletUrl, member).record;
  assert.equal(empty.accountKey, 'ihg:93456');
  assert.equal(empty.noAwards, true);
  assert.deepEqual(applyCapture(before.records, before.history, empty).saved.after.awards, []);
  const partial = read('wallet-empty').replace("If you earn Free Nights, you'll find them here.", 'Loading…');
  const result = parse(partial, IHG.walletUrl, member).record;
  assert.equal(result.sourcePage, 'overview');
  assert.deepEqual(applyCapture(before.records, before.history, result).saved.after.awards, before.saved.after.awards);
  assert.equal(parse(read('wallet-empty'), IHG.walletUrl).ok, false, 'an account number is required from the wallet or the verified overview');
  const different = read('free-nights').replace('718293456', '718293458');
  assert.equal(parse(different, IHG.freeNightsUrl, member).reason, 'member-mismatch');
});

test('earning summary uses status qualifying totals and keeps the saved balance and awards', () => {
  const initial = applyCapture({}, [], parse(read('free-nights'), IHG.freeNightsUrl).record);
  const parsed = parse(read('earnings-summary'), IHG.progressUrl, { ...member, overviewTier: 'Platinum Elite' });
  assert.deepEqual(parsed.record.tierProgress, { year: 2026, nights: 14, qualifyingPoints: 16330 });
  const { saved } = applyCapture(initial.records, initial.history, parsed.record);
  assert.deepEqual(saved.after.tierProgress, { ...parsed.record.tierProgress, capturedAt });
  assert.equal(saved.after.points.balance, 18232);
  assert.equal(saved.after.awards.length, 2);
  assert.equal(parse(read('earnings-summary'), IHG.progressUrl).ok, false);
});

test('Club expiry uses posted earn or redeem dates and upgrading drops existing expiry reminders', () => {
  const row = (date, detail, points) => `<tr data-testid="activityComponentSID{{i}}"><td data-testid="dateActivitySID{{i}}">${date}</td>
    <td>${detail}</td><td data-testid="amountActivitySID{{activityItem.activityDetails.activityId}}">${points}</td></tr>`;
  const html = `<a>Sign out</a><table>${[
    row('11/19/2026', 'Free Night Certificate', '0 points'),
    row('10/31/2026', 'Points expired', '-999 points'),
    row('10/22/2026', 'Reward night, stay Nov 5, 2026', '-12,000 points'),
    row('10/6/2026', 'Partner', '500 points'),
  ].join('')}</table>`;
  const activity = parse(html, IHG.activityUrl, { ...member, overviewTier: 'Club Member' }).record;
  assert.equal(activity.points.lastActivity, '2026-10-22');
  assert.equal(activity.points.expiresAt, '2027-10-22');
  assert.equal(activity.points.expiresInferred, true);
  const first = applyCapture({}, [], activity);
  const elite = applyCapture(first.records, first.history, parse(read('overview')).record);
  assert.equal(elite.saved.after.points.expiresAt, null);
  assert.equal(elite.saved.after.points.expiresInferred, false);
  assert.equal(pointsExpiryExempt(programById('ihg'), elite.saved.after.account.tier), true);
  assert.equal(pointsExpiryExempt(programById('ihg'), 'Club Member'), false);
});

test('IHG certificates participate in reminders and exports', () => {
  const { records } = applyCapture({}, [], parse(read('free-nights'), IHG.freeNightsUrl).record);
  const settings = normalizeSettings({ syncPrograms: ['ihg'] });
  const { notifications } = dueReminders({ records, settings, today });
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /2026-12-02/);
  assert.match(toCSV(records, today), /IHG One Rewards,尾号 93456,Platinum Elite,18232/);
});
