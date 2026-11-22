import assert from 'node:assert/strict';
import { test } from 'node:test';

import { balanceChanges, entriesCoverBalance, extraBalances } from '../src/lib/balances.js';
import {
  CAPTURE_TIMEOUT_ERROR, capturedRecord, offPageStep, oneClickTitle, programSummary, runResult, stepTiming, syncDisabled,
  timeoutDetail, timeoutStep, withOpenTabBalance,
} from '../src/lib/capture-policy.js';
import { oneClickStatus } from '../src/lib/one-click-status.js';
import { dialogBlockMessage } from '../src/lib/dialog-block.js';
import {
  PROGRAMS, canSyncProgram, pageTracked, programById, recordHidden, trackerSettings, visibleRecord,
} from '../src/lib/programs.js';

const marriott = programById('marriott');
const united = programById('united');
const MARRIOTT_URL = marriott.pages[0].url;
const usd = (amount) => ({ amount, currency: 'USD' });

const read = (overrides = {}) => ({ html: '<main></main>', url: MARRIOTT_URL, ready: true, opened: [], expandClicks: 0,
  lazyLoaded: false, waitedMs: 5, dataAfterMs: 2, ...overrides });
const parsedRecord = (overrides = {}) => ({
  program: 'marriott', accountKey: 'marriott:1234', account: { memberLast4: '1234', tier: 'Gold Elite' },
  points: { balance: 50000 }, awards: [{ id: 'a' }], sourcePage: 'awards', capturedAt: '2026-11-21T00:00:00.000Z', warnings: [],
  ...overrides,
});
const ok = (overrides) => ({ ok: true, record: parsedRecord(overrides), diagnostics: { lines: 3 } });

test('a parsed account page becomes the record to save', () => {
  const res = capturedRecord({ program: marriott, read: read(), parsed: ok(), source: 'one-click' });
  assert.equal(res.ok, true);
  assert.equal(res.record.captureSource, 'one-click');
  assert.deepEqual(res.blocked, []);
  assert.deepEqual(res.diagnostics, { lines: 3, ready: true, opened: [], expandClicks: 0, lazyLoaded: false, waitedMs: 5, dataAfterMs: 2 });
});

test('a capture is refused off the account pages, while rendering, or for the wrong member', () => {
  const off = read({ url: 'https://www.marriott.com/default.mi' });
  assert.equal(capturedRecord({ program: marriott, read: off, parsed: ok(), source: 'auto-visit' }).reason, 'not-account-page');
  const failed = capturedRecord({ program: marriott, read: off, parsed: { ok: false, error: 'x' }, source: 'auto-visit' });
  assert.equal(failed.reason, 'not-account-page');
  assert.match(failed.error, /一键抓取/);
  assert.equal(capturedRecord({ program: marriott, read: read(), parsed: { ok: false, reason: 'login-needed', error: 'x' }, source: 'one-click' }).reason,
    'login-needed');

  const empty = capturedRecord({ program: marriott, read: read({ ready: false }), parsed: ok({ awards: [] }), source: 'one-click' });
  assert.equal(empty.reason, 'no-data', 'an empty list from a page still rendering never replaces the saved one');

  const balanceOnly = (overrides, expectedMember = '1234') =>
    capturedRecord({ program: marriott, read: read(), parsed: ok(overrides), source: 'one-click', readOnly: true, expectedMember });
  assert.deepEqual([balanceOnly({}).record.sourcePage, balanceOnly({}).record.awards], ['other', []]);
  assert.equal(balanceOnly({}, '9999').reason, 'no-balance');
  assert.equal(balanceOnly({ points: { balance: null } }).reason, 'no-balance');
});

test('a tab sent back to the account page is a note; anywhere else means signing in again', () => {
  const plusPoints = united.pages.find((page) => page.page === 'plus-points');
  assert.deepEqual(offPageStep(plusPoints, united, united.pages[0].url), {
    step: { page: 'plus-points', ok: true, warnings: [plusPoints.returnsToAccount] }, stop: false,
  });
  const travelBank = united.pages.find((page) => page.page === 'travel-bank');
  assert.equal(offPageStep(travelBank, united, united.pages[0].url).stop, true, 'only pages that declare it may come back');
  assert.match(offPageStep(travelBank, united, 'https://www.united.com/en/us/sign-in?next=x').step.error, /重新登录/);
  assert.match(offPageStep(travelBank, united, 'https://www.united.com/en/us/').step.error, /跳转到了其他页面/);
});

test('a balance read from an open tab is credited on the first step', () => {
  const { note, replacesWarning } = marriott.openTabBalance;
  const backup = { ok: true, record: { warnings: [] } };
  const first = { page: 'awards', ok: true, reason: 'blocked-by-dialog', error: dialogBlockMessage(['points-balance']),
    blocked: ['points-balance'], warnings: [replacesWarning, 'other'] };
  const [fixed] = withOpenTabBalance([first], 'awards', backup, marriott);
  assert.deepEqual(fixed.warnings, ['other', note]);
  assert.equal(fixed.reason, null, 'the balance is no longer blocked');

  const failed = { page: 'awards', ok: false, reason: 'no-data', error: '没读到。', warnings: [] };
  const steps = withOpenTabBalance([failed], 'awards', backup, marriott);
  assert.deepEqual(steps.map((step) => [step.ok, step.error]), [[true, null], [false, `没读到。 ${note}`]]);
  assert.equal(withOpenTabBalance([], 'awards', backup, marriott).length, 1);
});

test('a run result, from its steps', () => {
  const step = (ok, reason = null) => ({ page: 'p', ok, reason });
  assert.equal(runResult([step(true), step(true)], false).result, 'ok');
  assert.equal(runResult([step(true), step(false, 'empty')], false).result, 'partial');
  assert.equal(runResult([step(false, 'login-needed')], false).result, 'login-needed');
  assert.equal(runResult([step(false, 'no-data')], false).result, 'login-needed');
  assert.equal(runResult([step(false, 'inject-failed')], false).result, 'failed');
  const blocked = runResult([step(true), step(true, 'blocked-by-dialog')], false);
  assert.deepEqual([blocked.result, blocked.blocker.reason], ['blocked-by-dialog', 'blocked-by-dialog']);
  assert.equal(runResult([step(true, 'blocked-by-dialog')], true).result, 'timeout', 'a timeout wins');
});

test('program summaries for the popup and the notification', () => {
  const res = (result, steps, changes = []) => ({ result, steps, changes });
  const signedOut = programSummary(marriott, res('login-needed', [{ page: 'awards', ok: false, reason: 'login-needed' }]));
  assert.deepEqual([signedOut.ok, signedOut.skipped, signedOut.action.label], [false, true, '登录 marriott.com']);

  const blockedStep = { page: 'awards', ok: true, reason: 'blocked-by-dialog', error: dialogBlockMessage(['awards']) };
  const blocked = programSummary(marriott, res('timeout', [blockedStep], ['积分 +100']));
  assert.equal(blocked.text, `Marriott Bonvoy：${CAPTURE_TIMEOUT_ERROR} · ${blockedStep.error} · 积分 +100`);
  assert.deepEqual(blocked.action, { label: '打开 Marriott Bonvoy 账户页', url: MARRIOTT_URL });

  assert.equal(programSummary(marriott, res('timeout', [{ ok: false }], ['a'])).text, `Marriott Bonvoy：${CAPTURE_TIMEOUT_ERROR}a`);
  assert.equal(programSummary(marriott, res('failed', [{ ok: false, error: 'x' }])).text, 'Marriott Bonvoy：抓取失败：x');
  const partial = programSummary(united, res('partial', [{ ok: true }, { ok: false, reason: 'login-needed' }]));
  assert.deepEqual([partial.ok, partial.text, partial.action.url], [true, 'United MileagePlus：本次无变化', united.openUrl]);
});

test('one-click notification title and the not-selected message', () => {
  const r = (ok, result = 'ok', changes = []) => ({ ok, result, changes });
  assert.equal(oneClickTitle([r(true, 'ok', ['x']), r(false, 'timeout')]), 'AwardOwl：已更新');
  assert.equal(oneClickTitle([r(true), r(false, 'timeout')]), 'AwardOwl：抓取超时');
  assert.equal(oneClickTitle([r(true)]), 'AwardOwl：抓取完成');
  assert.equal(oneClickTitle([r(false, 'failed')]), 'AwardOwl：没抓到');
  assert.match(syncDisabled(united).error, /追踪项/);
  assert.doesNotMatch(syncDisabled(marriott).error, /追踪项/);
});

test('declared balances are listed and diffed without knowing the program', () => {
  const bilt = { program: 'bilt', credits: { biltCash: { balance: usd(212.4), capturedAt: 't' } } };
  assert.deepEqual(extraBalances(bilt).map(({ label, balance }) => [label, balance.amount]), [['Bilt Cash', 212.4]]);
  assert.deepEqual(extraBalances({ program: 'bilt', credits: { biltCash: { balance: null } } }), []);
  assert.deepEqual(extraBalances({ program: 'hyatt' }), []);
  assert.deepEqual(balanceChanges({ program: 'bilt', credits: { biltCash: { balance: usd(200) } } }, bilt), ['Bilt Cash $200.00 → $212.40']);
  assert.deepEqual(balanceChanges(bilt, bilt), []);
  assert.deepEqual(balanceChanges(null, { program: 'alaska', credits: { alaskaWallet: { balance: usd(230) } } }), ['Wallet 余额 $230.00']);

  const plus = (balance) => ({ program: 'united', credits: { plusPoints: { balance } } });
  assert.deepEqual(balanceChanges(plus(40), plus(80)), ['PlusPoints 40 → 80']);
  assert.deepEqual(balanceChanges(null, plus(0)), ['PlusPoints 0'], 'a zero count is a value');

  const bank = (amount, entries) => ({ program: 'united', credits: { travelBank: { balance: usd(amount), entries } } });
  const entry = (amount) => ({ amount, currency: 'USD' });
  assert.equal(entriesCoverBalance(bank(30, [entry(10), entry(20)]).credits.travelBank), true);
  assert.deepEqual(balanceChanges(bank(10, [entry(10)]), bank(30, [entry(10), entry(20)])), [], 'the entry lines say it');
  assert.deepEqual(balanceChanges(bank(10, [entry(10)]), bank(30, [entry(10)])), ['TravelBank 余额 $10.00 → $30.00']);
});

test('trackers: what a program syncs and shows follows the switched-on parts', () => {
  const none = { syncPrograms: ['united', 'hyatt'], unitedTrackers: [] };
  assert.equal(canSyncProgram(none, 'united'), false);
  assert.equal(canSyncProgram(none, 'hyatt'), true);
  assert.equal(recordHidden({ program: 'united' }, none), true);
  assert.equal(recordHidden({ program: 'hyatt' }, none), false);
  const travelBank = united.pages.find((page) => page.tracker === 'travelBank');
  assert.equal(pageTracked(united, travelBank, { unitedTrackers: ['miles'] }), false);
  assert.equal(pageTracked(united, travelBank, {}), true, 'no saved choice tracks everything');
  assert.equal(pageTracked(marriott, marriott.pages[0], none), true);
  const record = { program: 'united', points: { balance: 1 }, credits: { travelBank: {}, plusPoints: {} } };
  assert.deepEqual(visibleRecord(record, { unitedTrackers: ['plusPoints'] }), { program: 'united', credits: { plusPoints: {} } });
  assert.equal(visibleRecord({ program: 'hyatt' }, none).program, 'hyatt');
  assert.deepEqual(Object.keys(trackerSettings({})), ['unitedTrackers']);
});

test('program hooks are declared in the shape shared code expects', () => {
  for (const program of PROGRAMS) {
    for (const spec of program.balances || []) {
      assert.ok(spec.key && spec.label && spec.exportType, `${program.id} balance ${spec.key}`);
    }
    if (program.trackers) {
      const { items, settingKey, active, visible, title } = program.trackers;
      assert.ok(items.length && settingKey && title && typeof active === 'function' && typeof visible === 'function', program.id);
      for (const page of program.pages.filter((p) => p.tracker)) {
        assert.ok(items.some(({ id }) => id === page.tracker), `${program.id} page ${page.page}`);
      }
    } else {
      assert.ok(!program.pages.some((page) => page.tracker), `${program.id} pages name trackers it does not have`);
    }
    if (program.openTabBalance) assert.ok(program.openTabBalance.note && program.readOptions(program.openUrl).pointsBalance, program.id);
  }
});

test('a finished page keeps how long loading and reading took', () => {
  assert.deepEqual(stepTiming({ loadMs: 4200, readMs: 9100 }, { dataAfterMs: 800, waitedMs: 8900, ready: true }),
    { loadMs: 4200, readMs: 9100, dataAfterMs: 800, waitedMs: 8900, ready: true });
  assert.deepEqual(stepTiming({}, undefined), { loadMs: null, readMs: null, dataAfterMs: null, waitedMs: null, ready: null });
});

test('a timeout says where the run stopped', () => {
  assert.equal(timeoutDetail({ phase: 'loading', phaseMs: 48_400, tabStatus: 'loading' }),
    '等标签页加载完成时超时（这一步用了 48 秒，标签页还在加载）');
  assert.equal(timeoutDetail({ phase: 'loading', phaseMs: 3000, tabStatus: 'complete' }), '等标签页加载完成时超时（这一步用了 3 秒）');
  const read = { stage: 'open', startedAt: 1000, stageAt: 5000, dataAt: 2500, signedOut: false };
  assert.equal(timeoutDetail({ phase: 'reading', phaseMs: 30_000, tabStatus: 'complete', read }),
    '读取页面时超时（这一步用了 30 秒，停在「点开面板」，账户数据在读取开始后 2 秒出现）');
  assert.equal(timeoutDetail({ phase: 'reading', phaseMs: 20_000, read: { ...read, stage: 'ready', dataAt: null } }),
    '读取页面时超时（这一步用了 20 秒，停在「等账户数据出现」，账户数据还没出现）');
  assert.equal(timeoutDetail({ phase: 'reading', phaseMs: 5000, read: { ...read, stage: 'ready', signedOut: true } }),
    '读取页面时超时（这一步用了 5 秒，停在「等账户数据出现」，页面出现了登录框）');
  assert.equal(timeoutDetail({ phase: 'reading', phaseMs: 5000, tabStatus: 'loading', read: null }),
    '读取页面时超时（这一步用了 5 秒，读取脚本没有开始运行）');
  assert.equal(timeoutDetail({ phase: null, phaseMs: null }), '准备时超时');

  const step = timeoutStep('overview', { phase: 'loading', phaseMs: 48_000, tabStatus: 'loading' });
  assert.deepEqual([step.reason, step.error, step.diagnostics.tabStatus], ['timeout', CAPTURE_TIMEOUT_ERROR, 'loading']);
  const status = oneClickStatus({ ok: false, results: [{ programId: 'delta', programName: 'Delta Air Lines', ok: false, result: 'timeout',
    text: `Delta Air Lines：${CAPTURE_TIMEOUT_ERROR}`, changes: [], steps: [step] }] });
  assert.ok(status.details.includes(`　My SkyMiles：${step.detail}`), 'the popup names the page and where it stopped');
});
