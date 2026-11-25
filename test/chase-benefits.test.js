import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { chaseBenefitsReadOptions, chaseBenefitsUrl, hotelCreditDue, isChaseBenefitsPage, parseHotelCredit } from '../src/lib/chase-benefits.js';
import { CHASE, chaseQuarterlyReads, isChaseAccountPage, parseChasePage } from '../src/lib/chase.js';
import { readOptionsProblems } from '../src/lib/read-options.js';

const detail = readFileSync(new URL('./fixtures/chase-benefits.html', import.meta.url), 'utf8');
const capturedAt = '2026-11-22T12:00:00.000Z';
// As the live page showed it for a credit all used (November 2026).
const redeemed = detail.replace('$40 of $100', '$100 of $100').replace('$40/$100', '$100/$100').replace('In progress', 'Redeemed')
  .replace('Your current year ends after your statement closing date on 7/28/2027.',
    'Start earning toward your next statement credit after your statement closing date on 7/28/2027.');

test('a hotel credit detail: what is earned of the year\'s, when the year ends, and what is left to use by then', () => {
  assert.deepEqual(parseHotelCredit(detail, capturedAt), {
    earned: 40, max: 100, renewsAt: '2027-07-28', capturedAt,
    entries: [{ id: 'chase-hotel-credit|chase-travel|2027-07-28|1', type: 'chase-hotel-credit',
      label: 'Chase Travel 酒店额度', category: null, expiresAt: '2027-07-28', expiresText: undefined, deadlineLabel: '重置',
      amount: 60, currency: 'USD', details: [] }],
  });
  const used = parseHotelCredit(redeemed, capturedAt);
  assert.deepEqual([used.earned, used.renewsAt, used.entries], [100, '2027-07-28', []], 'all used: nothing left to remind of');
  const monthOnly = parseHotelCredit(detail.replace(/Your current year ends[^<]*/, ''), capturedAt);
  assert.deepEqual([monthOnly.renewsAt, monthOnly.renewsApprox], ['2027-07-31', true], 'only "Renews 7/2027": the end of that month');
  assert.equal(parseHotelCredit(detail.replace('Chase Travel hotel credit', 'DoorDash promo'), capturedAt), null, 'another benefit');
  assert.equal(parseHotelCredit(detail.replace('$40 of $100', 'pending'), capturedAt), null);
});

test('Chase benefits pages: by the card\'s account index, read as a follow-up only, the credit tile clicked open', () => {
  const hub = chaseBenefitsUrl('100000002');
  assert.equal(hub, 'https://secure.chase.com/web/auth/dashboard#/dashboard/benefits/hub?account=100000002');
  assert.equal(isChaseBenefitsPage(hub), true);
  assert.equal(isChaseBenefitsPage('https://secure.chase.com/web/auth/dashboard#/dashboard/benefits/detail?benefitId=x&account=1'), true);
  assert.equal(isChaseBenefitsPage('https://secure.chase.com/web/auth/dashboard#/dashboard/overview'), false);
  assert.equal(isChaseAccountPage(hub), false, 'Chase\'s sign-in wait still watches Ultimate Rewards only');
  assert.deepEqual(readOptionsProblems(chaseBenefitsReadOptions()), []);
  const parsed = parseChasePage({ url: hub, html: detail, capturedAt, followCard: '2468' });
  assert.equal(parsed.cardOnly, true);
  assert.deepEqual(parsed.records.map((r) => [r.accountKey, r.sourcePage, r.credits.chaseHotelCredit.earned, r.points]),
    [['chase:2468', 'benefits', 40, undefined]], 'the card\'s balance stays as the list read it');
  assert.equal(parseChasePage({ url: hub, html: detail, capturedAt }).reason, 'not-account-page');
  assert.equal(parseChasePage({ url: hub, html: '', capturedAt, followCard: '2468' }).reason, 'no-data');
  assert.equal(parseChasePage({ url: hub, html: '', capturedAt, followCard: '2468', checks: { signedOut: true } }).reason, 'login-needed');
});

test('a hotel credit is read again once a week while some is left, and not until the next year once all is used', () => {
  const credit = (earned, read = capturedAt) => ({ earned, max: 100, renewsAt: '2027-07-28', capturedAt: read });
  assert.equal(hotelCreditDue(undefined, '2026-11-22'), true, 'never read');
  assert.equal(hotelCreditDue(credit(40), '2026-11-28'), false);
  assert.equal(hotelCreditDue(credit(40), '2026-11-29'), true, 'a week later');
  assert.equal(hotelCreditDue(credit(100), '2027-07-28'), false, 'all used: through the last day of the year');
  assert.equal(hotelCreditDue(credit(100), '2027-07-29'), true, 'a new year');
});

test('a list read picks each Sapphire Preferred\'s benefits when its credit is due, after the quarterly homes', () => {
  const links = [{ label: 'Choose Sapphire Preferred (...2468)', href: `${CHASE.overviewUrl}?AI=100000002` },
    { label: 'Choose Freedom Unlimited (...6004)', href: `${CHASE.overviewUrl}?AI=100000003` }];
  const card = (suffix, name, extra = {}) => ({ program: 'chase', account: { memberSuffix: suffix }, chaseCardName: name, ...extra });
  const pick = (saved, parsed = { records: [] }) => chaseQuarterlyReads({ read: { links }, parsed, saved, today: '2026-11-22' });
  const benefits = { url: chaseBenefitsUrl('100000002'), card: '2468', page: 'benefits', open: true };
  assert.deepEqual(pick([card('2468', 'Sapphire Preferred'), card('6004', 'Freedom Unlimited')]), { pages: [benefits], back: null });
  const used = { credits: { chaseHotelCredit: { earned: 100, max: 100, renewsAt: '2027-07-28', capturedAt } } };
  assert.equal(pick([card('2468', 'Sapphire Preferred', used)]), null, 'all used this year: nothing to read');
  assert.equal(pick([card('2468', 'Sapphire Preferred', { chaseMissingSince: capturedAt })]), null, 'a card gone from the list');
  assert.equal(chaseQuarterlyReads({ read: { links: [] }, parsed: { records: [] }, saved: [card('2468', 'Sapphire Preferred')] }), null,
    'no link, no account index');
});

// Chase sends the card list to a card's home once a card is chosen; its chooser has radio buttons,
// not links. The other cards' indexes come from Chase's own list of them, and the card home shows
// from its own links (checked live, November 2026).
test('on a card home, the account indexes come from Chase\'s list of the other cards and the card\'s own links', () => {
  const card = (suffix, name) => ({ program: 'chase', account: { memberSuffix: suffix }, chaseCardName: name });
  const otherAccounts = [{ accountIndex: '100000002', shortAccountNumber: '2468' }, { accountIndex: '100000003', shortAccountNumber: '6004' }];
  const redeem = { label: 'Redeem now', href: `${CHASE.overviewUrl.replace('/home', '')}/redeem?AI=100000001` };
  const pick = (read, activeCard, saved) => chaseQuarterlyReads({ read, parsed: { records: [], activeCard }, saved, today: '2026-11-22' });
  assert.deepEqual(pick({ links: [redeem], json: { otherAccounts } }, '0075', [card('2468', 'Sapphire Preferred')]).pages,
    [{ url: chaseBenefitsUrl('100000002'), card: '2468', page: 'benefits', open: true }], 'another card: from the list');
  const shown = [{ accountIndex: '100000001', shortAccountNumber: '0075' }, { accountIndex: '100000003', shortAccountNumber: '6004' }];
  const own = { ...redeem, href: redeem.href.replace('100000001', '100000002') };
  assert.deepEqual(pick({ links: [own], json: { otherAccounts: shown } }, '2468', [card('2468', 'Sapphire Preferred')]).pages,
    [{ url: chaseBenefitsUrl('100000002'), card: '2468', page: 'benefits', open: true }], 'the card home shows: from its own links');
  assert.equal(pick({ links: [own, redeem], json: { otherAccounts: [] } }, '2468', [card('2468', 'Sapphire Preferred')]), null,
    'two indexes on the page and none named: neither is taken');
  assert.equal(pick({ links: [], json: { otherAccounts: null } }, '0075', [card('2468', 'Sapphire Preferred')]), null, 'the list did not answer');
});

test('the change lines say a hotel credit read used up, which leaves no entry, and when it is used up later', async () => {
  const { captureChangeDetails } = await import('../src/lib/capture-changes.js');
  const card = (credit) => ({ program: 'chase', accountKey: 'chase:2468', account: { memberSuffix: '2468' }, awards: [],
    ...(credit && { credits: { chaseHotelCredit: { max: 100, renewsAt: '2027-07-28', capturedAt, ...credit } } }) });
  const lines = (before, after) => captureChangeDetails({ before, after }, '2026-11-22', {}).changes;
  assert.deepEqual(lines(card(), card({ earned: 100, entries: [] })), ['Chase Travel 酒店额度已用完（$100.00 / $100.00，2027-07-28 重置）']);
  assert.deepEqual(lines(card({ earned: 100, entries: [] }), card({ earned: 100, entries: [] })), [], 'read again, the same');
  const some = parseHotelCredit(detail, capturedAt);
  assert.deepEqual(lines(card(some), card({ earned: 100, entries: [] })), ['Chase Travel 酒店额度已用完（$100.00 / $100.00，2027-07-28 重置）']);
});
