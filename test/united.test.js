import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { entriesCoverBalance } from '../src/lib/balances.js';
import { captureChanges } from '../src/lib/capture-changes.js';
import { creditAmount } from '../src/lib/awards.js';
import { programById, programFor, selectedPrograms } from '../src/lib/programs.js';
import { dueReminders } from '../src/lib/reminders.js';
import { applyCapture, buildDashboard, normalizeSettings } from '../src/lib/store.js';
import { UNITED, isUnitedAccountPage, isUnitedPlusPointsPage, isUnitedTravelBankPage, needsPlusPointsPage, parseUnitedPage } from '../src/lib/united.js';
import { premierGapText, premierTicks } from '../src/lib/united-benefits.js';

const html = readFileSync(new URL('./fixtures/united-overview.html', import.meta.url), 'utf8');
const signIn = readFileSync(new URL('./fixtures/united-sign-in.html', import.meta.url), 'utf8');
const travelBank = readFileSync(new URL('./fixtures/united-travel-bank.html', import.meta.url), 'utf8');
const benefitHtml = readFileSync(new URL('./fixtures/united-benefits.html', import.meta.url), 'utf8');
const withBenefits = (source = html) => source.replace('</main>', `${benefitHtml}</main>`);
const parse = (source = html) => parseUnitedPage({ html: source, url: UNITED.overviewUrl, capturedAt: '2026-11-20T14:00:00Z' });
const parseBank = (source = travelBank, overviewMember = '23456') =>
  parseUnitedPage({ html: source, url: UNITED.travelBankUrl, capturedAt: '2026-11-20T14:01:00Z', overviewMember });

const walletCards = `
  <article><h4>Future Flight Credit</h4><p>Confirmation number: ABC123</p>
    <p>Original value: $280.00</p><p>Remaining balance: $75.00</p><p>Travel by: December 7, 2026</p></article>
  <article><h4>Travel Certificate</h4><p>Travel Certificate number: 1234567890</p>
    <p>Amount</p><p>125.50 CAD</p><p>Book by</p><p>Jan 5, 2027</p></article>`;
const withWallet = (cards = walletCards) => html.replace('<div>You have no travel credit.</div>', cards);

test('United is opt-in and accepts the official account routes', () => {
  assert.equal(programFor('https://www.united.com/en/us/')?.id, 'united');
  assert.equal(programFor('https://www.united.com.example/en/us/myunited'), null);
  assert.equal(isUnitedAccountPage(UNITED.overviewUrl), true);
  assert.equal(isUnitedAccountPage('https://www.united.com/en-US/us/account/'), true);
  assert.equal(isUnitedAccountPage('https://www.united.com/en/us/'), false);
  assert.equal(isUnitedAccountPage(UNITED.travelBankUrl), false);
  assert.equal(isUnitedTravelBankPage(UNITED.travelBankUrl), true);
  assert.equal(isUnitedPlusPointsPage(UNITED.plusPointsUrl), true);
  assert.equal(programById('united').pages[1].requiresOverviewMember, true);
  assert.deepEqual(selectedPrograms(normalizeSettings()), []);
  assert.deepEqual(selectedPrograms(normalizeSettings({ syncPrograms: ['united'] })), [programById('united')]);
});

test('United captures PlusPoints balances, dated Club passes and the scoped qualification totals', () => {
  const record = parse(withBenefits()).record;
  assert.deepEqual(record.premierProgress, { pqp: 5309, pqf: 8, year: 2026, flightSegments: { completed: 4, required: 4 } });
  assert.equal(record.credits.plusPoints.balance, 80);
  assert.deepEqual(record.credits.plusPoints.entries.map((item) => [item.quantity, item.expiresAt]), [[40, '2027-01-31'], [40, '2028-01-31']]);
  assert.deepEqual(record.credits.clubPasses.entries.map((item) => [item.quantity, item.expiresAt]), [[1, '2026-11-30'], [1, '2027-01-31']]);
  assert.doesNotMatch(JSON.stringify(record), /ABC01234/);
});

test('PlusPoints details link is needed only for an eligible or incomplete overview', () => {
  assert.equal(needsPlusPointsPage(parse().record), false);
  assert.equal(needsPlusPointsPage(parse(html.replace('Premier Gold', 'Premier Platinum')).record), true);
  assert.equal(needsPlusPointsPage(parse(withBenefits()).record), false);
  const details = parseUnitedPage({
    html: '<main><h3>PlusPoints</h3><p>Available for exchange 40</p><p>Available 80</p><p>80 PlusPoints expiring January 31, 2027</p></main>',
    url: UNITED.plusPointsUrl, overviewMember: '23456',
  });
  assert.equal(details.record.credits.plusPoints.balance, 80);
  assert.equal(details.record.credits.plusPoints.entries[0].expiresAt, '2027-01-31');
});

test('the United account parser stores redeemable miles and keys the account by the number\'s ending', () => {
  const result = parse();
  assert.equal(result.ok, true);
  assert.equal(result.record.accountKey, 'united:23456');
  assert.deepEqual(result.record.account, { memberSuffix: '23456', memberNumber: 'AB123456', tier: 'Premier Gold', status: null });
  assert.equal(result.record.points.balance, 42750);
  assert.equal(result.record.points.expiresAt, null);
  assert.equal(parse(html.replace('42,750', '0')).record.points.balance, 0);
  assert.equal(parse('<main><p>MileagePlus Number: AB123456</p><p>Premier Gold</p><p>42,750 miles</p></main>').record.points.balance, 42750);
  const masked = html.replace('AB123456', 'XXXX3456');
  assert.deepEqual(parse(masked).record.account, { memberSuffix: '3456', tier: 'Premier Gold', status: null }, 'a masked number gives no whole one');
  assert.equal(parse(masked.replace('<h3>Cardmember</h3>', '<p>MileagePlus Number: AB123456</p>')).record.account.memberSuffix, '23456');
});

test('the signed-out United form and non-balance mileage totals are ignored', () => {
  const login = parse(signIn);
  assert.equal(login.reason, 'login-needed');
  assert.equal(login.record, undefined);
  assert.equal(parse('<main><h2>Lifetime miles</h2><p>60,000 miles</p></main>').reason, 'missing-balance');
  assert.equal(parse('<main><p>MileagePlus Member</p><h2>Lifetime miles</h2><p>60,000 miles</p></main>').reason, 'missing-balance');
  assert.equal(parse('<main><p>3,000 PQP</p><p>40 PQF</p></main>').reason, 'missing-balance');
});

test('United reminders use the mileage capture date', () => {
  const r = parse().record;
  const { records, saved } = applyCapture({}, {}, r);
  const settings = normalizeSettings({ syncPrograms: ['united'] });
  const today = '2026-11-20';
  assert.equal(buildDashboard(records, settings, today).accounts[0].refreshAge, 0);
  assert.ok(captureChanges(saved, today).includes('读到里程余额 42,750'));
  const { notifications } = dueReminders({ records, settings, today: '2026-12-22' });
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /里程余额已经/);
});

test('TravelBank stores the total and each expiry amount, excluding transaction history', () => {
  const result = parseBank();
  assert.equal(result.ok, true);
  assert.equal(result.record.accountKey, 'united:23456');
  assert.equal(result.record.points.balance, null);
  const { balance, entries } = result.record.credits.travelBank;
  assert.deepEqual(balance, { amount: 1022.45, currency: 'USD' });
  assert.deepEqual(entries.map((item) => [item.expiresAt, item.amount]), [['2026-12-10', 22.45], ['2027-03-11', 1000]]);
  assert.equal(parseBank(travelBank, '').reason, 'missing-member');
  assert.equal(parseBank(signIn).reason, 'login-needed');
  assert.deepEqual(parseBank(travelBank.replace('$1,022.45', '$0.00')).record.credits.travelBank.entries, []);
});

// My United's TravelBank total, in the account summary or on Wallet's card.
const withTravelBank = (amount, cls = 'app-components-MyUnited-AccountSummaryDetails-TravelBank-TravelBankComponent__travelBankPoints--sample') =>
  html.replace('</main>', `<div class="${cls}"><span>${amount}</span></div></main>`);
// The TravelBank page before its balance arrives: $0.00, no expiry rows, the activity still loading.
const loadingBank = travelBank.replace('$1,022.45', '$0.00').replace(/<tbody>[\s\S]*?<\/tbody>/, '<tbody></tbody>');

test('My United gives the TravelBank total; a TravelBank page still showing $0.00 does not replace it', () => {
  const overview = parse(withTravelBank('$1,022.45')).record;
  assert.deepEqual(overview.credits.travelBank, { balance: { amount: 1022.45, currency: 'USD' }, capturedAt: '2026-11-20T14:00:00Z' },
    'a total without rows, so rows read before are kept');
  assert.deepEqual(parse(withTravelBank('$22.45', 'app-components-MyUnited-TravelBank-styles__travelBankBalance--sample')).record.credits.travelBank.balance,
    { amount: 22.45, currency: 'USD' }, "Wallet's TravelBank card when the summary has none");
  assert.deepEqual(parse(withTravelBank('$0.00')).record.credits.travelBank.entries, [], 'spent: no rows left');
  assert.equal(parse().record.credits.travelBank, undefined, 'no TravelBank shown, none kept');

  const loading = parseUnitedPage({ html: loadingBank, url: UNITED.travelBankUrl, capturedAt: '2026-11-20T14:01:00Z', overviewMember: '23456', overviewRecord: overview });
  assert.deepEqual([loading.ok, loading.reason], [false, 'not-loaded']);
  assert.match(loading.error, /还没加载完/);
  const spent = parseUnitedPage({ html: loadingBank, url: UNITED.travelBankUrl, capturedAt: '2026-11-20T14:01:00Z', overviewMember: '23456',
    overviewRecord: parse(withTravelBank('$0.00')).record });
  assert.deepEqual(spent.record.credits.travelBank.balance, { amount: 0, currency: 'USD' }, 'zero on both pages is zero');
  assert.equal(parseBank(loadingBank).ok, true, 'without My United to compare with, the page is taken as it is');

  // A run: the rows from an earlier read stay under the total My United shows.
  const earlier = applyCapture({}, {}, parseBank().record);
  const run = applyCapture(earlier.records, earlier.series, overview);
  assert.equal(run.saved.after.credits.travelBank.entries.length, 2);
  assert.ok(entriesCoverBalance(run.saved.after.credits.travelBank));
});

test('a Wallet snapshot preserves the amount, currency and deadline type with no booking identifiers', () => {
  const result = parse(withWallet());
  const { entries } = result.record.credits.wallet;
  assert.deepEqual(entries.map((item) => [item.type, item.amount, item.currency, item.expiresAt, item.deadlineLabel]), [
    ['flight-credit', 75, 'USD', '2026-12-07', '出发截止'],
    ['travel-certificate', 125.5, 'CAD', '2027-01-05', '预订截止'],
  ]);
  assert.doesNotMatch(JSON.stringify(result), /ABC123|1234567890|280\.00/);
  assert.deepEqual(parse().record.credits.wallet.entries, []);
  const incomplete = parse(withWallet(walletCards.replace('Jan 5, 2027', 'Loading')));
  assert.equal(incomplete.record.credits?.wallet, undefined, 'an incomplete Wallet cannot replace saved credits');
});

test('Wallet and TravelBank refresh independently and share display, export and expiry reminders', () => {
  const wallet = applyCapture({}, {}, parse(withWallet()).record);
  const bank = applyCapture(wallet.records, wallet.series, parseBank().record);
  assert.equal(bank.saved.after.points.balance, 42750);
  const settings = normalizeSettings({ syncPrograms: ['united'] });
  const today = '2026-11-20';
  assert.equal(buildDashboard(bank.records, settings, today).accounts[0].awards.length, 4);
  const changes = captureChanges(bank.saved, today);
  assert.ok(!changes.some((line) => line.startsWith('TravelBank 余额')), 'the dated rows already add up to the balance');
  assert.ok(changes.includes('新增 TravelBank $22.45（2026-12-10 到期）'));
  assert.ok(changes.includes('新增 TravelBank $1,000.00（2027-03-11 到期）'));
  assert.match(dueReminders({ records: bank.records, settings, today }).notifications[0].title, /旅行额度快到期/);

  const noExpiryTable = travelBank.replace(/<table class=.*?<\/table>/s, '');
  const balanceOnly = applyCapture(bank.records, bank.series, parseBank(noExpiryTable.replace('$1,022.45', '$1,010.00')).record);
  assert.equal(balanceOnly.saved.after.credits.travelBank.entries.length, 2);
  assert.equal(creditAmount(balanceOnly.saved.after.credits.travelBank.balance), '$1,010.00');
  assert.ok(captureChanges(balanceOnly.saved, today).includes('TravelBank 余额 $1,022.45 → $1,010.00'), 'rows no longer match, so the balance is reported');

  const emptyWallet = applyCapture(balanceOnly.records, balanceOnly.series, parse().record);
  assert.deepEqual(emptyWallet.saved.after.credits.wallet.entries, []);
  assert.equal(emptyWallet.saved.after.credits.travelBank.entries.length, 2);
});

test('a TravelBank 0 where a balance was stored waits for a second read, as points do', () => {
  const at = (minute) => `2026-11-20T14:${String(minute).padStart(2, '0')}:00Z`;
  const bank = (source, minute) => parseUnitedPage({ html: source, url: UNITED.travelBankUrl, capturedAt: at(minute), overviewMember: '23456' }).record;
  const read = (state, source, minute) => applyCapture(state.records, state.series, bank(source, minute));
  const stored = read({ records: {}, series: {} }, travelBank, 1);
  const zero = read(stored, loadingBank, 2);
  const waiting = zero.saved.after.credits.travelBank;
  assert.deepEqual([waiting.balance.amount, waiting.entries.length, waiting.capturedAt, waiting.zeroSeenAt], [1022.45, 2, at(1), at(2)],
    'the stored credit stays, rows and read time too');
  assert.deepEqual(captureChanges(zero.saved, '2026-11-20'), ['读到 TravelBank 余额 为 0，和上次不同：下次再读到 0 才更新']);
  const spans = (state) => state.series['united:23456']['credit:travelBank'];
  assert.deepEqual(spans(zero).map(({ v }) => v), [1022.45], 'the history has no 0 yet');

  const confirmed = read(zero, loadingBank, 3);
  assert.deepEqual([confirmed.saved.after.credits.travelBank.balance.amount, confirmed.saved.after.credits.travelBank.entries,
    confirmed.saved.after.credits.travelBank.zeroSeenAt], [0, [], undefined]);
  assert.deepEqual(spans(confirmed).map(({ v, from }) => [v, from]), [[1022.45, at(1)], [0, at(2)]], 'the 0 counts from its first read');
  assert.equal(read(zero, travelBank, 3).saved.after.credits.travelBank.zeroSeenAt, undefined, 'a balance read again ends the wait');

  // A 0 the page says in words is taken at once.
  const noPlusPoints = (minute) => parseUnitedPage({ html: '<main><h2>PlusPoints</h2><p>You have no PlusPoints.</p></main>', url: UNITED.plusPointsUrl,
    capturedAt: at(minute), overviewMember: '23456', sections: { plusPoints: 'You have no PlusPoints.' } }).record;
  const withPlusPoints = applyCapture({}, {}, { ...bank(travelBank, 1), credits: { plusPoints: { balance: 40, capturedAt: at(1) } } });
  const spent = applyCapture(withPlusPoints.records, withPlusPoints.series, noPlusPoints(2)).saved.after.credits.plusPoints;
  assert.deepEqual([spent.balance, spent.zeroSeenAt, spent.zeroConfirmed], [0, undefined, undefined]);
});

test('next Premier tier gap', () => {
  assert.equal(premierGapText({ pqp: 5309, pqf: 8, year: 2026 }, 'Premier® Gold'), '升 Premier Platinum 还差 12,691 PQP，或 9,691 PQP + 37 PQF');
  assert.equal(
    premierGapText({ pqp: 5309, pqf: 8, year: 2026, flightSegments: { completed: 2, required: 4 } }, 'MileagePlus® Member'),
    '升 Premier Silver 还差 691 PQP，或再拿 7 PQF；还要飞 2 段 United 航班（最少 4 段）',
  );
  assert.equal(premierGapText({ pqp: 16000, pqf: 50, year: 2026 }, 'Premier Gold'), '已够 Premier Platinum，等 United 更新会籍');
  assert.equal(premierGapText({ pqp: 10000, year: 2027 }, 'Premier Platinum'), '升 Premier 1K 还差 22,000 PQP');
  assert.equal(premierGapText({ pqp: 10000, year: 2026 }, 'Premier 1K'), null, 'no tier above 1K');
  assert.equal(premierGapText({ pqp: 10000, year: 2026 }, null), null, 'unknown tier');
});

test('a single TravelBank row equal to the balance is one change line', () => {
  const credit = (amount, expiresAt) => ({ balance: { amount, currency: 'USD' }, entries: [{ id: `travel-bank|USD|${expiresAt}|1`, type: 'travel-bank', label: 'TravelBank', amount, currency: 'USD', expiresAt }] });
  const base = { program: 'united', programName: 'United MileagePlus', accountKey: 'united:23456', account: {}, awards: [] };
  assert.deepEqual(captureChanges({ before: null, after: { ...base, credits: { travelBank: credit(22.45, '2027-03-11') } } }, '2026-11-21'),
    ['新增 TravelBank $22.45（2027-03-11 到期）']);
  assert.equal(entriesCoverBalance(credit(22.45, '2027-03-11')), true);
  assert.equal(entriesCoverBalance({ ...credit(22.45, '2027-03-11'), balance: { amount: 30, currency: 'USD' } }), false);
});

test('Premier progress bar ticks by qualifying year', () => {
  assert.deepEqual(premierTicks(2026).pqp.map((t) => t.at), [6000, 12000, 18000, 28000], 'PQP alone');
  assert.deepEqual(premierTicks(2026).combo.pqp.map((t) => t.at), [5000, 10000, 15000, 22000], 'PQP with PQF');
  assert.deepEqual(premierTicks(2026).combo.pqf.map((t) => t.at), [15, 30, 45, 60]);
  assert.equal(premierTicks(2026).combo.pqf[2].name, 'Premier Platinum（同时要 15,000 PQP）');
  assert.deepEqual(premierTicks(2027).pqp.map((t) => t.at), [6000, 12000, 18000, 32000]);
  assert.equal(premierTicks(2027).combo, null, 'no PQF path from 2027');
  assert.equal(premierTicks(2025), null);
});
