import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { ALASKA, alaskaReadOptions, isAlaskaWallet, parseAlaskaPage } from '../src/lib/alaska.js';
import { captureChanges } from '../src/lib/capture-changes.js';
import { toCSV, toJSON } from '../src/lib/export.js';
import { maskRecords } from '../src/lib/mask.js';
import { pointsExpiryExempt, programFor } from '../src/lib/programs.js';
import { dueReminders } from '../src/lib/reminders.js';
import { applyCapture, normalizeSettings } from '../src/lib/store.js';
import { tierDeadline, tierGapText, tierTicks } from '../src/lib/tiers.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/alaska-${name}.html`, import.meta.url), 'utf8');
const today = '2026-11-21';
const capturedAt = `${today}T20:00:00Z`;
const settings = normalizeSettings({ syncPrograms: ['alaska'] });
const parse = (html, url = ALASKA.overviewUrl, context = {}) => parseAlaskaPage({ html, url, today, capturedAt, ...context });
const wallet = (html = fixture('wallet'), context = {}) => parse(html, ALASKA.walletUrl, context);
const overview = () => parse(fixture('overview')).record;
const emptyWallet = `
  <borealis-header guestinfo="{&quot;loyalty_number&quot;:&quot;7012345678&quot;}"></borealis-header>
  <main class="wallet" id="content">
    <div class="wallet-balance">Total available balance $0.00</div>
    <p>You don't have any available credits or certificates yet.</p>
  </main>
  <auro-header>Upgrade certificates</auro-header>
  <p data-testid="no-vouchers">You don't have any available upgrade certificates.</p>
  <auro-header>Credit cards</auro-header>
  <auro-header>Discounts and companion fares</auro-header>
  <p data-testid="no-discounts">You don't have any discounts.</p>`;

test('Alaska is an optional sync on the official HTTPS host and verifies the wallet against the overview', () => {
  const program = programFor(ALASKA.overviewUrl);
  assert.equal(program.id, ALASKA.id);
  assert.deepEqual(settings.syncPrograms, ['alaska']);
  assert.equal(programFor('https://www.alaskaair.com.example/'), null);
  assert.equal(programFor('http://www.alaskaair.com/'), null);
  assert.equal(program.isAccountPage('https://www.alaskaair.com/atmosrewards/account/deposit'), false);
  assert.equal(isAlaskaWallet('https://www.alaskaair.com/account/wallet'), true);
  assert.equal(alaskaReadOptions(ALASKA.walletUrl).expandSelector, '#show-more-button');
  assert.equal(parse('<form><input type="password"></form>').reason, 'login-needed');
  assert.equal(wallet(undefined, { overviewMember: '8888' }).reason, 'member-mismatch');
});

test('the overview reads only the current Status Points and available point balance', () => {
  const { record } = parse(fixture('overview').replace('display-sm">18,740', 'display-sm">19,850'), ALASKA.overviewUrl + '?session=private');
  assert.deepEqual(record.account, { memberSuffix: '45678', memberNumber: '7012345678', tier: 'Atmos Member', status: null });
  assert.equal(record.points.balance, 19850);
  assert.equal(record.points.expiresAt, null);
  assert.equal(pointsExpiryExempt(programFor(ALASKA.overviewUrl), record.account.tier), true);
  assert.deepEqual(record.tierProgress, { year: 2026, statusPoints: 12500 });
  assert.equal(tierDeadline(record.tierProgress), '2026-12-31');
  assert.match(tierGapText('alaska', record.tierProgress, record.account.tier), /Atmos Silver.*7,500 Status Points/);
  assert.deepEqual(tierTicks('alaska', 'statusPoints').map(({ at }) => at), [20000, 40000, 80000, 135000]);
  assert.doesNotMatch(JSON.stringify(record), /Sample|session=/);
  const zero = parse(fixture('overview').replace('display-sm">18,740', 'display-sm">0').replace('12,500', '0')).record;
  assert.equal(zero.points.balance, 0);
  assert.equal(zero.tierProgress.statusPoints, 0);
});

test('wallet rows preserve balances and deadlines without saving payment or redemption details', () => {
  const { record } = wallet();
  assert.equal(record.sourcePage, 'awards');
  assert.equal(record.points.balance, null);
  assert.deepEqual(record.credits.alaskaWallet.balance, { amount: 230, currency: 'USD' });
  assert.deepEqual(record.awards.map(({ label, amount, expiresAt }) => [label, amount, expiresAt]), [
    ['Wallet Credit', 180, '2027-01-15'],
    ['Wallet Credit', 50, null],
    ['Upgrade Certificate', undefined, '2026-12-12'],
    ['Companion Fare', undefined, '2027-02-04'],
  ]);
  assert.doesNotMatch(JSON.stringify(record), /PRIVATE|7891/);
});

test('only a fully loaded wallet replaces saved awards and an unconfirmed zero keeps the balance', () => {
  const before = applyCapture({}, [], wallet().record);
  const confirmed = wallet(emptyWallet).record;
  assert.equal(confirmed.noAwards, true);
  const cleared = applyCapture(before.records, before.history, confirmed).saved.after;
  assert.deepEqual(cleared.awards, []);
  assert.equal(cleared.credits.alaskaWallet.balance.amount, 0);
  const truncated = wallet(fixture('wallet').replace('Showing 2/2', 'Showing 2/3')).record;
  const unresolved = wallet(emptyWallet.replace("You don't have any available credits or certificates yet.", 'Loading…')).record;
  const missingDiscount = wallet(emptyWallet.replace('data-testid="no-discounts"', '')).record;
  for (const partial of [truncated, unresolved, missingDiscount]) {
    assert.equal(partial.sourcePage, 'overview');
    const merged = applyCapture(before.records, before.history, partial).saved.after;
    assert.deepEqual(merged.awards, before.saved.after.awards);
    if (partial === unresolved) assert.equal(merged.credits.alaskaWallet.balance.amount, 230);
  }
});

test('Alaska progress and dated wallet entries appear in reminders, change summaries and exports', () => {
  const initial = applyCapture({}, [], overview());
  const { records, saved } = applyCapture(initial.records, initial.history, wallet().record);
  assert.equal(saved.after.points.balance, 18740);
  assert.equal(saved.after.tierProgress.statusPoints, 12500);
  assert.ok(captureChanges(initial.saved, today, settings).some((line) => /12,500 Status Points|Status Points 12,500/.test(line)));
  assert.ok(captureChanges(saved, today, settings).some((line) => /Wallet 余额 \$230\.00/.test(line)));
  const { notifications } = dueReminders({ records, settings, today });
  assert.ok(notifications.some(({ message }) => /Wallet Credit \$180\.00.*2027-01-15/.test(message)));
  assert.ok(notifications.some(({ message }) => /Companion Fare.*2027-02-04/.test(message)));
  assert.match(toCSV(records, today), /12500 Status Points/);
  assert.match(toCSV(records, today), /Wallet 可用余额 \$230\.00/);
  assert.doesNotMatch(toJSON(maskRecords(records), capturedAt), /45678|18740|"amount": 230|"amount": 180|PRIVATE/);
});
