import assert from 'node:assert/strict';
import { test } from 'node:test';

import { balanceChanges, entriesCoverBalance, extraBalances } from '../src/lib/balances.js';
import {
  awardsApplied, isSignInUrl, leftForSignIn, listsAwards, recordFound, CAPTURE_TIMEOUT_ERROR, capturedRecord, offPageStep, oneClickTitle, programSummary, runResult, stepTiming, syncDisabled,
  timeoutDetail, timeoutStep, withOpenTabBalance,
} from '../src/lib/capture-policy.js';
import { oneClickStatus } from '../src/lib/one-click-status.js';
import { dialogBlockMessage } from '../src/lib/dialog-block.js';
import {
  PROGRAMS, programById,
} from '../src/lib/programs.js';

const marriott = programById('marriott');
const united = programById('united');
const MARRIOTT_URL = marriott.pages[0].url;
const usd = (amount) => ({ amount, currency: 'USD' });

const read = (overrides = {}) => ({ html: '<main></main>', url: MARRIOTT_URL, ready: true, opened: [], expandClicks: 0,
  lazyLoaded: false, waitedMs: 5, dataAfterMs: 2, ...overrides });
const parsedRecord = (overrides = {}) => ({
  program: 'marriott', accountKey: 'marriott:1234', account: { memberSuffix: '1234', tier: 'Gold Elite' },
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
  assert.match(failed.error, /刷新图标/);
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
  // For the debug log, the kind of page only.
  const landed = (url) => offPageStep(travelBank, united, url).step.landed;
  assert.deepEqual(['https://www.united.com/en/us/sign-in?next=x', 'https://www.united.com/en/us/', 'https://login.example.com/x', ''].map(landed),
    ['sign-in', 'same-site', 'other-site', 'hidden']);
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
  assert.deepEqual([signedOut.ok, signedOut.skipped, signedOut.action], [false, true,
    { type: 'login', programId: 'marriott', label: '登录 marriott.com', detail: '打开 marriott.com，登录后会自动读取。' }]);

  const blockedStep = { page: 'awards', ok: true, reason: 'blocked-by-dialog', error: dialogBlockMessage(['awards']) };
  const blocked = programSummary(marriott, res('timeout', [blockedStep], ['积分 +100']));
  assert.equal(blocked.text, `Marriott Bonvoy：${CAPTURE_TIMEOUT_ERROR} · ${blockedStep.error} · 积分 +100`);
  assert.deepEqual(blocked.action, { label: '打开 Marriott Bonvoy 账户页', url: MARRIOTT_URL });

  assert.equal(programSummary(marriott, res('timeout', [{ ok: false }], ['a'])).text, `Marriott Bonvoy：${CAPTURE_TIMEOUT_ERROR}a`);
  assert.equal(programSummary(marriott, res('failed', [{ ok: false, error: 'x' }])).text, 'Marriott Bonvoy：抓取失败：x');
  const partial = programSummary(united, res('partial', [{ ok: true }, { ok: false, reason: 'login-needed' }]));
  assert.deepEqual([partial.ok, partial.text, partial.action.type, partial.action.programId], [true, 'United MileagePlus：本次无变化', 'login', 'united']);
});

test('one-click notification title and the not-selected message', () => {
  const r = (ok, result = 'ok', changes = []) => ({ ok, result, changes });
  assert.equal(oneClickTitle([r(true, 'ok', ['x']), r(false, 'timeout')]), 'AwardOwl：已更新');
  assert.equal(oneClickTitle([r(true), r(false, 'timeout')]), 'AwardOwl：抓取超时');
  assert.equal(oneClickTitle([r(true)]), 'AwardOwl：抓取完成');
  assert.equal(oneClickTitle([r(false, 'failed')]), 'AwardOwl：没抓到');
  assert.equal(syncDisabled(marriott).error, '请先选择同步 Marriott Bonvoy。');
});

test('the completed capture status hides disabled programs and their login actions', () => {
  const results = [
    { programId: 'chase', ok: false, skipped: true, result: 'login-needed', text: 'Chase 登录', action: { type: 'chase-login' } },
    { programId: 'hyatt', ok: true, result: 'ok', text: 'Hyatt 本次无变化', changes: [] },
  ];
  const response = { results, ok: true };
  const visible = oneClickStatus(response, { syncPrograms: ['hyatt'] });
  assert.equal(visible.text, '本次无变化');
  assert.deepEqual(visible.details, ['Hyatt 本次无变化']);
  assert.deepEqual(visible.actions, []);
  assert.equal(oneClickStatus(response, { syncPrograms: [] }), null);
  assert.equal(oneClickStatus(response, { syncPrograms: ['chase', 'hyatt'] }).actions[0].type, 'chase-login');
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

test('program hooks are declared in the shape shared code expects', () => {
  for (const program of PROGRAMS) {
    for (const spec of program.balances || []) {
      assert.ok(spec.key && spec.label && spec.exportType, `${program.id} balance ${spec.key}`);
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

test('an award list a passive read saw only in part keeps the stored list, without blaming the site', () => {
  const program = programById('hyatt');
  const url = 'https://www.hyatt.com/profile/en-US/awards';
  const parsed = { ok: true, record: { program: 'hyatt', sourcePage: 'awards', awards: [{ id: 'a' }], points: { balance: 5 }, account: {} } };
  const read = { url, ready: true, partial: ['awards'] };
  const result = capturedRecord({ program, read, parsed, source: 'auto-visit' });
  assert.deepEqual([result.ok, result.record.sourcePage, result.record.awards, result.partial, result.blocked],
    [true, 'overview', [], ['awards'], []]);
  assert.equal(result.record.points.balance, 5, 'what was read outside the list is kept');
});

test('which pages decide the stored award list, and what the debug log says a read did to it', () => {
  const hyatt = programById('hyatt');
  assert.equal(listsAwards(hyatt, 'https://www.hyatt.com/profile/en-US/awards'), true);
  assert.equal(listsAwards(hyatt, 'https://www.hyatt.com/profile/en-US/account-activity'), false);
  assert.equal(listsAwards(programById('hilton'), 'https://www.hilton.com/en/hilton-honors/guest/my-account/'), true, 'one page shows it all');
  assert.equal(listsAwards(programById('ihg'), programById('ihg').pages[0].url), false, 'IHG lists them on Free Nights');
  assert.equal(listsAwards(programById('ihg'), programById('ihg').pages[1].url), true);
  assert.equal(listsAwards(united, united.openUrl), false, 'United keeps no award list');

  const saved = { before: { awards: [{}, {}] }, after: { awards: [{}, {}] } };
  const applied = (outcome, after = saved) => awardsApplied({ program: hyatt, source: 'auto-visit', outcome, incoming: 1, saved: after });
  const record = (sourcePage, awards = []) => ({ sourcePage, awards });
  assert.deepEqual(applied({ record: record('awards', [{}]) }, { before: saved.before, after: { awards: [{}] } }),
    { program: 'hyatt', source: 'auto-visit', action: 'replace', reason: 'current-list', incoming: 1, before: 2, after: 1 });
  assert.equal(applied({ record: record('awards') }).reason, 'confirmed-empty');
  assert.equal(applied({ record: record('overview'), blocked: ['awards'] }).reason, 'blocked-by-dialog');
  assert.equal(applied({ record: record('overview'), partial: ['awards'] }).reason, 'partial');
  assert.equal(applied({ record: record('overview') }).reason, 'incomplete');
});

test('what a parsed record holds, as codes for the debug log', () => {
  assert.deepEqual(recordFound(null), []);
  assert.deepEqual(recordFound({ account: { memberSuffix: '1234', tier: null }, points: { balance: 0, expiresAt: null }, sourcePage: 'overview' }),
    ['member', 'balance']);
  assert.deepEqual(recordFound({
    account: { memberSuffix: '1', tier: 'Gold' }, points: { balance: 5, expiresAt: '2027-01-01', lastActivity: '2025-01-01' },
    tierProgress: { nights: 3 }, sourcePage: 'awards', credits: { travelBank: {} },
  }), ['member', 'tier', 'balance', 'expiry', 'activity', 'progress', 'awards', 'credits']);
});

test('sites skipped as signed out share one line and one row of short buttons; only names are bold', () => {
  const skipped = (id) => programSummary(programById(id), { result: 'login-needed', steps: [{ page: 'overview', ok: false, reason: 'login-needed' }], changes: [] });
  const bilt = { programId: 'bilt', programName: 'Bilt Rewards', ok: true, result: 'ok', text: 'Bilt Rewards：积分 +10 · Bilt Cash $1.00',
    changes: ['积分 +10', 'Bilt Cash $1.00'], steps: [{ page: 'wallet', ok: true }] };
  const one = { programId: 'delta', programName: 'Delta Air Lines', ok: true, result: 'ok', text: 'Delta Air Lines：里程 +5', changes: ['里程 +5'], steps: [] };
  const status = oneClickStatus({ ok: true, results: [skipped('hyatt'), skipped('marriott'), bilt, one, skipped('chase')] });
  assert.equal(status.text, '已更新，已跳过 3 个网站');
  assert.equal(oneClickStatus({ ok: true, results: [bilt, skipped('hyatt')] }).text, '已更新，已跳过 World of Hyatt');
  assert.equal(oneClickStatus({ ok: false, results: [skipped('bilt'), skipped('hyatt')] }).text, '本次跳过 2 个网站');
  assert.deepEqual(status.details, [
    { name: 'Bilt Rewards', items: ['积分 +10', 'Bilt Cash $1.00'], open: true },
    { name: 'Delta Air Lines', text: '里程 +5' },
    { name: '没登录', text: 'World of Hyatt、Marriott Bonvoy、Chase Ultimate Rewards' },
  ]);
  assert.deepEqual(status.actions.map(({ type, label }) => [type, label]),
    [['login', 'hyatt.com'], ['login', 'marriott.com'], ['chase-login', 'chase.com']], 'Chase looks like the others');
  assert.deepEqual(status.actions.map(({ detail }) => detail).filter(Boolean), ['点网站去登录，登录后会自动读取：'], 'said once');
});

test('a sign-in page by its address, and a tab on its way there', () => {
  for (const url of ['https://www.hyatt.com/en-US/member/sign-in', 'https://www.marriott.com/signIn.mi',
    'https://www.hilton.com/en/auth2/guest/login/', 'https://www.united.com/en/us/united-mileageplus-signin/',
    'https://www.ihg.com/rewardsclub/us/en/sign-in/?fwdest=x']) assert.equal(isSignInUrl(url), true, url);
  for (const url of ['https://www.hilton.com/en/hilton-honors/guest/my-account/', 'https://www.hyatt.com/?next=/sign-in',
    'https://www.aa.com/aadvantage-program/profile/account-summary', 'https://www.example.com/logins-and-more', 'not a url', undefined]) {
    assert.equal(isSignInUrl(url), false, String(url));
  }
  assert.equal(leftForSignIn({ status: 'loading', url: 'https://www.hilton.com/en/hilton-honors/guest/my-account/',
    pendingUrl: 'https://www.hilton.com/en/auth2/guest/login/' }), true, 'heading there is enough');
  assert.equal(leftForSignIn({ status: 'loading' }), false, 'a host AwardOwl may not see may be a single sign-on hop');
});

test("each site's changes fold into one line; the site just read after a sign-in stays unfolded", () => {
  const read = (programId, programName, n) => ({ programId, programName, ok: true, result: 'ok', steps: [],
    changes: Array.from({ length: n }, (_, i) => `变化 ${i + 1}`), text: `${programName}：…` });
  const results = [read('hilton', 'Hilton Honors', 6), read('marriott', 'Marriott Bonvoy', 6), read('hyatt', 'World of Hyatt', 3)];
  const status = oneClickStatus({ ok: true, results, resumedLogin: 'Hilton Honors', resumedProgramId: 'hilton' });
  assert.deepEqual(status.details.map(({ name, open }) => [name, open]),
    [['Hilton Honors', true], ['Marriott Bonvoy', false], ['World of Hyatt', false]]);
  assert.deepEqual(oneClickStatus({ ok: true, results }).details.map(({ open }) => open), [false, false, false],
    'a run of several sites folds them all');
});
