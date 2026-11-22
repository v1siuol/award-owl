import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { entriesCoverBalance } from '../src/lib/balances.js';
import { captureChanges } from '../src/lib/capture-changes.js';
import { creditAmount } from '../src/lib/awards.js';
import { toCSV } from '../src/lib/export.js';
import { programById, programFor, selectedPrograms, syncablePrograms } from '../src/lib/programs.js';
import { dueReminders } from '../src/lib/reminders.js';
import { shouldAutoRefresh, shouldRefreshOnVisit } from '../src/lib/schedule.js';
import { applyCapture, buildDashboard, normalizeSettings } from '../src/lib/store.js';
import { UNITED, isUnitedAccountPage, isUnitedPlusPointsPage, isUnitedTravelBankPage, needsPlusPointsPage, parseUnitedPage } from '../src/lib/united.js';
import { premierGapText, premierTicks } from '../src/lib/united-benefits.js';
import { trackedUnitedRecord } from '../src/lib/united-tracking.js';

const html = readFileSync(new URL('./fixtures/united-overview.html', import.meta.url), 'utf8');
const signIn = readFileSync(new URL('./fixtures/united-sign-in.html', import.meta.url), 'utf8');
const travelBank = readFileSync(new URL('./fixtures/united-travel-bank.html', import.meta.url), 'utf8');
const benefitHtml = readFileSync(new URL('./fixtures/united-benefits.html', import.meta.url), 'utf8');
const withBenefits = (source = html) => source.replace('</main>', `${benefitHtml}</main>`);
const parse = (source = html) => parseUnitedPage({ html: source, url: UNITED.overviewUrl, capturedAt: '2026-11-20T14:00:00Z' });
const parseBank = (source = travelBank, overviewMember = '3456') =>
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
    url: UNITED.plusPointsUrl, overviewMember: '3456',
  });
  assert.equal(details.record.credits.plusPoints.balance, 80);
  assert.equal(details.record.credits.plusPoints.entries[0].expiresAt, '2027-01-31');
});

test('removed United trackers are excluded from captures, dashboard diffs, reminders and export', () => {
  const saved = applyCapture({}, [], parse(withBenefits()).record);
  const settings = normalizeSettings({ syncPrograms: ['united'], unitedTrackers: ['premierProgress'], autoCapture: true, autoRefreshDays: 7 });
  const record = parseUnitedPage({ html: withBenefits(), url: UNITED.overviewUrl, settings }).record;
  assert.equal(record.points, undefined);
  assert.equal(record.credits, undefined);
  assert.equal(record.premierProgress.pqp, 5309);
  const view = buildDashboard(saved.records, settings, '2026-11-20').accounts[0];
  assert.deepEqual(view.awards, []);
  assert.equal(view.points, undefined);
  assert.doesNotMatch(toCSV({ account: trackedUnitedRecord(saved.saved.after, settings) }, '2026-11-20'), /Club|PlusPoints|42750/);
  assert.deepEqual(captureChanges(saved.saved, '2026-11-20', settings), [
    '会籍 Premier Gold', 'PQP 5,309', 'PQF 8', '距 Premier Platinum：还差 12,691 PQP，或 9,691 PQP + 37 PQF（2026-12-31 截止）',
  ]);
  assert.deepEqual(dueReminders({ records: saved.records, settings, today: '2026-11-25' }).notifications, []);
  const removed = { ...settings, unitedTrackers: [] };
  assert.deepEqual(syncablePrograms(removed), []);
  assert.equal(shouldRefreshOnVisit({ settings: removed, program: 'united' }).due, false);
  assert.equal(shouldAutoRefresh({ settings: removed, program: 'united' }).due, false);
  assert.deepEqual(dueReminders({ records: saved.records, settings: removed, today: '2026-12-20' }).notifications, []);
});

test('the United account parser stores redeemable miles and masks the account number', () => {
  const result = parse();
  assert.equal(result.ok, true);
  assert.equal(result.record.accountKey, 'united:3456');
  assert.deepEqual(result.record.account, { memberLast4: '3456', tier: 'Premier Gold', status: null });
  assert.equal(result.record.points.balance, 42750);
  assert.equal(result.record.points.expiresAt, null);
  assert.equal(parse(html.replace('42,750', '0')).record.points.balance, 0);
  assert.equal(parse('<main><p>MileagePlus Number: AB123456</p><p>Premier Gold</p><p>42,750 miles</p></main>').record.points.balance, 42750);
  assert.ok(!JSON.stringify(result).includes('AB123456'));
});

test('the signed-out United form and non-balance mileage totals are ignored', () => {
  const login = parse(signIn);
  assert.equal(login.reason, 'login-needed');
  assert.equal(login.record, undefined);
  assert.equal(parse('<main><h2>Lifetime miles</h2><p>60,000 miles</p></main>').reason, 'missing-balance');
  assert.equal(parse('<main><p>MileagePlus Member</p><h2>Lifetime miles</h2><p>60,000 miles</p></main>').reason, 'missing-balance');
  assert.equal(parse('<main><p>3,000 PQP</p><p>40 PQF</p></main>').reason, 'missing-balance');
});

test('United reminders and refreshes use the mileage capture date', () => {
  const r = parse().record;
  const { records, saved } = applyCapture({}, [], r);
  const settings = normalizeSettings({ syncPrograms: ['united'], autoRefreshDays: 7 });
  const today = '2026-11-20';
  assert.deepEqual(shouldAutoRefresh({ records, settings, program: 'united', now: new Date(2026, 10, 24, 12).getTime() }), { due: false, reason: 'fresh' });
  assert.equal(buildDashboard(records, settings, today).accounts[0].refreshAge, 0);
  assert.ok(captureChanges(saved, today).includes('读到里程余额 42,750'));
  const { notifications } = dueReminders({ records, settings, today: '2026-12-22' });
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /里程余额已经/);
});

test('TravelBank stores the total and each expiry amount, excluding transaction history', () => {
  const result = parseBank();
  assert.equal(result.ok, true);
  assert.equal(result.record.accountKey, 'united:3456');
  assert.equal(result.record.points.balance, null);
  const { balance, entries } = result.record.credits.travelBank;
  assert.deepEqual(balance, { amount: 1022.45, currency: 'USD' });
  assert.deepEqual(entries.map((item) => [item.expiresAt, item.amount]), [['2026-12-10', 22.45], ['2027-03-11', 1000]]);
  assert.equal(parseBank(travelBank, '').reason, 'missing-member');
  assert.equal(parseBank(signIn).reason, 'login-needed');
  assert.deepEqual(parseBank(travelBank.replace('$1,022.45', '$0.00')).record.credits.travelBank.entries, []);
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
  const wallet = applyCapture({}, [], parse(withWallet()).record);
  const bank = applyCapture(wallet.records, wallet.history, parseBank().record);
  assert.equal(bank.saved.after.points.balance, 42750);
  const settings = normalizeSettings();
  const today = '2026-11-20';
  assert.equal(buildDashboard(bank.records, settings, today).accounts[0].awards.length, 4);
  const changes = captureChanges(bank.saved, today);
  assert.ok(!changes.some((line) => line.startsWith('TravelBank 余额')), 'the dated rows already add up to the balance');
  assert.ok(changes.includes('新增 TravelBank $22.45（2026-12-10 到期）'));
  assert.ok(changes.includes('新增 TravelBank $1,000.00（2027-03-11 到期）'));
  assert.match(dueReminders({ records: bank.records, settings, today }).notifications[0].title, /旅行额度快到期/);
  const exportText = toCSV(bank.records, today);
  assert.match(exportText, /Future Flight Credit \$75\.00/);
  assert.match(exportText, /TravelBank 总余额 \$1,022\.45/);

  const noExpiryTable = travelBank.replace(/<table class=.*?<\/table>/s, '');
  const balanceOnly = applyCapture(bank.records, bank.history, parseBank(noExpiryTable.replace('$1,022.45', '$1,010.00')).record);
  assert.equal(balanceOnly.saved.after.credits.travelBank.entries.length, 2);
  assert.equal(creditAmount(balanceOnly.saved.after.credits.travelBank.balance), '$1,010.00');
  assert.ok(captureChanges(balanceOnly.saved, today).includes('TravelBank 余额 $1,022.45 → $1,010.00'), 'rows no longer match, so the balance is reported');

  const emptyWallet = applyCapture(balanceOnly.records, balanceOnly.history, parse().record);
  assert.deepEqual(emptyWallet.saved.after.credits.wallet.entries, []);
  assert.equal(emptyWallet.saved.after.credits.travelBank.entries.length, 2);
});

test('next Premier tier gap', () => {
  assert.equal(premierGapText({ pqp: 5309, pqf: 8, year: 2026 }, 'Premier® Gold'), '距 Premier Platinum：还差 12,691 PQP，或 9,691 PQP + 37 PQF');
  assert.equal(
    premierGapText({ pqp: 5309, pqf: 8, year: 2026, flightSegments: { completed: 2, required: 4 } }, 'MileagePlus® Member'),
    '距 Premier Silver：还差 691 PQP，或再拿 7 PQF；还要飞 2 段 United 航班（最少 4 段）',
  );
  assert.equal(premierGapText({ pqp: 16000, pqf: 50, year: 2026 }, 'Premier Gold'), '距 Premier Platinum：已达到门槛，等 United 更新会籍');
  assert.equal(premierGapText({ pqp: 10000, year: 2027 }, 'Premier Platinum'), '距 Premier 1K：还差 22,000 PQP');
  assert.equal(premierGapText({ pqp: 10000, year: 2026 }, 'Premier 1K'), null, 'no tier above 1K');
  assert.equal(premierGapText({ pqp: 10000, year: 2026 }, null), null, 'unknown tier');
});

test('a single TravelBank row equal to the balance is one change line', () => {
  const credit = (amount, expiresAt) => ({ balance: { amount, currency: 'USD' }, entries: [{ id: `travel-bank|USD|${expiresAt}|1`, type: 'travel-bank', label: 'TravelBank', amount, currency: 'USD', expiresAt }] });
  const base = { program: 'united', programName: 'United MileagePlus', accountKey: 'united:3456', account: {}, awards: [] };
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
