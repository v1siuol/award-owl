import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { captureChanges } from '../src/lib/capture-changes.js';
import { DISCOVER, discoverQuarterlyReads, discoverToActivate, discoverRewardsUrl, isDiscoverOverview, isDiscoverQuarterly, parseDiscoverPage } from '../src/lib/discover.js';
import { maskRecords } from '../src/lib/mask.js';
import { dueReminders } from '../src/lib/reminders.js';
import { normalizeSettings } from '../src/lib/store.js';

const summary = readFileSync(new URL('./fixtures/discover-overview.html', import.meta.url), 'utf8');
const rewards = readFileSync(new URL('./fixtures/discover-quarterly.html', import.meta.url), 'utf8');
const capturedAt = '2026-11-23T19:00:00.000Z';
const today = '2026-11-23';
const rewardsUrl = discoverRewardsUrl('AbC+dEf/123=');
const listed = (html = summary, extra = {}) => parseDiscoverPage({ url: DISCOVER.overviewUrl, html, capturedAt, today, ...extra });
const read = (html = rewards, extra = {}) => parseDiscoverPage({ url: rewardsUrl, html, capturedAt, today, followCard: '4321', ...extra });

test('Discover lists the Discover cards of the Capital One summary and reads each one\'s rewards page next', () => {
  const page = listed();
  assert.deepEqual(page.records.map((record) => record.accountKey), ['discover:4321'], 'the Venture card is not a Discover card');
  assert.deepEqual(discoverQuarterlyReads({ parsed: page }), { pages: [{ url: rewardsUrl, card: '4321' }], back: null });
  assert.equal(rewardsUrl, 'https://myaccounts.capitalone.com/Card/AbC%2BdEf%2F123%3D/rewards');
  assert.equal(discoverQuarterlyReads({ parsed: read() }), null, 'a rewards page leads nowhere');

  assert.deepEqual(page.records[0].credits.discoverRewards.balance, { amount: 85.43, currency: 'USD' });
  assert.equal(listed(summary.replace('rewards cash', 'current balance')).records[0].credits, undefined);
  assert.equal(page.records[0].discoverQuarterlyCard, undefined);
  assert.equal(listed(summary.replace('alt="Discover it"', 'alt="Discover it Cash Back"')).records[0].discoverQuarterlyCard, true);
  assert.equal(read().record.discoverQuarterlyCard, true);
  const chrome = listed(summary.replace('alt="Venture"', 'alt="Discover it Chrome"'));
  assert.deepEqual(chrome.records.map((record) => [record.accountKey, record.discoverQuarterly?.status]),
    [['discover:4321', undefined], ['discover:8765', 'ineligible']]);
  assert.equal(discoverQuarterlyReads({ parsed: chrome }).pages.length, 1, 'a card without a calendar is not opened');

  assert.equal(listed(summary.replaceAll('alt="Discover it"', 'alt="Quicksilver"'), { anchors: { account: 2 } }).reason, 'no-card');
  assert.equal(listed('<main></main>', { anchors: { account: 0 } }).reason, 'no-data');
  assert.equal(listed(summary.replace('alt="Venture"', 'alt="Discover it Miles"').replaceAll('8765', '4321')).reason, 'ambiguous-card');
  assert.equal(parseDiscoverPage({ url: DISCOVER.overviewUrl, checks: { signedOut: true } }).reason, 'login-needed');
});

test('Discover takes only Capital One\'s summary and card rewards pages as its own', () => {
  assert.equal(isDiscoverOverview('https://myaccounts.capitalone.com/accountSummary'), true);
  assert.equal(isDiscoverQuarterly(rewardsUrl), true);
  assert.equal(isDiscoverQuarterly('https://myaccounts.capitalone.com/Card/AbC%2BdEf%2F123%3D/rewards/travel'), false);
  assert.equal(isDiscoverQuarterly('https://card.discover.com/web/rewards/5percent/'), false);
  assert.equal(parseDiscoverPage({ url: 'https://card.discover.com/web/achome/homepage', html: summary }).reason, 'not-account-page');
});

test('Discover reads exact cashback from the current quarter, leaving out other quarters and ordinary cashback', () => {
  const { record } = read();
  assert.equal(record.accountKey, 'discover:4321');
  assert.deepEqual(record.discoverQuarterly, { quarter: '2026 Q4', categories: 'Restaurants, entertainment and utilities', status: 'active', earned: 18.42, cap: 75, capturedAt });
  const identical = read(rewards, { capturedAt: '2026-11-24T19:00:00.000Z' }).record;
  const updated = read(rewards.replace('$18.42', '$19.25')).record;
  assert.deepEqual(captureChanges({ before: record, after: identical }), []);
  assert.deepEqual(captureChanges({ before: record, after: updated }), ['2026 Q4 季度 5% 返现 $18.42 → $19.25']);
  const masked = Object.values(maskRecords({ [record.accountKey]: record }))[0];
  assert.equal(masked.discoverQuarterly.earned, null);
  assert.equal(masked.account.memberSuffix, '*****');
});

test('Discover separates zero earned, waiting for activation, and a calendar not shown', () => {
  assert.equal(read(rewards.replace('$18.42', '$0.00')).record.discoverQuarterly.earned, 0);
  const inactive = rewards.replace('cashback-calendar-tile__current-activated', 'cashback-calendar-tile__current');
  assert.deepEqual(read(inactive).record.discoverQuarterly, { quarter: '2026 Q4', categories: 'Restaurants, entertainment and utilities', status: 'inactive', capturedAt });
  // On New Year's Day the calendar can still show October-December as the current quarter.
  assert.equal(read(rewards, { today: '2027-01-01' }).record.discoverQuarterly.quarter, '2026 Q4');
  assert.equal(read(rewards.replace('$18.42', '-$18.42')).reason, 'progress-unavailable');
  assert.equal(read(rewards.replace('$18.42', '$80.00')).reason, 'progress-unavailable');
  assert.equal(read(rewards.replace('cashback-calendar-tile__current-activated', 'cashback-calendar-tile__past-activated')).reason, 'progress-unavailable');
  assert.equal(read(rewards.replace('October-December', 'Autumn')).reason, 'progress-unavailable');
});

test('Discover saves a rewards page only for the Discover card it shows', () => {
  assert.equal(read(rewards, { followCard: null }).record.accountKey, 'discover:4321', 'a visit: the header names the card');
  assert.equal(read(rewards, { followCard: '5678' }).reason, 'card-mismatch');
  assert.equal(read(rewards.replace('…4321', '…')).reason, 'missing-member');
  assert.equal(read(rewards.replace('alt="Discover it"', 'alt="Venture"')).reason, 'not-discover');
});

test('a Discover card read as not activated this quarter gets one reminder that quarter', () => {
  const inactive = read(rewards.replace('cashback-calendar-tile__current-activated', 'cashback-calendar-tile__current')).record;
  const settings = normalizeSettings({ syncPrograms: ['discover'] });
  const remind = (record, day = today, notified) => dueReminders({ records: { [record.accountKey]: record }, settings, notified, today: day });
  const first = remind(inactive);
  assert.deepEqual(first.notifications, [{
    id: 'discover-activate|discover:4321|2026 Q4', title: 'Discover 尾号 4321：本季 5% 还没激活',
    message: 'Q4 5% 返现（Restaurants, entertainment and utilities）还没激活，不激活只有基础返现。点这里打开 Capital One 激活。',
  }]);
  assert.equal(remind(inactive, '2026-12-01', first.notified).notifications.length, 0, 'once a quarter');
  // Activated, or a reading from an earlier quarter: nothing to say.
  assert.equal(discoverToActivate(read().record, today), null);
  assert.equal(discoverToActivate(inactive, '2027-01-05'), null);
  assert.equal(remind(inactive, '2027-01-05').notifications.filter(({ id }) => id.startsWith('discover-activate|')).length, 0);
});
