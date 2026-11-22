import assert from 'node:assert/strict';
import { test } from 'node:test';

import { agoText, nextStep } from '../src/lib/next-step.js';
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

test('a site that needs the user comes first, worst problem first', () => {
  const settings = { syncPrograms: ['hyatt', 'marriott', 'delta'] };
  const accounts = [account('hyatt'), account('marriott'), account('delta')];
  const auto = {
    delta: { lastResult: 'timeout' },
    marriott: { lastResult: 'blocked-by-dialog', lastBlockedPage: 'awards' },
    hyatt: { lastResult: 'login-needed' },
  };
  assert.deepEqual(step({ settings, accounts, auto }), {
    kind: 'attention', text: 'World of Hyatt 需要重新登录',
    action: { type: 'login', programId: 'hyatt', label: '去登录', detail: '打开 hyatt.com，登录后会自动读取。' },
  });
  const dialog = step({ settings, accounts, auto: { ...auto, hyatt: { lastResult: 'ok' } } });
  assert.equal(dialog.text, 'Marriott Bonvoy 有网页弹窗挡住了');
  assert.equal(dialog.action.url, programById('marriott').pages[0].url);
  const timeouts = step({ settings, accounts, auto: { delta: { lastResult: 'timeout' }, hyatt: { lastResult: 'timeout' } } });
  assert.deepEqual([timeouts.text, timeouts.detail, timeouts.action.type], ['2 个网站上次抓取超时', 'World of Hyatt、Delta Air Lines', 'one-click']);
  const signedOut = step({ settings, accounts, auto: { hyatt: { lastResult: 'login-needed' }, marriott: { lastResult: 'login-needed' } } });
  assert.deepEqual([signedOut.text, signedOut.detail, signedOut.action.label, signedOut.action.programId],
    ['2 个网站需要重新登录', 'World of Hyatt、Marriott Bonvoy', '先登录 hyatt.com', 'hyatt'], 'the button says which site it is for');
  assert.notEqual(step({ settings: { syncPrograms: ['marriott'] }, accounts, auto }).text, 'World of Hyatt 需要重新登录',
    'a site the user no longer syncs is not their problem');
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
  assert.deepEqual([stale.kind, stale.text, stale.action.label], ['stale', 'World of Hyatt 45 天没更新', '一键抓取']);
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
