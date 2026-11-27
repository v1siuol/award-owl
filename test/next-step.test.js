import assert from 'node:assert/strict';
import { test } from 'node:test';

import { accountIssue, agoText, nextStep, siteIssue } from '../src/lib/next-step.js';
import { otherSignedIn, readExpected, sameAccount, signedInKeys, tellsAccountsApart } from '../src/lib/signed-in.js';
import { programById } from '../src/lib/programs.js';
import { normalizeSettings } from '../src/lib/store.js';

const NOW = Date.parse('2026-11-21T12:00:00.000Z');
const hoursAgo = (h) => new Date(NOW - h * 3600_000).toISOString();
const account = (program, overrides = {}) => ({
  program, programName: programById(program).name, accountKey: `${program}:1234`, capturedAt: hoursAgo(2), stale: false, refreshAge: 0, ...overrides,
});
const dashboard = ({ settings = {}, accounts = [account('hyatt')], auto = {}, granted = ['hyatt', 'marriott', 'delta'], revoked = [] } = {}) => ({
  accounts, auto, grantedPrograms: granted, revokedPrograms: revoked, settings: normalizeSettings({ syncPrograms: ['hyatt'], ...settings }),
});
const step = (options, extra = {}) => nextStep({ dashboard: dashboard(options), now: NOW, ...extra });

test('ago text', () => {
  assert.equal(agoText(hoursAgo(0), NOW), '刚刚');
  assert.equal(agoText(hoursAgo(0.5), NOW), '30 分钟前');
  assert.equal(agoText(hoursAgo(5), NOW), '5 小时前');
  assert.equal(agoText(hoursAgo(50), NOW), '2 天前');
  assert.equal(agoText('nope', NOW), null);
});

test('nothing while a run is going or before the data arrives; the start before any capture', () => {
  assert.equal(step({}, { busy: true }), null);
  assert.equal(nextStep({ dashboard: null, now: NOW }), null);
  assert.deepEqual(step({ accounts: [] }), { kind: 'onboarding' });
});

test('saved records with no enabled sites show a restore hint instead of onboarding', () => {
  const saved = { ...dashboard({ accounts: [], settings: { syncPrograms: [] } }), hasSavedAccounts: true };
  assert.equal(nextStep({ dashboard: saved, now: NOW }).kind, 'no-programs');
});

test("a site's sign-in, dialog or timeout is on its card, not the top line", () => {
  const settings = { syncPrograms: ['hyatt', 'marriott', 'delta'] };
  const accounts = [account('hyatt'), account('marriott'), account('delta')];
  const auto = {
    delta: { lastResult: 'timeout' },
    marriott: { lastResult: 'blocked-by-dialog', lastBlockedPage: 'awards' },
    hyatt: { lastResult: 'login-needed' },
  };
  assert.equal(step({ settings, accounts, auto }).kind, 'notify-prompt', 'the top line goes on to the next thing');
  assert.deepEqual(siteIssue(programById('hyatt'), auto.hyatt), {
    result: 'login-needed', text: '上次抓取时没登录',
    action: { type: 'login', programId: 'hyatt', label: '登录并抓取', detail: '打开 hyatt.com，登录后会自动读取。' },
  });
  assert.deepEqual(siteIssue(programById('chase'), { lastResult: 'login-needed' }).action.programId, 'chase', 'Chase signs in like the others');
  const dialog = siteIssue(programById('marriott'), auto.marriott);
  assert.deepEqual(dialog, { result: 'blocked-by-dialog', text: '上次被网页弹窗挡住了' },
    'no action: the refresh icon tries again, and a dialog still there gets its button in the result');
  assert.equal(siteIssue(programById('delta'), auto.delta).action, undefined, 'a timeout is tried again the same way');
  assert.equal(siteIssue(programById('hyatt'), { lastResult: 'ok' }), null);
  assert.equal(siteIssue(programById('hyatt'), undefined), null);
  assert.equal(siteIssue(programById('hyatt'), { lastResult: 'login-needed' }).text, '上次抓取时没登录');
  assert.equal(siteIssue(programById('delta'), { lastResult: 'timeout', lastTimeout: { page: 'overview' } }).text, '上次抓取超时',
    'where it stopped is for the debug log');
});

test('then a missing permission for refresh on visit, a site never captured, and old data', () => {
  const permission = step({ granted: [] });
  assert.deepEqual([permission.kind, permission.action.type, permission.action.programs.map((p) => p.id)], ['permission', 'grant', ['hyatt']],
    'refresh on visit (on by default) needs it for a captured site');
  assert.equal(step({ settings: { autoCapture: false }, granted: [] }, { notifyPromptDone: true }), null,
    'without refresh on visit, one-click asks for the permission itself');
  assert.notEqual(step({ granted: [], revoked: ['hyatt'] }).kind, 'permission', 'not for a permission the user took back');
  assert.notEqual(step({ settings: { syncPrograms: ['bilt'] }, accounts: [account('bilt')], granted: [] }).kind, 'permission',
    'nor for Bilt, which a visit never reads');
  assert.equal(step({ settings: { syncPrograms: ['hyatt', 'delta'] }, granted: ['hyatt'] }).kind, 'new-program',
    'a site never captured asks for its permission when it is first captured');

  const added = step({ settings: { syncPrograms: ['hyatt', 'delta'] } });
  assert.deepEqual([added.kind, added.text, added.action.prominent], ['new-program', 'Delta Air Lines 还没抓取', true]);
  assert.deepEqual(added.action.programIds, ['delta']);
  assert.deepEqual(step({ settings: { syncPrograms: ['hyatt', 'delta', 'marriott'] } }).action.programIds.sort(), ['delta', 'marriott']);
  assert.equal(step({ settings: { syncPrograms: ['hyatt', 'delta', 'marriott'] } }).text, '2 个网站还没抓取');

  // Signed out at the last run: "抓取" would only skip it again, so the button signs in.
  const signedOut = { lastResult: 'login-needed' };
  const login = step({ settings: { syncPrograms: ['hyatt', 'delta'] }, auto: { delta: signedOut } });
  assert.deepEqual([login.kind, login.text, login.action.type, login.action.programId, login.action.label, login.action.prominent],
    ['new-program', 'Delta Air Lines 还没抓取', 'login', 'delta', '登录并抓取', true]);
  assert.match(login.detail, /^上次抓取时没登录。打开 delta\.com/);
  const both = step({ settings: { syncPrograms: ['hyatt', 'delta', 'marriott'] }, auto: { delta: signedOut, marriott: signedOut } });
  assert.deepEqual([both.text, both.action.type, both.action.programId], ['2 个网站还没抓取', 'login', 'marriott'], 'the first in the site list');
  assert.match(both.detail, /^上次抓取时都没登录/);
  // Some signed out, some never tried: "抓取" reads only the others, and the line says which waits for a sign-in.
  const mixed = step({ settings: { syncPrograms: ['hyatt', 'delta', 'marriott'] }, auto: { delta: signedOut } });
  assert.deepEqual([mixed.text, mixed.action.type, mixed.action.programIds], ['2 个网站还没抓取', 'one-click', ['marriott']]);
  assert.equal(mixed.detail, 'Delta Air Lines 上次抓取时没登录，先登录它再抓取。');

  const stale = step({ accounts: [account('hyatt', { stale: true, refreshAge: 45 })] });
  assert.deepEqual([stale.kind, stale.text, stale.action.label, stale.reason, stale.programs, stale.action.programIds],
    ['stale', 'World of Hyatt 45 天没更新', '刷新', 'old', ['hyatt'], ['hyatt']], 'its button reads only the sites it names');
});

test('stale names the sites, and says when their award page was never read', () => {
  const settings = { syncPrograms: ['hyatt', 'marriott', 'delta'] };
  // Read only on a visit to the overview: refreshAge is null (no awardsCapturedAt).
  const unread = step({ accounts: [account('hyatt', { stale: true, refreshAge: null })] });
  assert.deepEqual([unread.text, unread.reason, unread.programs], ['World of Hyatt 还没读到券', 'no-awards', ['hyatt']]);
  assert.match(unread.detail, /券页还没读成功/);

  const two = step({ settings, accounts: [account('hyatt', { stale: true, refreshAge: null }), account('marriott', { stale: true, refreshAge: 40 }), account('delta')] });
  assert.deepEqual([two.text, two.reason, two.detail], ['World of Hyatt、Marriott Bonvoy 需要刷新', 'mixed', undefined]);
  assert.deepEqual(two.action.programIds, ['hyatt', 'marriott'], 'not Delta, which is up to date');

  const three = step({ settings, accounts: ['hyatt', 'marriott', 'delta'].map((p) => account(p, { stale: true, refreshAge: 40 })) });
  assert.deepEqual([three.text, three.reason], ['3 个账户需要刷新', 'old']);
});

test('after the first capture the question about notifications, once', () => {
  assert.deepEqual(step({}), { kind: 'notify-prompt', text: '需要到期提醒通知吗？', detail: '券、积分快到期或数据该刷新时，用系统通知提醒你' });
  assert.equal(step({ settings: { notifications: false } }), null, 'notifications turned off in settings answer it');
  assert.equal(step({ accounts: [account('hyatt', { stale: true, refreshAge: 45 })] }).kind, 'stale', 'a problem comes first');
});

test('then nothing: each card says when it was read', () => {
  assert.equal(step({}, { notifyPromptDone: true }), null);
  assert.equal(step({ auto: { hyatt: { lastSuccessAt: hoursAgo(0.25), lastResult: 'ok' } } }, { notifyPromptDone: true }), null);
});

test('one account under a shorter or longer ending is the same; default and other programs are not', () => {
  assert.equal(sameAccount('hyatt:6789A', 'hyatt:6789A'), true);
  assert.equal(sameAccount('hyatt:789A', 'hyatt:6789A'), true, 'a detail page shows fewer characters');
  assert.equal(sameAccount('hyatt:6789A', 'hyatt:4321Z'), false);
  assert.equal(sameAccount('hyatt:6789A', 'marriott:6789A'), false);
  assert.equal(sameAccount('bilt:default', 'bilt:defaul'), false);
  assert.equal(sameAccount(null, 'hyatt:6789A'), false);
  assert.deepEqual(signedInKeys([{ accountKey: 'hyatt:6789A', account: { memberSuffix: '6789A' } }, { accountKey: 'bilt:default', account: {} }]),
    ['hyatt:6789A'], 'only accounts with a member number');
  assert.equal(readExpected(['hyatt:6789A'], null), true, 'a wait for anyone takes any read');
  assert.equal(readExpected(['hyatt:6789A'], 'hyatt:4321Z'), false);
});

test("with two accounts of a site, a card says when the site is signed in as the other one", () => {
  const hyatt = programById('hyatt');
  const a = account('hyatt', { accountKey: 'hyatt:4321Z', account: { memberSuffix: '4321Z' } });
  const b = account('hyatt', { accountKey: 'hyatt:6789A', account: { memberSuffix: '6789A' } });
  const accounts = [a, b, account('marriott', { account: { memberSuffix: '1234' } })];
  const signedInB = { lastResult: 'ok', signedInAccounts: ['hyatt:6789A'] };
  assert.equal(tellsAccountsApart(hyatt, accounts), true);
  assert.equal(tellsAccountsApart(programById('marriott'), accounts), false, 'one Marriott account');
  assert.deepEqual(otherSignedIn(signedInB, [a], accounts), [b]);
  assert.equal(otherSignedIn(signedInB, [b], accounts), null);

  const issue = accountIssue(hyatt, signedInB, [a], accounts);
  assert.deepEqual([issue.result, issue.text, issue.action.label, issue.action.expect],
    ['other-account', '网站当前登录的是尾号 6789A', '切换账户并抓取', 'hyatt:4321Z']);
  assert.match(issue.action.detail, /退出后登录尾号 4321Z/);
  assert.equal(accountIssue(hyatt, signedInB, [b], accounts), null);
  assert.equal(accountIssue(hyatt, { lastResult: 'ok' }, [a], accounts), null, 'nobody known to be signed in');

  // Signed out: the sign-in waits for this card's account.
  const out = accountIssue(hyatt, { lastResult: 'login-needed', signedInAccounts: [] }, [a], accounts);
  assert.deepEqual([out.result, out.action.expect], ['login-needed', 'hyatt:4321Z']);
  // One account stored: the site's issue, for whoever signs in.
  assert.equal(accountIssue(hyatt, { lastResult: 'login-needed' }, [a], [a]).action.expect, undefined);
  assert.equal(accountIssue(hyatt, signedInB, [a], [a]), null);
});

test('Chase: each sign-in is a group of cards, and a group card says which group is signed in', () => {
  const chase = programById('chase');
  const card = (ending, group) => account('chase', { accountKey: `chase:${ending}`, account: { memberSuffix: ending.split('-')[0] }, groupAt: group });
  const g1 = [card('0075', 'g1'), card('1111', 'g1')];
  const g2 = [card('0075-2', 'g2'), card('2222', 'g2'), card('3333', 'g2')];
  const accounts = [...g1, ...g2];
  assert.equal(tellsAccountsApart(chase, g1), false, 'one sign-in');
  assert.equal(tellsAccountsApart(chase, accounts), true);
  assert.equal(sameAccount('chase:0075', 'chase:0075-2'), false, 'the same ending in another sign-in is another card');

  const status = { lastResult: 'ok', signedInAccounts: g2.map((c) => c.accountKey) };
  const issue = accountIssue(chase, status, g1, accounts);
  assert.deepEqual([issue.result, issue.text, issue.action.type, issue.action.expect],
    ['other-account', '网站当前登录的是尾号 2222 等 3 张卡', 'login', 'chase:0075'],
    'each group is named by an ending only it has, not the shared 0075');
  assert.match(issue.action.detail, /登录有尾号 1111 等 2 张卡的账号/);
  assert.equal(accountIssue(chase, status, g2, accounts), null);
  assert.equal(readExpected(['chase:0075-2', 'chase:2222'], 'chase:0075'), false, "g2's cards are not what g1's wait expects");
});
