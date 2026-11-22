import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { captureChanges } from '../src/lib/capture-changes.js';
import { HYATT, parseHyattPage } from '../src/lib/hyatt.js';
import { MARRIOTT, parseMarriottPage } from '../src/lib/marriott.js';
import { programById } from '../src/lib/programs.js';
import { applyCapture } from '../src/lib/store.js';
import { nextTierName, nightTicks, tierDeadline, tierGapText, tierPaths, tierTicks, tierTone } from '../src/lib/tiers.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const CAPTURED_AT = '2026-11-21T12:00:00.000Z';
const TODAY = '2026-11-21';

test('Hyatt tier gap uses nights or base points, and handles the top tier', () => {
  assert.equal(tierGapText('hyatt', { nights: 12, basePoints: 3100, year: 2026 }, 'Discoverist'), '距 Explorist：还差 18 晚，或 46,900 基础积分');
  assert.equal(tierGapText('hyatt', { nights: 3, year: 2026 }, 'Member'), '距 Discoverist：还差 7 晚');
  assert.equal(tierGapText('hyatt', { nights: 12, basePoints: 52000, year: 2026 }, 'Discoverist'), '已达到 Explorist 门槛，等 Hyatt 更新会籍');
  assert.equal(tierGapText('hyatt', { nights: 45, basePoints: 70000, year: 2026 }, 'Globalist'), '已是最高等级 Globalist；保级还差 15 晚，或 30,000 基础积分');
  assert.equal(tierGapText('hyatt', { nights: 70, basePoints: 0, year: 2026 }, 'Globalist'), '已是最高等级 Globalist，今年已够保级');
  assert.equal(tierGapText('hyatt', { nights: 5, year: 2026 }, 'Lifetime Globalist'), '已是最高等级 Globalist（终身），不用保级');
  assert.equal(tierGapText('hyatt', { nights: 12, year: 2026 }, null), null, 'unknown tier');
  assert.equal(tierDeadline({ nights: 12, year: 2026 }), '2026-12-31');
});

test('Marriott tier gap counts nights, and Ambassador also needs qualifying spend', () => {
  // Platinum Elite may come from the Brilliant card, so no "requalify Platinum" line.
  assert.equal(tierGapText('marriott', { nights: 38, year: 2026 }, 'Platinum Elite'), '距 Titanium Elite：还差 37 晚');
  assert.equal(tierGapText('marriott', { nights: 0, year: 2026 }, 'Member'), '距 Silver Elite：还差 10 晚');
  assert.equal(tierGapText('marriott', { nights: 80, year: 2026 }, 'Titanium Elite'), '距 Ambassador Elite：还差 20 晚（另需 $23,000 合格消费）');
  assert.equal(tierGapText('marriott', { nights: 102, year: 2026 }, 'Titanium Elite'), '房晚已够 Ambassador Elite（另需 $23,000 合格消费）');
  assert.equal(tierGapText('marriott', { nights: 60, year: 2026 }, 'Ambassador Elite'), '已是最高等级 Ambassador Elite；保级还差 40 晚（另需 $23,000 合格消费）');
  assert.equal(tierGapText('marriott', { nights: 110, year: 2026 }, 'Ambassador Elite'), '已是最高等级 Ambassador Elite，今年已够保级（另需 $23,000 合格消费）');
});

test('Hyatt Account Overview gives this year\'s nights and base points, not the milestone labels', () => {
  const res = parseHyattPage({ html: fixture('hyatt-overview.html'), url: HYATT.overviewUrl, capturedAt: CAPTURED_AT, today: TODAY });
  assert.equal(res.ok, true);
  assert.deepEqual(res.record.tierProgress, { nights: 12, basePoints: 3100, year: 2026 });
  assert.equal(res.record.sourcePage, 'overview');
  assert.deepEqual(res.record.warnings, []);
  const hyatt = programById('hyatt');
  assert.deepEqual(hyatt.pages.map((p) => p.page), ['awards', 'activity', 'overview']);
  assert.equal(hyatt.isAccountPage(HYATT.overviewUrl), true);
  assert.equal(hyatt.readOptions(HYATT.overviewUrl).ready.selector, '[data-locator="pointBox"]');
});

test('an overview capture adds nights without touching the stored awards', () => {
  const awards = parseHyattPage({ html: fixture('hyatt-awards.html'), url: HYATT.awardsUrl, capturedAt: CAPTURED_AT, today: TODAY }).record;
  let state = applyCapture({}, [], awards);
  const overview = parseHyattPage({ html: fixture('hyatt-overview.html'), url: HYATT.overviewUrl, capturedAt: CAPTURED_AT, today: TODAY }).record;
  state = applyCapture(state.records, state.history, overview);
  const saved = state.records['hyatt:6789A'];
  assert.equal(saved.awards.length, awards.awards.length);
  assert.equal(saved.tierProgress.nights, 12);
  assert.deepEqual(captureChanges(state.saved, TODAY), [
    '2026 年房晚 12', '基础积分 3,100', '距 Explorist：还差 18 晚，或 46,900 基础积分（2026-12-31 截止）',
  ]);
  const again = applyCapture(state.records, state.history, overview);
  assert.deepEqual(captureChanges(again.saved, TODAY), [], 'unchanged nights are not reported');
});

test('Marriott nights come from the "Stay N more nights" sentence, not the animated counter', () => {
  const res = parseMarriottPage({ html: fixture('marriott-overview.html'), url: MARRIOTT.overviewUrl, capturedAt: CAPTURED_AT, today: TODAY });
  assert.deepEqual(res.record.tierProgress, { nights: 27, year: 2026 }, 'the counter still showed 4 mid-animation');
  const parse = (sentences) => parseMarriottPage({
    html: fixture('marriott-overview.html').replace('<p data-testid="ui-library-Text">Stay 23 more nights by December 31 to reach Platinum Elite.</p>', sentences),
    url: MARRIOTT.overviewUrl, capturedAt: CAPTURED_AT, today: TODAY,
  }).record;
  // Both sentences, as on the live page (November 2026); the nights include credit card Elite Night Credits.
  const live = '<p>Continue as Platinum Elite</p><p>Stay 12 more nights by December 31.</p><p>Unlock More Benefits</p><p>Stay 37 more nights by December 31 to reach Titanium Elite.</p>';
  assert.equal(parse(live).tierProgress.nights, 38);
  assert.equal(parse('<p>Continue as Ambassador Elite</p><p>Stay 1 more night by December 31.</p>').tierProgress.nights, 99);
  const none = parse('');
  assert.equal(none.tierProgress, undefined);
  assert.ok(none.warnings.some((w) => w.includes('房晚')));
  const changes = captureChanges(applyCapture({}, [], res.record).saved, TODAY);
  assert.ok(changes.includes('2026 年房晚 27'));
  assert.ok(changes.includes('距 Platinum Elite：还差 23 晚（2026-12-31 截止）'));
});

test('tier chip colours are shared across programs by level', () => {
  const tones = {
    hyatt: ['Member', 'Discoverist', 'Explorist', 'Globalist', 'Lifetime Globalist'],
    marriott: ['Member', 'Silver Elite', 'Gold Elite', 'Platinum Elite', 'Lifetime Platinum Elite', 'Titanium Elite', 'Ambassador Elite'],
    united: ['MileagePlus® Member', 'Premier Silver', 'Premier® Gold', 'Premier Platinum', 'Premier 1K', 'Global Services'],
    bilt: ['Blue', 'Silver', 'Gold', 'Platinum'],
  };
  assert.deepEqual(Object.fromEntries(Object.entries(tones).map(([k, list]) => [k, list.map(tierTone)])), {
    hyatt: [null, 'discoverist', 'explorist', 'top', 'top'],
    marriott: [null, 'silver', 'gold', 'platinum', 'platinum', 'titanium', 'top'],
    united: [null, 'silver', 'gold', 'platinum', 'titanium', 'top'],
    bilt: ['blue', 'silver', 'gold', 'platinum'],
  });
  assert.equal(tierTone(null), null);
});

test('progress bar ticks and the tier they point at', () => {
  assert.deepEqual(nightTicks('marriott').map((t) => t.at), [10, 25, 50, 75, 100]);
  assert.deepEqual(nightTicks('hyatt').map((t) => t.at), [10, 30, 60]);
  assert.equal(nextTierName('marriott', 'Gold Elite'), 'Platinum Elite');
  assert.equal(nextTierName('marriott', 'Lifetime Platinum Elite'), 'Titanium Elite');
  assert.equal(nextTierName('hyatt', 'Member'), 'Discoverist');
  assert.equal(nextTierName('hyatt', 'Globalist'), null, 'top tier');
  assert.equal(nextTierName('hyatt', null), null);
});

test('Hilton requires both eligible spend and either room measure for Diamond Reserve', () => {
  assert.deepEqual(tierPaths('hilton', 'Gold'), [['nights'], ['stays'], ['eligibleSpend']]);
  assert.deepEqual(tierPaths('hilton', 'Diamond'), [['nights', 'eligibleSpend'], ['stays', 'eligibleSpend']]);
  assert.equal(tierGapText('hilton', { nights: 81, stays: 40, eligibleSpend: 17500 }, 'Diamond'), '距 Diamond Reserve：还差 $500 合格消费');
  assert.equal(tierGapText('hilton', { nights: 79, stays: 40, eligibleSpend: 18000 }, 'Diamond'), '已达到 Diamond Reserve 门槛，等 Hilton 更新会籍');
  assert.match(tierGapText('hilton', { nights: 80 }, 'Diamond'), /进度未知/);
});

test('IHG Silver requires qualifying nights and higher tiers also accept qualifying points', () => {
  assert.equal(nextTierName('ihg', 'Club Member'), 'Silver Elite');
  assert.deepEqual(tierPaths('ihg', 'Club Member'), [['nights']]);
  assert.deepEqual(tierTicks('ihg', 'qualifyingPoints').map(({ at }) => at), [40000, 60000, 120000]);
  assert.equal(tierGapText('ihg', { nights: 14, qualifyingPoints: 16330 }, 'Silver Elite'), '距 Gold Elite：还差 6 晚，或 23,670 合格积分');
});

test('a partial qualifying snapshot keeps other same-year measures and resets them for a new year', () => {
  const record = { program: 'ihg', accountKey: 'ihg:1234', account: { memberSuffix: '1234' }, sourcePage: 'overview' };
  const before = applyCapture({}, [], { ...record, tierProgress: { year: 2026, nights: 14, qualifyingPoints: 16330 } });
  const partial = applyCapture(before.records, before.history,
    { ...record, tierProgress: { year: 2026, nights: 15 }, capturedAt: '2026-11-22T12:00:00Z' });
  assert.equal(partial.saved.after.tierProgress.qualifyingPoints, 16330);
  const newYear = applyCapture(partial.records, partial.history,
    { ...record, tierProgress: { year: 2027, nights: 0 }, capturedAt: '2027-01-01T12:00:00Z' });
  assert.equal(newYear.saved.after.tierProgress.qualifyingPoints, undefined);
});
