import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  BILT, isBiltActivityPage, isBiltProfilePage, isBiltProfileWaypoint, isBiltUrl, isBiltWalletPage, parseBiltPage,
} from '../src/lib/bilt.js';
import { captureChanges } from '../src/lib/capture-changes.js';
import { toCSV } from '../src/lib/export.js';
import { programById, programFor } from '../src/lib/programs.js';
import { applyCapture, buildDashboard, normalizeSettings } from '../src/lib/store.js';
import { biltStatusNotes, tierGapText } from '../src/lib/tiers.js';
import { htmlToLines } from '../src/lib/text.js';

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
  assert.deepEqual(bilt.pages.map((p) => [p.page, Boolean(p.foregroundOnly), Boolean(p.requiresOverviewMember)]),
    [['profile', false, false], ['wallet', false, true], ['status', false, true], ['activity', true, true]],
    'Personal information first, for the Member ID; scheduled background refreshes skip Rewards Activity');
  assert.equal(isBiltProfilePage(BILT.profileUrl), true);
  assert.equal(isBiltProfilePage('https://www.bilt.com/account'), false);
  // The settings open over another page, which hands the address back to Personal information.
  const waypoint = 'https://www.bilt.com/rewards/neighborhood?openAccountSettings=%2Faccount%2Fpersonal-information';
  assert.equal(isBiltProfileWaypoint(waypoint), true);
  assert.equal(isBiltProfilePage(waypoint), false, 'not the page itself: the read waits for the site to move on');
  assert.equal(isBiltProfileWaypoint('https://www.bilt.com/rewards/neighborhood?openAccountSettings=%2Faccount%2Fsecurity'), false);
  assert.equal(isBiltProfileWaypoint('https://www.bilt.com/rewards/neighborhood'), false);
  assert.equal(isBiltProfileWaypoint('https://evil.example/?openAccountSettings=%2Faccount%2Fpersonal-information'), false);
  assert.equal(bilt.pages[0].via, isBiltProfileWaypoint);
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
  // As on the live page: the newest rows say Today or Yesterday, and a pending one has "Pending"
  // before its amount.
  const newest = '<div><p>Today</p></div><div><p>Sample Market</p></div><div><p>Pending</p></div><div><p>$30.00</p></div>'
    + '<div><p>Yesterday</p></div><div><p>Sample Cafe</p></div><div><p>$8.00</p></div>';
  const recentDays = wallet(fixture('bilt-wallet.html').replace('<div><p>November 18, 2026</p></div>', `${newest}$&`)).record;
  assert.equal(recentDays.points.lastActivity, '2026-11-20', 'yesterday\'s purchase; today\'s is still pending');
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
  assert.match('Lock card\nRecent activity\nView all\nYesterday\nSample Hotel\nPending\n$120.00\nNovember 16, 2026\nYour card multipliers\nRedeem your Bilt Cash\n$212.40',
    re, 'the newest rows say Today or Yesterday');
  assert.match('Recent activity\nView all\nToday\nSample Hotel\n$120.00\nRedeem your Bilt Cash\n$212.40', re);
  assert.doesNotMatch('Recent activity\nView all\nTodays offers\nRedeem your Bilt Cash\n$212.40', re);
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

// What readPage hands back from Personal information: only the text the ready pattern matches.
const profile = (html = fixture('bilt-profile.html')) => {
  const { ready } = programById('bilt').readOptions(BILT.profileUrl);
  const textMatches = htmlToLines(html).join('\n').match(new RegExp(ready.text, 'gi')) || [];
  return { textMatches, parsed: parseBiltPage({ textMatches, url: BILT.profileUrl, capturedAt: CAPTURED_AT, today: TODAY }) };
};

test('Personal information gives the Member ID, and nothing else of the page leaves it', () => {
  const options = programById('bilt').readOptions(BILT.profileUrl);
  assert.equal(options.snapshotReadyText, true, 'no page HTML: the name, birthday, phone and email stay on the page');
  const { textMatches, parsed } = profile();
  assert.deepEqual(textMatches, ['Member ID\n1000012345']);
  assert.equal(parsed.ok, true);
  assert.deepEqual([parsed.record.accountKey, parsed.record.account.memberSuffix, parsed.record.points.balance], ['bilt:12345', '12345', null]);
  assert.doesNotMatch(JSON.stringify(parsed), /Test Member|1990|1000012345/, 'only the last five digits are kept');
  const missing = profile(fixture('bilt-profile.html').replaceAll('1000012345', ''));
  assert.deepEqual([missing.parsed.ok, missing.parsed.reason], [false, 'no-member']);
});

test("two people's Bilt accounts stay apart: each read is saved under its Member ID", () => {
  const read = (records, memberId, points) => {
    const html = fixture('bilt-profile.html').replaceAll('1000012345', memberId);
    let state = applyCapture(records, [], profile(html).parsed.record);
    const member = state.saved.after.account.memberSuffix;
    const page = fixture('bilt-wallet.html').replaceAll('58,240', points);
    const walletRead = parseBiltPage({ html: page, url: BILT.walletUrl, capturedAt: CAPTURED_AT, today: TODAY, overviewMember: member });
    state = applyCapture(state.records, state.history, walletRead.record);
    return state.records;
  };
  // A record from before Member IDs were read becomes the first account read.
  let records = applyCapture({}, [], wallet().record).records;
  assert.deepEqual(Object.keys(records), ['bilt:default']);
  records = read(records, '1000012345', '58,240');
  assert.deepEqual(Object.keys(records), ['bilt:12345']);
  records = read(records, '2000067890', '1,000');
  assert.deepEqual(Object.keys(records).sort(), ['bilt:12345', 'bilt:67890']);
  assert.equal(records['bilt:12345'].points.balance, 58240, "the first account keeps its own points");
  assert.equal(records['bilt:67890'].points.balance, 1000);
  assert.equal(records['bilt:67890'].credits.biltCash.balance.amount, records['bilt:12345'].credits.biltCash.balance.amount);
});

test('Status Tracker reads the two annual totals for the verified account and keeps the stated renewal target', () => {
  const html = fixture('bilt-status.html');
  const parse = (body) => parseBiltPage({ html: body, url: BILT.statusUrl, today: TODAY, overviewMember: '12345' }).record;
  const record = parse(html);
  assert.equal(record.accountKey, 'bilt:12345');
  assert.deepEqual(record.tierProgress, { year: 2026, heldStatus: { tier: 'Gold', through: '2028-01-16' }, maintainTier: 'Gold', qualifyingPoints: 45000, eligibleSpend: 9000 });
  assert.equal(tierGapText('bilt', record.tierProgress, 'Gold'), '升 Platinum 还差 155,000 合格积分，或 $41,000 合格消费');
  assert.deepEqual(biltStatusNotes(record.tierProgress, 'Gold'), ['Gold 有效至 2028-01-16，今年无需保级']);
  const older = { ...record.tierProgress, heldStatus: undefined };
  assert.deepEqual(biltStatusNotes(older, 'Gold'), ['Gold 有效期未知', '保级 Gold 还差 80,000 合格积分，或 $16,000 合格消费']);
  assert.deepEqual(biltStatusNotes(record.tierProgress, 'Silver'), ['Silver 有效期未知']);
  assert.equal(tierGapText('bilt', { ...record.tierProgress, heldStatus: { tier: 'Platinum', through: '2028-01-16' } }, 'Platinum'), null, 'the held-status note already says it');
  assert.match(htmlToLines(html).join('\n'), new RegExp(programById('bilt').readOptions(BILT.statusUrl).ready.text, 'i'));
  const graphic = html.replace(/<div>.*?<\/div>/g, '');
  assert.deepEqual(parse(graphic).tierProgress, record.tierProgress);
  const missing = parse(html.replace(/<p>.*?<\/p>/, '').replace('<div><span>45,000</span> Points</div>', '').replace('$9,000', '$0'));
  assert.deepEqual(missing.tierProgress, { year: 2026, heldStatus: { tier: 'Gold', through: '2028-01-16' }, maintainTier: 'Gold', eligibleSpend: 0 });
  assert.equal(parse(fixture('bilt-wallet.html')).tierProgress, undefined);
});
