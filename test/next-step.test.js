import assert from 'node:assert/strict';
import { test } from 'node:test';

import { agoText, nextStep, siteIssue } from '../src/lib/next-step.js';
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
  assert.equal(siteIssue(programById('chase'), { lastResult: 'login-needed' }).action.type, 'chase-login', 'Chase signs in its own way');
  const dialog = siteIssue(programById('marriott'), auto.marriott);
  assert.deepEqual(dialog, { result: 'blocked-by-dialog', text: '上次被网页弹窗挡住了' },
    'no action: the refresh icon tries again, and a dialog still there gets its button in the result');
  assert.equal(siteIssue(programById('delta'), auto.delta).action, undefined, 'a timeout is tried again the same way');
  assert.equal(siteIssue(programById('hyatt'), { lastResult: 'ok' }), null);
  assert.equal(siteIssue(programById('hyatt'), undefined), null);
  assert.equal(siteIssue(programById('hyatt'), { lastResult: 'login-needed', loginFailures: 2 }).text,
    '上次抓取时没登录。定时刷新已暂停，登录后自动恢复', 'a paused schedule is said on the card');
  assert.equal(siteIssue(programById('delta'), { lastResult: 'timeout', lastTimeout: { page: 'overview', detail: '等标签页加载完成时超时' } }).text,
    '上次抓取超时（My SkyMiles：等标签页加载完成时超时）', 'and where a run timed out');
});

test('then a missing permission for automatic refresh, a site never captured, and old data', () => {
  const permission = step({ settings: { autoRefreshDays: 7 }, granted: [] });
  assert.deepEqual([permission.kind, permission.action.type, permission.action.programs.map((p) => p.id)], ['permission', 'grant', ['hyatt']]);
  assert.equal(step({ settings: { autoCapture: false }, granted: [] }, { notifyPromptDone: true }).kind, 'auto-prompt',
    'without automatic refresh, one-click asks for the permission itself');
  assert.equal(step({ granted: [] }).kind, 'permission', 'refresh on visit (on by default) needs it for a captured site');
  assert.notEqual(step({ granted: [], revoked: ['hyatt'] }).kind, 'permission', 'not for a permission the user took back');
  assert.equal(step({ settings: { syncPrograms: ['hyatt', 'delta'] }, granted: ['hyatt'] }).kind, 'new-program',
    'a site never captured asks for its permission when it is first captured');

  const added = step({ settings: { syncPrograms: ['hyatt', 'delta'] } });
  assert.deepEqual([added.kind, added.text, added.action.prominent], ['new-program', 'Delta Air Lines 还没抓取', true]);
  assert.equal(step({ settings: { syncPrograms: ['hyatt', 'delta', 'marriott'] } }).text, '2 个网站还没抓取');

  const stale = step({ accounts: [account('hyatt', { stale: true, refreshAge: 45 })] });
  assert.deepEqual([stale.kind, stale.text, stale.action.label, stale.reason, stale.programs],
    ['stale', 'World of Hyatt 45 天没更新', '全部刷新', 'old', ['hyatt']]);
});

test('stale names the sites, and says when their award page was never read', () => {
  const settings = { syncPrograms: ['hyatt', 'marriott', 'delta'] };
  // Read only on a visit to the overview: refreshAge is null (no awardsCapturedAt).
  const unread = step({ accounts: [account('hyatt', { stale: true, refreshAge: null })] });
  assert.deepEqual([unread.text, unread.reason, unread.programs], ['World of Hyatt 还没读到券', 'no-awards', ['hyatt']]);
  assert.match(unread.detail, /券页还没读成功/);

  const two = step({ settings, accounts: [account('hyatt', { stale: true, refreshAge: null }), account('marriott', { stale: true, refreshAge: 40 }), account('delta')] });
  assert.deepEqual([two.text, two.reason, two.detail], ['World of Hyatt、Marriott Bonvoy 需要刷新', 'mixed', undefined]);

  const three = step({ settings, accounts: ['hyatt', 'marriott', 'delta'].map((p) => account(p, { stale: true, refreshAge: 40 })) });
  assert.deepEqual([three.text, three.reason], ['3 个账户需要刷新', 'old']);
});

test('after the first capture the question about notifications, once', () => {
  assert.deepEqual(step({}), { kind: 'notify-prompt', text: '需要到期提醒通知吗？', detail: '券、积分快到期或数据该刷新时，用系统通知提醒你' });
  assert.equal(step({ settings: { notifications: false } }).kind, 'auto-prompt', 'notifications turned off in settings answer it');
  assert.equal(step({ accounts: [account('hyatt', { stale: true, refreshAge: 45 })] }).kind, 'stale', 'a problem comes first');
});

test('then the offer of automatic refresh, once; then nothing', () => {
  const done = { notifyPromptDone: true };
  assert.equal(step({}, done).kind, 'auto-prompt');
  assert.equal(step({}, { ...done, autoPromptDone: true }), null, 'each card says when it was read');
  const auto = step({ settings: { autoRefreshDays: 7 }, auto: { hyatt: { lastSuccessAt: hoursAgo(0.25), lastResult: 'ok' } } }, done);
  assert.equal(auto, null, 'the scheduled refresh being on is a setting, not a status');
});
