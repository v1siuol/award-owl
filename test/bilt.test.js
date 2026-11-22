import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { BILT, isBiltActivityPage, isBiltUrl, isBiltWalletPage, parseBiltPage } from '../src/lib/bilt.js';
import { captureChanges } from '../src/lib/capture-changes.js';
import { toCSV } from '../src/lib/export.js';
import { programById, programFor } from '../src/lib/programs.js';
import { applyCapture, buildDashboard, normalizeSettings } from '../src/lib/store.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const CAPTURED_AT = '2026-11-21T12:00:00.000Z';
const TODAY = '2026-11-21';
const wallet = (html = fixture('bilt-wallet.html')) => parseBiltPage({ html, url: BILT.walletUrl, capturedAt: CAPTURED_AT, today: TODAY });
const activity = (html = fixture('bilt-activity.html')) => parseBiltPage({ html, url: BILT.activityUrl, capturedAt: CAPTURED_AT, today: TODAY });

test('Bilt URL checks and registry', () => {
  assert.equal(isBiltUrl('https://www.bilt.com/wallet'), true);
  assert.equal(isBiltUrl('https://bilt.com.evil.example/'), false);
  assert.equal(isBiltWalletPage(BILT.walletUrl), true);
  assert.equal(isBiltActivityPage(BILT.activityUrl), true);
  assert.equal(isBiltActivityPage('https://www.bilt.com/rewards/activities'), false);
  const bilt = programById('bilt');
  assert.equal(programFor('https://www.bilt.com/rewards/neighborhood'), bilt);
  assert.equal(bilt.foregroundRead, true, 'Bilt loads transactions only in a visible tab');
  assert.deepEqual(bilt.pages.map((p) => [p.page, Boolean(p.foregroundOnly)]), [['wallet', false], ['activity', true]],
    'scheduled background refreshes skip Rewards Activity');
  assert.equal(bilt.isAccountPage(BILT.activityUrl), true);
  assert.equal(bilt.readOptions(BILT.walletUrl).expand, false, 'nothing is clicked on Wallet');
  assert.match('Redeem your Bilt Cash\n$212.40', new RegExp(bilt.readOptions(BILT.walletUrl).ready.text, 'i'));
});

test('Wallet gives points, status and Bilt Cash, never the card balances', () => {
  const res = wallet();
  assert.equal(res.ok, true);
  const r = res.record;
  assert.equal(r.accountKey, 'bilt:default');
  assert.equal(r.account.tier, 'Gold');
  assert.equal(r.points.balance, 58240);
  assert.equal(r.points.lastActivity, '2026-11-16', 'the latest Bilt card purchase; the payment on Nov 18 is not one');
  assert.equal(r.points.expiresAt, '2028-05-16');
  assert.equal(r.points.expiresInferred, true);
  assert.deepEqual(r.credits.biltCash.balance, { amount: 212.4, currency: 'USD' });
  assert.deepEqual(r.warnings, []);
  assert.doesNotMatch(JSON.stringify(r), /1,?234\.56|8,?765|40\.00|0000|Test Member|Sample|120\.00|500/);

  const noRecent = wallet(fixture('bilt-wallet.html').replace(/<div><span>Recent activity[\s\S]*?(?=<div><span>Your card multipliers)/, '')).record;
  assert.equal(noRecent.points.lastActivity, null);
  assert.ok(noRecent.warnings.some((w) => w.includes('沿用上次')));
  const waited = parseBiltPage({ html: fixture('bilt-wallet.html').replace(/<div><p>November[\s\S]*?(?=<div><span>Your card multipliers)/, ''), url: BILT.walletUrl, today: TODAY, ready: false, waitedMs: 20300 }).record;
  assert.ok(waited.warnings.some((w) => w.includes('等了 20 秒')), 'the warning says how long the page was given');
  const otherCard = wallet(fixture('bilt-wallet.html').replace('Bilt Palladium Card', 'Sapphire Preferred')).record;
  assert.equal(otherCard.points.lastActivity, null, 'another linked card\'s purchases do not count');
});

test('Rewards Activity infers the points expiry from the latest points movement', () => {
  const r = activity().record;
  assert.equal(r.sourcePage, 'other', 'the later date of Wallet and Activity wins');
  assert.equal(r.points.lastActivity, '2026-11-17', 'the pending charge yesterday has no points, dining points do not count');
  assert.equal(r.points.expiresAt, '2028-05-17');
  assert.equal(r.points.expiresInferred, true);
  assert.equal(r.credits, undefined, 'Bilt Cash only comes from Wallet');

  const yesterday = activity(fixture('bilt-activity.html').replace('<p>Bilt Card</p></div><div><p>Pending</p>', '<p>3X Points on All Transactions</p></div><div><p>+360 pts</p>')).record;
  assert.equal(yesterday.points.lastActivity, '2026-11-20', '"Yesterday" is relative to the capture day');
  const rent = activity(fixture('bilt-activity.html').replace('<p>Bilt Dining Rewards</p>', '<p>Rent Payment</p>')).record;
  assert.equal(rent.points.lastActivity, '2026-11-19', 'rent payments count');
});

test('the activity list is read even before the account menu has its values', () => {
  const html = fixture('bilt-activity.html').replace('<span>Gold</span>', '').replace('<span>58,240</span>', '');
  const res = activity(html);
  assert.equal(res.ok, true);
  assert.equal(res.record.points.balance, null);
  assert.equal(res.record.points.lastActivity, '2026-11-17');
  assert.deepEqual(res.record.warnings, []);

  const onlyDining = activity(fixture('bilt-activity.html')
    .replace('-10,000 pts', '').replace('<p>+8 pts</p>', '')).record;
  assert.equal(onlyDining.points.lastActivity, null);
  assert.ok(onlyDining.warnings.some((w) => w.includes('沿用上次')));
});

test('a Bilt capture merges both pages and reports changes', () => {
  let state = applyCapture({}, [], wallet().record);
  state = applyCapture(state.records, state.history, activity().record);
  const saved = state.records['bilt:default'];
  assert.equal(saved.points.expiresAt, '2028-05-17');
  assert.equal(saved.credits.biltCash.balance.amount, 212.4);

  const spent = wallet(fixture('bilt-wallet.html').replace('$212.40', '$12.40'));
  const next = applyCapture(state.records, state.history, spent.record);
  assert.equal(next.records['bilt:default'].points.expiresAt, '2028-05-17', 'Wallet keeps the inferred expiry');
  assert.deepEqual(captureChanges(next.saved, TODAY), ['Bilt Cash $212.40 → $12.40']);

  const view = buildDashboard(next.records, normalizeSettings({ syncPrograms: ['bilt'] }), TODAY).accounts[0];
  assert.deepEqual(view.awards, [], 'Bilt Cash is a balance, not a dated award');
  assert.match(toCSV(next.records, TODAY), /Bilt Cash \$12\.40/);
});

test('a signed-out or unrelated Bilt page is rejected', () => {
  const res = parseBiltPage({ html: '<html><body><a href="/login">Log in</a></body></html>', url: BILT.walletUrl, today: TODAY });
  assert.equal(res.ok, false);
  assert.match(res.error, /登录/);
});

test('a $0.00 Bilt Cash placeholder never replaces the saved balance', () => {
  const placeholder = fixture('bilt-wallet.html').replace('$212.40', '$0.00');
  const unsure = parseBiltPage({ html: placeholder, url: BILT.walletUrl, today: TODAY, ready: false, waitedMs: 20000 }).record;
  assert.equal(unsure.credits, undefined);
  assert.ok(unsure.warnings.some((w) => w.includes('$0.00')));
  let state = applyCapture({}, [], wallet().record);
  state = applyCapture(state.records, state.history, unsure);
  assert.equal(state.records['bilt:default'].credits.biltCash.balance.amount, 212.4);
  assert.deepEqual(captureChanges(state.saved, TODAY), []);

  const ready = programById('bilt').readOptions(BILT.walletUrl).ready;
  assert.equal(ready.all, true, 'waits for the menu points and the amount');
  const re = new RegExp(ready.text, 'i');
  assert.doesNotMatch('Redeem your Bilt Cash\n$0.00', re);
  assert.match('Redeem your Bilt Cash\n$0.50', re, 'no Bilt card panel: the amount is enough');
  // As on the live page: the card's Recent activity dates arrive after the Bilt Cash amount.
  assert.doesNotMatch('Lock card\nRecent activity\nView all\nYour card multipliers\nRedeem your Bilt Cash\n$212.40', re);
  assert.match('Lock card\nRecent activity\nView all\nNovember 16, 2026\nSample Hotel\n$120.00\nYour card multipliers\nRedeem your Bilt Cash\n$212.40', re);
  assert.doesNotMatch('Recent activity\nView all\nNovember 16, 2026\nRedeem your Bilt Cash\n$0.00', re);
});

test('an activity page that never rendered is a warning, not a failed capture', () => {
  const empty = '<html><body><header><a href="/account/status-tracker"><span>Your Status</span><span></span></a><a href="/rewards/activity"><span>Your Points</span><span></span></a></header><main><p>Recent activity</p></main></body></html>';
  const res = parseBiltPage({ html: empty, url: BILT.activityUrl, today: TODAY, ready: false, waitedMs: 20400 });
  assert.equal(res.ok, true);
  assert.equal(res.record.points.lastActivity, null);
  assert.ok(res.record.warnings.some((w) => w.includes('等了 20 秒，页头积分没有，活动行没有')));
  let state = applyCapture({}, [], activity().record);
  state = applyCapture(state.records, state.history, res.record);
  assert.equal(state.records['bilt:default'].points.expiresAt, '2028-05-17', 'the stored inference is kept');
});

test('the card says what a background read left out, and how to get it', () => {
  const hint = (record) => programById('bilt').readHint(record);
  assert.equal(hint({ credits: { biltCash: { balance: { amount: 1, currency: 'USD' } } }, points: { lastActivity: '2026-11-20' } }), null);
  assert.equal(hint({ points: { balance: 10 } }).text, '未读到 Bilt Cash、最近消费');
  assert.equal(hint({ points: { lastActivity: '2026-11-20' } }).text, '未读到 Bilt Cash');
  assert.match(hint({ points: {} }).tip, /后台刷新读不到.*刷新图标/);
  const wallet = programById('bilt').readOptions(BILT.walletUrl);
  assert.deepEqual(wallet.backgroundReady, { selector: wallet.ready.selector, selectorText: wallet.ready.selectorText });
});
