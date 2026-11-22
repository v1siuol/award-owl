import assert from 'node:assert/strict';
import { test } from 'node:test';

import { blockedFields, dialogBlockMessage, stepSummary, unblockStep, withoutBlockedAwards } from '../src/lib/dialog-block.js';
import { PROGRAMS } from '../src/lib/programs.js';
import { applyCapture } from '../src/lib/store.js';

const award = (id, expiresAt) => ({ id, type: 'free-night', label: 'Free Night Award', category: null, expiresAt, expiresText: null, details: [] });
const record = (overrides = {}) => ({
  program: 'marriott',
  programName: 'Marriott Bonvoy',
  accountKey: 'marriott:1234',
  account: { memberSuffix: '1234', tier: 'Gold Elite', status: null },
  points: { balance: 52000, lastActivity: '2026-10-01', expiresAt: null, expiresInferred: false },
  awards: [],
  sourcePage: 'awards',
  url: 'https://www.marriott.com/loyalty/myAccount/default.mi',
  capturedAt: '2026-11-20T12:00:00.000Z',
  warnings: [],
  ...overrides,
});
const parsedOk = (overrides) => ({ ok: true, record: record(overrides) });

test('dialog block message names every blocked part', () => {
  assert.equal(dialogBlockMessage(['awards']), '网页弹窗挡住了券或额度列表的读取。已有的数据已保留。');
  assert.equal(dialogBlockMessage(['points-balance', 'activity']), '网页弹窗挡住了积分余额、账户活动的读取。已有的数据已保留。');
});

test('blocked fields only count on a signed-in account page', () => {
  const all = ['awards', 'points-balance', 'activity', 'tier-progress'];
  assert.deepEqual(blockedFields(all, { ok: false, reason: 'no-data' }, false), [], 'not an account page');
  assert.deepEqual(blockedFields(all, { ok: false, reason: 'login-needed' }, true), [], 'the sign-in prompt is the real problem');
  assert.deepEqual(blockedFields(undefined, parsedOk(), true), [], 'nothing reported');
  assert.deepEqual(blockedFields([...all, 'unknown'], { ok: false, reason: 'no-data' }, true), all,
    'a failed parse keeps every known field');
});

test('a blocked field the parse still filled is not reported', () => {
  const all = ['awards', 'points-balance', 'activity', 'tier-progress'];
  assert.deepEqual(blockedFields(all, parsedOk({ tierProgress: { nights: 20 } }), true), ['awards'],
    'balance, activity and tier progress were read; a list can be partial, so awards stays blocked');
  assert.deepEqual(
    blockedFields(all, parsedOk({ points: { balance: null, lastActivity: null } }), true),
    all,
  );
});

test('a blocked award list keeps the stored awards and updates the rest', () => {
  const before = applyCapture({}, [], record({ awards: [award('a', '2027-01-10'), award('b', '2027-03-01')] }));
  const partial = record({
    points: { balance: 61000, lastActivity: '2026-11-15', expiresAt: null, expiresInferred: false },
    awards: [award('a', '2027-01-10')],
    noAwards: true,
    capturedAt: '2026-11-21T12:00:00.000Z',
  });
  const stripped = withoutBlockedAwards(partial, ['awards']);
  assert.equal(stripped.sourcePage, 'overview');
  assert.deepEqual(stripped.awards, []);
  assert.equal(stripped.noAwards, false);
  assert.deepEqual(partial.awards.map((a) => a.id), ['a'], 'the input record is not changed');

  const after = applyCapture(before.records, before.history, stripped).records['marriott:1234'];
  assert.deepEqual(after.awards.map((a) => a.id), ['a', 'b']);
  assert.equal(after.awardsCapturedAt, '2026-11-20T12:00:00.000Z');
  assert.equal(after.points.balance, 61000);

  assert.equal(withoutBlockedAwards(partial, ['points-balance']), partial, 'other blocks leave the list alone');
  assert.equal(withoutBlockedAwards(record({ sourcePage: 'wallet' }), ['awards']).sourcePage, 'wallet');
});

test('step summary reports a dialog block over the parse result', () => {
  assert.deepEqual(stepSummary('awards', { ok: true, blocked: ['awards'], record: { warnings: ['w'] } }), {
    page: 'awards',
    ok: true,
    reason: 'blocked-by-dialog',
    error: dialogBlockMessage(['awards']),
    blocked: ['awards'],
    warnings: ['w'],
  });
  assert.deepEqual(stepSummary('overview', { ok: false, reason: 'no-data', error: 'x', blocked: [] }), {
    page: 'overview', ok: false, reason: 'no-data', error: 'x', warnings: [],
  });
});

test('a block filled from another source is cleared', () => {
  const step = stepSummary('awards', { ok: true, blocked: ['points-balance'], record: { warnings: [] } });
  const cleared = unblockStep(step, 'points-balance');
  assert.equal(cleared.reason, null);
  assert.equal(cleared.error, null);
  assert.equal(cleared.blocked, undefined);

  const both = stepSummary('awards', { ok: true, blocked: ['awards', 'points-balance'], record: { warnings: [] } });
  const left = unblockStep(both, 'points-balance');
  assert.deepEqual(left.blocked, ['awards']);
  assert.equal(left.reason, 'blocked-by-dialog');
  assert.equal(left.error, dialogBlockMessage(['awards']));
  assert.equal(unblockStep(left, 'activity'), left);
});

test('read options tag the controls a dialog can block', () => {
  const options = (programId, page) => {
    const program = PROGRAMS.find(({ id }) => id === programId);
    return program.readOptions(program.pages.find((p) => p.page === page).url);
  };

  const marriott = options('marriott', 'awards');
  assert.equal(marriott.close, undefined, 'no page-wide close selector');
  assert.deepEqual(marriott.open.map(({ field, close, requireVisible }) => ({ field, close, requireVisible })),
    [{ field: 'awards', close: '.popup-close', requireVisible: true }]);

  assert.equal(options('hilton', 'overview').open.find(({ waitFor }) => waitFor?.includes('dialog')).field, 'awards');
  assert.equal(options('delta', 'overview').open[0].field, 'tier-progress');
  assert.equal(options('hyatt', 'awards').expandField, 'awards');
  assert.equal(options('hyatt', 'activity').expandField, 'activity');
  assert.equal(options('alaska', 'awards').expandField, 'awards');
});
