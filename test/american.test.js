import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { AMERICAN, isAmericanOverview, isAmericanTravelCredits, parseAmericanPage } from '../src/lib/american.js';
import { captureChanges } from '../src/lib/capture-changes.js';
import { toCSV, toJSON } from '../src/lib/export.js';
import { maskRecords } from '../src/lib/mask.js';
import { pointsExpiryExempt, programFor } from '../src/lib/programs.js';
import { dueReminders } from '../src/lib/reminders.js';
import { applyCapture, normalizeSettings } from '../src/lib/store.js';
import { tierDeadline, tierGapText, tierTicks } from '../src/lib/tiers.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/american-${name}.html`, import.meta.url), 'utf8');
const today = '2026-11-21';
const capturedAt = `${today}T20:00:00Z`;
const parse = (html, url = AMERICAN.overviewUrl, context = {}) => parseAmericanPage({ html, url, today, capturedAt, ...context });
const settings = normalizeSettings({ syncPrograms: ['american'] });
const overview = () => parse(fixture('overview')).record;
const wallet = (html = fixture('travel-credits'), context = {}) => parse(html, AMERICAN.travelCreditsUrl, context);

test('American Airlines uses only the allowed HTTPS host and exact account pages', () => {
  const program = programFor(AMERICAN.overviewUrl);
  assert.equal(program.id, AMERICAN.id);
  assert.deepEqual(settings.syncPrograms, ['american']);
  assert.equal(isAmericanOverview(AMERICAN.overviewUrl + '/?locale=en_US'), true);
  assert.equal(isAmericanTravelCredits(AMERICAN.travelCreditsUrl), true);
  assert.equal(programFor('http://www.aa.com/'), null);
  assert.equal(programFor('https://www.aa.com.example/'), null);
  assert.equal(program.isAccountPage('https://www.aa.com/aadvantage-program/profile/wallet'), false);
  assert.equal(parse('<form><input type="password"></form>').reason, 'login-needed');
});

test('the overview keeps award miles, posted Loyalty Points and expiry distinct', () => {
  const { record } = parse(fixture('overview'), `${AMERICAN.overviewUrl}?session=private`);
  assert.deepEqual(record.account, { memberSuffix: '2T5QP', memberNumber: 'J92T5QP', tier: 'AAdvantage Member', status: null });
  assert.equal(record.url, AMERICAN.overviewUrl);
  assert.equal(record.points.balance, 18740);
  assert.equal(record.points.expiresAt, '2026-12-08');
  assert.equal(record.points.expiresInferred, false);
  assert.deepEqual(record.tierProgress, { year: 2026, loyaltyPoints: 34280, deadline: '2027-02-28' });
  assert.match(tierGapText('american', record.tierProgress, record.account.tier), /Gold.*5,720 Loyalty Points/);
  assert.deepEqual(tierTicks('american', 'loyaltyPoints').map(({ at }) => at), [40000, 75000, 125000, 200000]);
  assert.doesNotMatch(JSON.stringify({ ...record, account: { ...record.account, memberNumber: null } }), /J92T5QP|Sample Member|session=/, 'the whole number only for copying');
  const zero = parse(fixture('overview').replace('18,740', '0').replace('34,280', '0')).record;
  assert.equal(zero.points.balance, 0);
  assert.equal(zero.tierProgress.loyaltyPoints, 0);
});

test('the AAdvantage qualifying year rolls over in March, including leap years', () => {
  const html = fixture('overview').replace('AAdvantage&reg; member</div>', 'AAdvantage Platinum Pro&reg;</div>');
  const before = parse(html, AMERICAN.overviewUrl, { today: '2028-02-29' }).record;
  const after = parse(html, AMERICAN.overviewUrl, { today: '2028-03-01' }).record;
  const shownYear = parse(html.replace('zero March 1', 'zero March 1, 2028'), AMERICAN.overviewUrl, { today: '2028-03-01' }).record;
  assert.equal(before.account.tier, 'Platinum Pro');
  assert.equal(before.tierProgress.year, 2027);
  assert.equal(tierDeadline(before.tierProgress), '2028-02-29');
  assert.equal(after.tierProgress.year, 2028);
  assert.equal(tierDeadline(after.tierProgress), '2029-02-28');
  assert.equal(tierDeadline(shownYear.tierProgress), '2028-02-29');
});

test('only a displayed mileage expiry or exemption changes the previous expiry', () => {
  const html = fixture('overview');
  const first = applyCapture({}, [], overview());
  const noDate = parse(html.replace('Miles expire on Dec 8, 2026', '')).record;
  assert.equal(applyCapture(first.records, first.history, noDate).saved.after.points.expiresAt, '2026-12-08');
  const exempt = parse(html.replace('Miles expire on Dec 8, 2026', 'Your miles don’t expire')).record;
  const updated = applyCapture(first.records, first.history, exempt);
  assert.equal(updated.saved.after.points.expiresAt, null);
  assert.equal(pointsExpiryExempt(programFor(AMERICAN.overviewUrl), updated.saved.after.account.tier, updated.saved.after.points), true);
  assert.equal(applyCapture(updated.records, updated.history, noDate).saved.after.points.expiryExempt, true);
  const reenabled = applyCapture(updated.records, updated.history, overview()).saved.after.points;
  assert.equal(reenabled.expiryExempt, undefined);
  assert.equal(reenabled.expiresAt, '2026-12-08');
});

test('account-linked Trip and Flight Credits keep their dates and amounts without ticket numbers', () => {
  const { record } = wallet(undefined, { overviewMember: '2T5QP' });
  assert.equal(record.sourcePage, 'awards');
  assert.deepEqual(record.awards.map(({ type, amount, currency, expiresAt, deadlineLabel }) => [type, amount, currency, expiresAt, deadlineLabel]), [
    ['aa-trip-credit', 145.25, 'USD', '2026-12-14', '使用截止'],
    ['aa-flight-credit', 220.5, 'CAD', '2027-01-20', '开始旅行截止'],
  ]);
  assert.doesNotMatch(JSON.stringify(record), /001042157891[234]/);
  assert.equal(wallet(undefined, { overviewMember: 'WRNG' }).reason, 'member-mismatch');
});

test('an explicit empty wallet clears old credits while incomplete cards keep them', () => {
  const before = applyCapture({}, [], wallet().record);
  const empty = `<main><div class="_aadvantage-number_x_1"># J92T5QP</div>
    <h2 class="_travel-credit-header_x_1">Travel credit</h2>
    <h3 class="_no-travel-credits-title_x_13">No travel credit</h3></main>`;
  const confirmed = wallet(empty).record;
  assert.equal(confirmed.noAwards, true);
  assert.deepEqual(applyCapture(before.records, before.history, confirmed).saved.after.awards, []);
  for (const incomplete of [
    fixture('travel-credits').replace('Travel by Jan 20, 2027', 'Loading…'),
    fixture('travel-credits').replace('_flight-credit-number_sample_219', '_credit-number_sample_219'),
  ]) {
    const partial = wallet(incomplete).record;
    assert.equal(partial.sourcePage, 'overview');
    assert.deepEqual(applyCapture(before.records, before.history, partial).saved.after.awards, before.saved.after.awards);
  }
});

test('AAdvantage miles and credits feed reminders, progress reporting and masked export', () => {
  const initial = applyCapture({}, [], overview());
  const { records } = applyCapture(initial.records, initial.history, wallet().record);
  const { notifications } = dueReminders({ records, settings, today });
  assert.ok(notifications.some(({ message }) => /里程在 2026-12-08 过期/.test(message)));
  assert.ok(notifications.some(({ message }) => /Trip Credit \$145\.25.*2026-12-14/.test(message)));
  assert.ok(notifications.some(({ message }) => /Flight Credit CA\$220\.50.*2027-01-20/.test(message)));
  assert.ok(captureChanges(initial.saved, today, settings).some((message) => /2027-02-28 截止/.test(message)));
  assert.match(toCSV(records, today), /American Airlines,尾号 2T5QP,AAdvantage Member,18740/);
  assert.match(toCSV(records, today), /34280 Loyalty Points/);
  assert.doesNotMatch(toJSON(maskRecords(records), capturedAt), /2T5QP|18740|145\.25|220\.5|00104215789/);
});
