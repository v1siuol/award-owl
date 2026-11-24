import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { amex, amexShortName } from '../src/lib/amex.js';
import { maskRecords } from '../src/lib/mask.js';
import { readOptionsProblems } from '../src/lib/read-options.js';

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

test('Amex pages: only the Benefits page is read, in place on a visit; masking blanks the amounts', () => {
  assert.equal(amex.isAccountPage('https://global.americanexpress.com/card-benefits/view-all/'), true);
  assert.equal(amex.isAccountPage('https://global.americanexpress.com/dashboard'), false);
  assert.deepEqual(amex.visitInPlace(amex.openUrl), {});
  assert.equal(amex.visitInPlace('https://global.americanexpress.com/dashboard'), null);
  assert.deepEqual(readOptionsProblems(amex.readOptions(amex.openUrl)), []);
  assert.equal(amexShortName('The Platinum Card® from American Express'), 'Platinum');
  assert.equal(amexShortName('American Express® Gold Card'), 'Gold');
  assert.equal(amexShortName('Hilton Honors American Express Aspire Card'), 'Hilton Honors Aspire');
  const [masked] = Object.values(maskRecords({ 'amex:12345': read().record }));
  assert.deepEqual(masked.amexCredits.map(({ value, max }) => [value, max]), [[null, 25]]);
});
