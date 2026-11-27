import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readMetrics, withoutSpan } from '../src/lib/series.js';
import { applyCapture } from '../src/lib/store.js';

const at = (day) => `2026-11-${String(day).padStart(2, '0')}T12:00:00.000Z`;
const KEY = 'hyatt:789A';

function record(day, overrides = {}) {
  return {
    program: 'hyatt', programName: 'World of Hyatt', accountKey: KEY,
    account: { memberSuffix: '789A', tier: 'Discoverist', status: null },
    points: { balance: 381, lastActivity: null, expiresAt: null, expiresInferred: false },
    awards: [], sourcePage: 'overview', capturedAt: at(day), warnings: [],
    ...overrides,
  };
}

const reads = (...records) => records.reduce((state, read) => applyCapture(state.records, state.series, read), { records: {}, series: {} });

test('a read writes what it showed: points, tier, progress counts with their year and credit balances', () => {
  assert.deepEqual(readMetrics(record(20, {
    tierProgress: { year: 2026, nights: 12, basePoints: 0, capturedAt: at(20) },
    premierProgress: { year: 2026, pqp: 4000, pqf: null },
    credits: { travelBank: { balance: { amount: 25.5, currency: 'USD' } }, plusPoints: { balance: 40 }, travelCredits: { entries: [] } },
  })), [
    { metric: 'points', v: 381 },
    { metric: 'tier', v: 'Discoverist' },
    { metric: 'nights', v: 12, year: 2026 },
    { metric: 'basePoints', v: 0, year: 2026 },
    { metric: 'pqp', v: 4000, year: 2026 },
    { metric: 'credit:travelBank', v: 25.5 },
    { metric: 'credit:plusPoints', v: 40 },
  ]);
  assert.deepEqual(readMetrics(record(20, { account: { memberSuffix: '789A', tier: null }, points: { balance: null } })), []);
});

test('reads showing the same value grow one span; a new value or year starts the next', () => {
  const progress = (year, nights) => ({ tierProgress: { year, nights } });
  const { series } = reads(
    record(20, progress(2026, 12)),
    record(21, progress(2026, 12)),
    record(22, { ...progress(2026, 14), points: { balance: 500 } }),
    record(23, { ...progress(2027, 14), points: { balance: 500 } }),
  );
  assert.deepEqual(series[KEY].points, [{ v: 381, from: at(20), to: at(21) }, { v: 500, from: at(22), to: at(23) }]);
  assert.deepEqual(series[KEY].tier, [{ v: 'Discoverist', from: at(20), to: at(23) }]);
  assert.deepEqual(series[KEY].nights, [
    { v: 12, year: 2026, from: at(20), to: at(21) },
    { v: 14, year: 2026, from: at(22), to: at(22) },
    { v: 14, year: 2027, from: at(23), to: at(23) },
  ], 'the same count in a new qualifying year is a span of its own');
});

test('only what this read showed is written, never a value the record kept', () => {
  const { series, records } = reads(record(20), record(25, { sourcePage: 'activity', points: { balance: null }, account: { memberSuffix: '789A', tier: null } }));
  assert.equal(records[KEY].points.balance, 381, 'the record keeps the balance');
  assert.deepEqual(series[KEY].points, [{ v: 381, from: at(20), to: at(20) }], 'the series does not stretch it over a read that did not show it');
});

test('a 0 waiting for a second read is left out, and the confirming read starts the 0 when it was first read', () => {
  const zero = { points: { balance: 0 } };
  const waiting = reads(record(20), record(21, zero));
  assert.deepEqual(waiting.series[KEY].points, [{ v: 381, from: at(20), to: at(20) }]);
  const confirmed = applyCapture(waiting.records, waiting.series, record(23, zero));
  assert.deepEqual(confirmed.series[KEY].points, [{ v: 381, from: at(20), to: at(20) }, { v: 0, from: at(21), to: at(23) }]);
});

test('the history follows the account adopted from a read without a member number', () => {
  const noMember = record(20, { accountKey: 'hyatt:default', account: { memberSuffix: null, tier: 'Discoverist' } });
  const { series } = reads(noMember, record(21));
  assert.deepEqual(Object.keys(series), [KEY]);
  assert.deepEqual(series[KEY].points, [{ v: 381, from: at(20), to: at(21) }]);
});

test('a run whose first page went under the shorter ending puts that account\'s history back', () => {
  const earlier = reads(record(10, { points: { balance: 100 } }));
  const first = applyCapture(earlier.records, earlier.series, record(20));
  const whole = record(20, { accountKey: 'hyatt:5789A', account: { memberSuffix: '5789A', tier: 'Discoverist' }, points: { balance: null }, sourcePage: 'awards' });
  const { series } = applyCapture(first.records, first.series, whole, { record: record(20), saved: first.saved });
  assert.deepEqual(series[KEY], earlier.series[KEY], 'what the run wrote under the shorter ending is taken back');
  assert.deepEqual(series['hyatt:5789A'].points, [{ v: 381, from: at(20), to: at(20) }], 'and written to the account it turned out to be');
});

test('deleting a misread span joins the spans either side that show the same value', () => {
  const spans = [{ v: 381, from: at(20), to: at(21) }, { v: 0, from: at(22), to: at(22) }, { v: 381, from: at(23), to: at(24) }];
  assert.deepEqual(withoutSpan({ points: spans }, 'points', at(22)), { points: [{ v: 381, from: at(20), to: at(24) }] });
  const different = [spans[0], spans[1], { v: 400, from: at(23), to: at(24) }];
  assert.deepEqual(withoutSpan({ points: different }, 'points', at(22)).points, [spans[0], different[2]]);
  assert.deepEqual(withoutSpan({ points: [spans[1]], tier: [] }, 'points', at(22)), { tier: [] }, 'the last span takes the metric with it');
  const account = { points: spans };
  assert.equal(withoutSpan(account, 'points', at(30)), account, 'no such span: nothing changes');
});
