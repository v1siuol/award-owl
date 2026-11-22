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
const dashboard = ({ settings = {}, accounts = [account('hyatt')], auto = {}, granted = ['hyatt', 'marriott', 'delta'] } = {}) => ({
  accounts, auto, grantedPrograms: granted, settings: normalizeSettings({ syncPrograms: ['hyatt'], ...settings }),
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
    result: 'login-needed', short: '未登录', text: '上次抓取时没登录',
    action: { type: 'login', programId: 'hyatt', label: '登录并抓取', detail: '打开 hyatt.com，登录后会自动读取。' },
  });
  assert.equal(siteIssue(programById('chase'), { lastResult: 'login-needed' }).action.type, 'chase-login', 'Chase signs in its own way');
  const dialog = siteIssue(programById('marriott'), auto.marriott);
  assert.deepEqual([dialog.short, dialog.text, dialog.action], ['被弹窗挡住', '上次被网页弹窗挡住了', { type: 'one-click', label: '重新抓取', programIds: ['marriott'] }],
    'the refresh icon tries again; a dialog still there gets its button in the result');
  assert.deepEqual(siteIssue(programById('delta'), auto.delta).action, { type: 'one-click', label: '重新抓取', programIds: ['delta'] },
    'a retry reads that site alone');
  assert.equal(siteIssue(programById('hyatt'), { lastResult: 'ok' }), null);
  assert.equal(siteIssue(programById('hyatt'), undefined), null);
});

test('then a missing permission for automatic refresh, a site never captured, and old data', () => {
  const permission = step({ settings: { autoRefreshDays: 7 }, granted: [] });
  assert.deepEqual([permission.kind, permission.action.type, permission.action.programs.map((p) => p.id)], ['permission', 'grant', ['hyatt']]);
  assert.equal(step({ settings: { autoCapture: false }, granted: [] }, { notifyPromptDone: true }).kind, 'auto-prompt',
    'without automatic refresh, one-click asks for the permission itself');
  assert.equal(step({ granted: [] }).kind, 'permission', 'refresh on visit (on by default) needs it for a captured site');
  assert.equal(step({ settings: { syncPrograms: ['hyatt', 'delta'] }, granted: ['hyatt'] }).kind, 'new-program',
    'a site never captured asks for its permission when it is first captured');

  const added = step({ settings: { syncPrograms: ['hyatt', 'delta'] } });
  assert.deepEqual([added.kind, added.text, added.action.prominent], ['new-program', 'Delta Air Lines 还没抓取', true]);
  assert.equal(step({ settings: { syncPrograms: ['hyatt', 'delta', 'marriott'] } }).text, '2 个网站还没抓取');

  const stale = step({ accounts: [account('hyatt', { stale: true, refreshAge: 45 })] });
  assert.deepEqual([stale.kind, stale.text, stale.action.label], ['stale', 'World of Hyatt 45 天没更新', '全部刷新']);
  assert.equal(step({ accounts: [account('hyatt', { stale: true, refreshAge: null })] }).text, '1 个账户的数据较旧');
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
