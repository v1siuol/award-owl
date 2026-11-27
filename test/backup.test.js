import assert from 'node:assert/strict';
import { test } from 'node:test';

import { popupPrefs, readBackup, restoredState, toBackup } from '../src/lib/backup.js';
import { mergedAccount } from '../src/lib/series.js';

const at = (day) => `2026-11-${String(day).padStart(2, '0')}T12:00:00.000Z`;
const record = (key, day, balance = 381) => ({ program: 'hyatt', accountKey: key, account: { memberSuffix: key.split(':')[1] },
  points: { balance }, awards: [], capturedAt: at(day) });
const span = (v, from, to = from) => ({ v, from: at(from), to: at(to) });

const state = {
  records: { 'hyatt:789A': record('hyatt:789A', 20) },
  series: { 'hyatt:789A': { points: [span(381, 10, 20)] } },
  settings: { reminderDays: [30], staleDays: 10 },
  notified: { 'hyatt:789A|points|30': at(15) },
  language: 'en',
  popup: { accountOrder: ['hyatt:789A'], theme: 'dark' },
};

test('a backup reads back as what was exported', () => {
  const read = readBackup(toBackup(state, at(21)));
  assert.equal(read.ok, true);
  assert.deepEqual(read.backup, { exportedAt: at(21), records: state.records, series: state.series, settings: state.settings,
    notified: state.notified, language: 'en', popup: state.popup });
});

test('a file that is not a backup is turned away with the reason', () => {
  const backup = JSON.parse(toBackup(state));
  const error = (data) => readBackup(typeof data === 'string' ? data : JSON.stringify(data)).error;
  assert.match(error('not json'), /不是 AwardOwl/);
  assert.match(error({ ...backup, app: 'Other' }), /不是 AwardOwl/);
  assert.match(error({ ...backup, version: 2 }), /另一个版本/);
  assert.match(error({ ...backup, records: { 'hyatt:1111A': state.records['hyatt:789A'] } }), /不完整/, 'a record under another key');
  assert.match(error({ ...backup, records: { 'nope:1': { ...record('nope:1', 20), program: 'nope' } } }), /不完整/, 'a program AwardOwl does not know');
  assert.match(error({ ...backup, records: { 'marriott:789A': record('marriott:789A', 20) } }), /不完整/, 'a key of another program');
  assert.match(error(`{"app":"AwardOwl","version":1,"series":{},"records":{"__proto__":${JSON.stringify(record('__proto__', 20))}}}`),
    /不完整/, 'a key that is not an account key');
  assert.match(error({ ...backup, series: { 'hyatt:789A': { points: [{ v: {}, from: at(1), to: at(2) }] } } }), /不完整/);
  assert.match(error({ ...backup, series: { 'hyatt:789A': { points: [span(1, 5, 4)] } } }), /不完整/, 'a span ending before it starts');
});

test('a series whose account is not in the file is left out, and only known preferences come through', () => {
  const backup = JSON.parse(toBackup(state));
  const read = readBackup(JSON.stringify({ ...backup, series: { ...backup.series, 'hyatt:gone': { points: [] } }, language: 'fr',
    popup: { accountOrder: ['a', 3], theme: 'neon', extra: 1 } }));
  assert.deepEqual(Object.keys(read.backup.series), ['hyatt:789A']);
  assert.equal(read.backup.language, null);
  assert.deepEqual(read.backup.popup, { accountOrder: ['a'] });
  assert.deepEqual(popupPrefs(null), { accountOrder: [] });
});

test('into an empty browser a backup is restored as it is, settings and preferences included', () => {
  const { backup } = readBackup(toBackup(state));
  const restored = restoredState({ records: {}, series: {}, notified: {} }, backup);
  assert.equal(restored.mode, 'replace');
  assert.deepEqual([restored.records, restored.series, restored.settings, restored.language, restored.popup],
    [state.records, state.series, state.settings, 'en', state.popup]);
  assert.equal(restored.added, 1);
});

test('next to accounts already read, each keeps the later read and the histories become one', () => {
  const { backup } = readBackup(toBackup({ ...state, records: {
    'hyatt:789A': record('hyatt:789A', 20),
    'hyatt:1111A': record('hyatt:1111A', 10, 50),
    'hyatt:2222B': record('hyatt:2222B', 10, 70),
  }, series: {
    'hyatt:789A': { points: [span(381, 10, 20)] },
    'hyatt:2222B': { points: [span(70, 1, 10)] },
  } }));
  const local = {
    records: { 'hyatt:789A': record('hyatt:789A', 25, 500), 'hyatt:2222B': record('hyatt:2222B', 5, 60) },
    series: { 'hyatt:789A': { points: [span(381, 22), span(500, 25)] }, 'hyatt:2222B': { points: [span(70, 5)] } },
    notified: { 'hyatt:789A|points|30': at(24) },
  };
  const restored = restoredState(local, backup);
  assert.equal(restored.mode, 'merge');
  assert.deepEqual([restored.added, restored.updated, restored.kept], [1, 1, 1]);
  assert.equal(restored.records['hyatt:789A'].points.balance, 500, 'this browser read it later');
  assert.equal(restored.records['hyatt:2222B'].points.balance, 70, 'the file read it later');
  assert.equal(restored.records['hyatt:1111A'].points.balance, 50, 'only in the file');
  assert.deepEqual(restored.series['hyatt:789A'].points, [span(381, 10, 22), span(500, 25)], 'the same value in a row joins up');
  assert.deepEqual(restored.series['hyatt:2222B'].points, [span(70, 1, 10)], 'a span inside another of the same value is one span');
  assert.equal(restored.notified['hyatt:789A|points|30'], at(24), 'this browser\'s record of a reminder wins');
  assert.equal(restored.settings, undefined, 'and its settings stay');
});

test('merged spans of different values that overlap both stay', () => {
  assert.deepEqual(mergedAccount({ points: [span(1, 1, 5)] }, { points: [span(2, 3, 4)], tier: [span('Gold', 2)] }),
    { points: [span(1, 1, 5), span(2, 3, 4)], tier: [span('Gold', 2)] });
});
