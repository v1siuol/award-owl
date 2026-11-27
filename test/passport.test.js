import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chartMetrics, chartRange, spansIn, statusYears } from '../src/lib/passport.js';
import { metricShown } from '../src/lib/sections.js';
import { isBaseTier } from '../src/lib/tiers.js';

const at = (date) => `${date}T12:00:00.000Z`;
const span = (v, from, to = from, year) => ({ v, ...(year && { year }), from: at(from), to: at(to) });

test('base membership is not a status the passport lists', () => {
  assert.equal(isBaseTier('hyatt', 'Member'), true);
  assert.equal(isBaseTier('delta', 'SkyMiles Member'), true);
  assert.equal(isBaseTier('bilt', 'Blue'), true, 'Bilt\'s base tier has a colour of its own');
  assert.equal(isBaseTier('hyatt', 'Explorist'), false);
  assert.equal(isBaseTier('united', 'Premier Gold'), false);
  assert.equal(isBaseTier('hyatt', null), true);
});

test('the years of a status: each year with the tiers seen in it, latest year first', () => {
  assert.deepEqual(statusYears('hyatt', [
    span('Member', '2024-03-01', '2024-12-01'),
    span('Discoverist', '2024-12-15', '2025-06-01'),
    span('Explorist', '2025-09-01', '2026-02-01'),
  ]), [
    { year: 2026, tiers: ['Explorist'] },
    { year: 2025, tiers: ['Discoverist', 'Explorist'] },
    { year: 2024, tiers: ['Discoverist'] },
  ]);
  assert.deepEqual(statusYears('hyatt', [span('Member', '2026-01-01')]), []);
  assert.deepEqual(statusYears('hyatt', undefined), []);
});

const record = (overrides = {}) => ({ program: 'united', accountKey: 'united:12345', ...overrides });
const account = {
  tier: [span('Premier Gold', '2026-01-01')],
  pqp: [span(4000, '2026-01-01', '2026-01-01', 2026)],
  points: [span(42750, '2026-01-01')],
  'credit:travelBank': [span(1022.45, '2026-01-01')],
  'credit:travelCredits': [span(75, '2026-01-01')],
  pqf: [],
};

test('the numbers to chart: the balance first, parts turned off and the tier left out', () => {
  const metrics = chartMetrics(record(), account);
  assert.deepEqual(metrics.map(({ metric }) => metric), ['points', 'pqp', 'credit:travelBank', 'credit:travelCredits']);
  assert.deepEqual(metrics.map(({ hidden }) => hidden), [true, false, true, true], 'hide numbers hides balances, not progress counts');
  assert.equal(metrics[2].money, true);
  assert.equal(metrics[2].label, 'TravelBank 总余额');
  assert.deepEqual(chartMetrics(record({ hidden: ['points', 'progress', 'travelBank'] }), account).map(({ metric }) => metric),
    ['credit:travelCredits']);
  assert.deepEqual(chartMetrics(record({ hidden: ['awards'] }), account).map(({ metric }) => metric), ['points', 'pqp', 'credit:travelBank'],
    'a credit with no balance of its own goes with the award list');
  assert.equal(metricShown(record({ hidden: ['progress'] }), 'tier'), true);
  assert.deepEqual(chartMetrics(record(), undefined), []);
});

test('a chart\'s range: back from today, everything read, or the user\'s own dates', () => {
  const series = { a: { points: [span(1, '2025-02-03')] }, b: { tier: [span('Gold', '2024-07-08')] } };
  assert.deepEqual(chartRange('3m', '2026-11-26'), { from: '2026-08-26', to: '2026-11-26' });
  assert.deepEqual(chartRange('1y', '2026-11-26'), { from: '2025-11-26', to: '2026-11-26' });
  assert.deepEqual(chartRange('all', '2026-11-26', series), { from: '2024-07-08', to: '2026-11-26' });
  assert.deepEqual(chartRange('all', '2026-11-26', {}), { from: '2026-11-26', to: '2026-11-26' });
  assert.deepEqual(chartRange('custom', '2026-11-26', series, { from: '2026-05-01', to: '2026-01-01' }), { from: '2026-01-01', to: '2026-05-01' });
  const spans = [span(1, '2026-01-01', '2026-02-01'), span(2, '2026-03-01', '2026-06-01'), span(3, '2026-09-01')];
  assert.deepEqual(spansIn(spans, { from: '2026-02-01', to: '2026-04-01' }), spans.slice(0, 2), 'a span with any day in the range');
});
