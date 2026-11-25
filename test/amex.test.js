import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { amex, amexMonthEnd, amexShortName } from '../src/lib/amex.js';
import { maskRecords } from '../src/lib/mask.js';
import { readOptionsProblems } from '../src/lib/read-options.js';
import { dueReminders } from '../src/lib/reminders.js';
import { buildDashboard, normalizeSettings } from '../src/lib/store.js';

const page = readFileSync(new URL('./fixtures/amex-benefits.html', import.meta.url), 'utf8');
const capturedAt = '2026-11-23T19:00:00.000Z';
const read = (html = page, extra = {}) => amex.parse({ url: amex.openUrl, html, capturedAt, today: '2026-11-23', ...extra });

test('Amex reads the selected card\'s monthly credits, not its spending goals', () => {
  const { ok, record } = read();
  assert.equal(ok, true);
  assert.equal(record.accountKey, 'amex:12345', 'the five-digit ending after the mask');
  assert.equal(record.programName, 'Amex Marriott Bonvoy Brilliant');
  assert.deepEqual(record.amexCredits, [
    { name: '$300 Brilliant Dining Credit', value: 10, max: 25, month: '2026-11', capturedAt },
  ], 'the Earned Choice Award is a spending goal, not a credit');
});

test('a December bar read in January is last year\'s; a page without a card or trackers is not saved', () => {
  const december = read(page.replace('earned Nov', 'earned Dec'), { today: '2027-01-02' });
  assert.equal(december.record.amexCredits[0].month, '2026-12');
  assert.equal(read(page.replace('<!-- -->12345', '')).reason, 'missing-member');
  assert.equal(read(page.replaceAll('data-testid="tracker-component"', 'data-testid="other"')).reason, 'no-data');
  assert.equal(read(page, { checks: { signedOut: true } }).reason, 'login-needed');
  assert.equal(amex.parse({ url: 'https://global.americanexpress.com/dashboard', html: page, capturedAt }).reason, 'not-account-page');
});

test('Amex pages: only the Benefits page is read; masking blanks the amounts', () => {
  assert.equal(amex.isAccountPage('https://global.americanexpress.com/card-benefits/view-all/'), true);
  assert.equal(amex.isAccountPage('https://global.americanexpress.com/dashboard'), false);
  // No visitInPlace: a visit to Benefits reads it in place, any other page reads it in a background tab (auto.js).
  assert.equal(amex.visitInPlace, undefined);
  assert.deepEqual(readOptionsProblems(amex.readOptions(amex.openUrl)), []);
  assert.equal(amexShortName('The Platinum Card® from American Express'), 'Platinum');
  assert.equal(amexShortName('American Express® Gold Card'), 'Gold');
  assert.equal(amexShortName('Hilton Honors American Express Aspire Card'), 'Hilton Honors Aspire');
  const [masked] = Object.values(maskRecords({ 'amex:12345': read().record }));
  assert.deepEqual(masked.amexCredits.map(({ value, max }) => [value, max]), [[null, 25]]);
});

// The fixture's card: $10 of $25 used, read in November 2026.
const amexRecords = (credits) => {
  const { record } = read();
  return { [record.accountKey]: { ...record, amexCredits: credits ?? record.amexCredits } };
};
const amexSettings = normalizeSettings({ syncPrograms: ['amex'] });

test('a monthly credit not used up: in the summary and the toolbar count only once 7 days are left in the month', () => {
  const records = amexRecords();
  assert.equal(amexMonthEnd(records['amex:12345'], '2026-11-22'), null, '8 days left');
  assert.deepEqual(amexMonthEnd(records['amex:12345'], '2026-11-23'), {
    month: '2026-11', deadline: '2026-11-30', left: 7, unused: [{ name: 'Brilliant Dining Credit', amount: 15 }], unsynced: [],
  });
  assert.equal(buildDashboard(records, amexSettings, '2026-11-22').expiringSoon, 0);
  const view = buildDashboard(records, amexSettings, '2026-11-23');
  assert.equal(view.expiringSoon, 1);
  assert.deepEqual(view.accounts[0].monthEndCredits.map(({ label, amount, expiresAt, urgency }) => [label, amount, expiresAt, urgency]),
    [['Brilliant Dining Credit', 15, '2026-11-30', 'critical']]);
  const usedUp = amexRecords([{ ...records['amex:12345'].amexCredits[0], value: 25 }]);
  assert.equal(amexMonthEnd(usedUp['amex:12345'], '2026-11-30'), null);
  assert.equal(buildDashboard(usedUp, amexSettings, '2026-11-30').expiringSoon, 0);
});

test('a card\'s monthly credits get one reminder a month once 7 days are left; one not read this month is said to be unknown', () => {
  const records = amexRecords();
  assert.equal(dueReminders({ records, settings: amexSettings, today: '2026-11-22' }).notifications.length, 0);
  const first = dueReminders({ records, settings: amexSettings, today: '2026-11-23' });
  assert.deepEqual(first.notifications, [{
    id: 'amex-credits|amex:12345|2026-11', title: 'Amex Marriott Bonvoy Brilliant 尾号 12345：本月额度快截止',
    message: 'Brilliant Dining Credit 还剩 $15.00。2026-11-30 截止（还剩 7 天）。',
  }]);
  assert.equal(dueReminders({ records, settings: amexSettings, notified: first.notified, today: '2026-11-30' }).notifications.length, 0,
    'once a month');

  // In December, the November reading says nothing about December: it is a reminder to look, not a count.
  const december = dueReminders({ records, settings: amexSettings, notified: first.notified, today: '2026-12-26' });
  // (Its stale-data reminder is due too, and comes as well.)
  assert.deepEqual(december.notifications.filter(({ id }) => id.startsWith('amex-credits|')).map(({ id, message }) => [id, message]), [['amex-credits|amex:12345|2026-12',
    'Brilliant Dining Credit 本月还没同步，不知道用了没有。2026-12-31 截止（还剩 5 天）。点这里打开 Benefits 页看一眼。']]);
  assert.equal(buildDashboard(records, amexSettings, '2026-12-26').expiringSoon, 0);

  // A bar that names no month (a credit that is not monthly) has no month-end: never "not synced".
  const noMonth = amexRecords([{ ...records['amex:12345'].amexCredits[0], month: null }]);
  assert.equal(amexMonthEnd(noMonth['amex:12345'], '2026-12-26'), null);
  assert.equal(dueReminders({ records: noMonth, settings: amexSettings, today: '2026-12-26' }).notifications
    .filter(({ id }) => id.startsWith('amex-credits|')).length, 0);
});

test('the change lines say each Amex credit as read for its month, and how much more was used', async () => {
  const { captureChangeDetails } = await import('../src/lib/capture-changes.js');
  const card = (credits) => ({ program: 'amex', accountKey: 'amex:12345', account: { memberSuffix: '12345' }, awards: [], amexCredits: credits });
  const dining = (value, month = '2026-11') => ({ name: '$300 Brilliant Dining Credit', value, max: 25, month, capturedAt: '2026-11-22T12:00:00.000Z' });
  const lines = (before, after) => captureChangeDetails({ before, after }, '2026-11-22', {}).changes;
  assert.deepEqual(lines(undefined, card([dining(10)])), ['Brilliant Dining Credit $10.00 / $25.00']);
  assert.deepEqual(lines(card([dining(10)]), card([dining(25)])), ['Brilliant Dining Credit $10.00 → $25.00']);
  assert.deepEqual(lines(card([dining(25)]), card([dining(25)])), []);
  assert.deepEqual(lines(card([dining(25, '2026-10')]), card([dining(0)])), ['Brilliant Dining Credit $0.00 / $25.00'], 'a new month starts over');
});
