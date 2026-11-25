import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { toCSV, toJSON } from '../src/lib/export.js';
import { HILTON, isHiltonAccountPage, isHiltonUrl, parseHiltonPage } from '../src/lib/hilton.js';
import { maskRecords } from '../src/lib/mask.js';
import { programFor, syncablePrograms } from '../src/lib/programs.js';
import { dueReminders } from '../src/lib/reminders.js';
import { applyCapture, buildDashboard, normalizeSettings } from '../src/lib/store.js';
import { tierTone } from '../src/lib/tiers.js';

const html = readFileSync(new URL('./fixtures/hilton-overview.html', import.meta.url), 'utf8');
const noRewardsHtml = readFileSync(new URL('./fixtures/hilton-overview-no-rewards.html', import.meta.url), 'utf8');
const inline = html.slice(0, html.indexOf('  <div role="dialog">')) + '</body></html>';
const date = '2026-11-21';
const read = (markup = html, capturedAt = '2026-11-21T18:00:00.000Z') =>
  parseHiltonPage({ html: markup, url: `${HILTON.overviewUrl}?private=123`, today: date, capturedAt });

test('Hilton is an opt-in sync program and only its account URL is parsed', () => {
  assert.equal(isHiltonUrl('https://www.hilton.com/en/'), true);
  assert.equal(isHiltonAccountPage('https://www.hilton.com/en/hilton-honors/guest/my-account'), true);
  assert.equal(isHiltonAccountPage('https://www.hilton.com/en/hilton-honors/guest/my-account/edit/'), false);
  assert.equal(isHiltonUrl('https://hilton.com.example/'), false);
  assert.equal(isHiltonUrl('http://www.hilton.com/'), false);
  const program = programFor(HILTON.overviewUrl);
  assert.equal(program.id, 'hilton');
  assert.deepEqual(syncablePrograms(normalizeSettings()), []);
  assert.deepEqual(syncablePrograms(normalizeSettings({ syncPrograms: ['hilton'] })), [program]);
  assert.equal(program.readOptions('https://www.hilton.com/en/').open, undefined);
});

test('reads all current rewards, retains equal-date certificates, and keys the account by the last five member digits', () => {
  const result = read();
  assert.equal(result.ok, true);
  const { record } = result;
  assert.equal(record.accountKey, 'hilton:54321');
  assert.deepEqual(record.account, { memberSuffix: '54321', memberNumber: '987654321', tier: 'Diamond Reserve', status: null });
  assert.deepEqual(record.points, { balance: 61025, lastActivity: '2026-10-24', expiresAt: '2028-10-24', expiresInferred: true });
  assert.equal(record.url, HILTON.overviewUrl);
  assert.deepEqual(record.warnings, []);
  assert.deepEqual(record.awards.map(({ type, expiresAt }) => [type, expiresAt]), [
    ['free-night', '2026-12-03'], ['free-night', '2026-12-03'], ['free-night', '2027-07-18'],
  ]);
  assert.equal(new Set(record.awards.map(({ id }) => id)).size, 3);
  assert.doesNotMatch(JSON.stringify({ ...record, account: { ...record.account, memberNumber: null } }), /987654321|9123456789|9123456790|private=/, 'the whole number only for copying');
  assert.equal(tierTone('Lifetime Diamond'), 'platinum');
  assert.equal(tierTone('Diamond Reserve'), 'top');
});

test('ignores preview, loading and unrelated dialogs, while an explicit empty result clears old awards', () => {
  const first = applyCapture({}, [], read().record);
  const empty = '<div data-testid="rewards-available"><p>You do not have any current rewards.</p></div>';
  for (const markup of [inline, inline + '<div role="dialog"><h2>Current rewards</h2><p>Loading…</p></div>',
    inline + '<div role="dialog"><h2>Sign In</h2><p>No rewards available</p></div>']) {
    const pending = read(markup, '2026-11-22T18:00:00.000Z').record;
    assert.equal(pending.sourcePage, 'overview');
    const after = applyCapture(first.records, first.history, pending).saved.after;
    assert.deepEqual(after.awards, first.saved.after.awards);
    assert.equal(after.awardsCapturedAt, first.saved.after.awardsCapturedAt);
  }
  const cleared = applyCapture(first.records, first.history, read(`<main><p>Points balance: 0</p><p>Hilton Honors #987654321</p>${empty}</main>`).record).saved.after;
  assert.equal(cleared.points.balance, 0);
  assert.equal(cleared.noAwards, true);
  assert.deepEqual(cleared.awards, []);
});

test('the live dashboard layout shows Total Points and omits the rewards section when empty', () => {
  const captured = read(noRewardsHtml).record;
  assert.equal(captured.points.balance, 0);
  assert.equal(captured.points.expiresAt, null);
  assert.equal(captured.account.tier, 'Member');
  assert.deepEqual(captured.tierProgress, { year: 2026, nights: 0, stays: 0, eligibleSpend: 0 });
  assert.equal(captured.noAwards, true);
  assert.deepEqual(captured.warnings, []);
  const first = applyCapture({}, [], read().record);
  assert.deepEqual(applyCapture(first.records, first.history, captured).saved.after.awards, []);
  const withPoints = read(noRewardsHtml.replace('<span>0</span>', '<span>15,500</span>')).record;
  assert.equal(withPoints.points.balance, 15500);
  assert.equal(withPoints.noAwards, true);
});

test('a new current list replaces used rewards, and a complete overview with only used rewards clears the list', () => {
  const first = applyCapture({}, [], read().record);
  const used = '<div data-testid="award-card-used"><h4>Free Night Reward</h4><p>Valid until Dec 3, 2026</p></div>';
  const current = '<div data-testid="award-card-new"><h4>Free Night Reward</h4><p>Expires: Sep 8, 2027</p></div>';
  const refreshed = read(inline + `<div role="dialog"><h2>Current rewards</h2>
    <div id="tab-panel-currentRewards">${current}</div>
    <div id="tab-panel-usedRewards" hidden>${used}</div></div>`, '2026-11-22T18:00:00.000Z').record;
  const second = applyCapture(first.records, first.history, refreshed);
  assert.deepEqual(second.saved.after.awards.map(({ expiresAt }) => expiresAt), ['2027-09-08']);

  const usedToday = used.replace('Dec 3, 2026', 'Sep 8, 2027');
  for (const attribute of ['data-testid="rewards-used"', 'id="tab-panel-usedRewards"']) {
    const history = `<section ${attribute}><h2>Used rewards</h2>${usedToday}</section>`;
    const overview = noRewardsHtml.replace('</main>', `${history}</main>`);
    const parsed = read(overview, '2026-11-23T18:00:00.000Z').record;
    const cleared = applyCapture(second.records, second.history, parsed).saved.after;
    assert.equal(cleared.noAwards, true);
    assert.deepEqual(cleared.awards, []);
    assert.equal(cleared.awardsCapturedAt, parsed.capturedAt);

    const pending = read(overview.replace('data-testid="usePointsWrapper"', '')).record;
    assert.equal(pending.sourcePage, 'overview');
    assert.deepEqual(applyCapture(second.records, second.history, pending).saved.after.awards, second.saved.after.awards);
  }
});

test('Hilton progress uses actual totals from the tracker, excluding goals and other sections', () => {
  const changed = noRewardsHtml.replaceAll('"progress-text">0</p>', '"progress-text">17</p>')
    .replace('"progress-text">$0</p>', '"progress-text">$1,210.72</p>')
    .replace('</main>', '<p data-testid="progress-text">$333</p></main>');
  assert.deepEqual(read(changed).record.tierProgress, { year: 2026, nights: 17, stays: 17, eligibleSpend: 1210.72 });
});

test('a partial dashboard or missing rewards panel with award markup keeps the saved awards', () => {
  const first = applyCapture({}, [], read().record);
  const partial = noRewardsHtml.replace('data-testid="usePointsWrapper"', '');
  const panelMissing = noRewardsHtml.replace('</main>', '<div data-testid="award-card-incomplete"></div></main>');
  for (const markup of [partial, panelMissing]) {
    const parsed = read(markup).record;
    assert.equal(parsed.points.balance, 0);
    assert.equal(parsed.sourcePage, 'overview');
    assert.deepEqual(applyCapture(first.records, first.history, parsed).saved.after.awards, first.saved.after.awards);
  }
  assert.equal(parseHiltonPage({ html: noRewardsHtml, url: HILTON.overviewUrl, ready: false }).record.sourcePage, 'overview');
});

test('a shown points expiry takes precedence and certificate dates never become points expiry', () => {
  const shown = html.replace('</strong>', '</strong><p>Points expire on Dec 30, 2027</p>');
  assert.equal(read(shown).record.points.expiresAt, '2027-12-30');
  assert.equal(read(shown).record.points.expiresInferred, false);
  const first = applyCapture({}, [], read(shown).record);
  const after = applyCapture(first.records, first.history, read().record).saved.after;
  assert.equal(after.points.expiresAt, '2027-12-30', 'an inference from the same activity must not replace a shown date');
  const noActivity = html.replace('data-testid="recent-activity"', 'data-testid="unrelated-list"');
  assert.equal(read(noActivity).record.points.expiresAt, null);
  const noDate = html.replace('Valid until Dec 3, 2026</p></div></div>', 'Valid until</p></div></div>');
  assert.equal(read(noDate).record.awards[0].expiresAt, null);
  assert.equal(read(noDate).record.awards[1].expiresAt, '2026-12-03');
});

test('rejects sign-in screens and reports a missing account separately', () => {
  assert.equal(read('<h1>Sign in</h1><p>Points towards free nights</p><input type="password">').reason, 'login-needed');
  assert.equal(read('<main><p>Earn 50,000 points with Hilton</p></main>').reason, 'missing-account-data');
});

test('Hilton awards are shown, exported and reminded through the existing account flows', () => {
  const { records } = applyCapture({}, [], read().record);
  const settings = normalizeSettings({ syncPrograms: ['hilton'] });
  assert.equal(buildDashboard(records, settings, date).expiringSoon, 2);
  assert.equal(dueReminders({ records, settings, today: date }).notifications.length, 2);
  assert.match(toCSV(records, date), /Hilton Honors,尾号 54321,Diamond Reserve,61025/);
  const exported = toJSON(maskRecords(records));
  assert.match(exported, /Hilton Free Night Reward/);
  assert.doesNotMatch(exported, /54321|61025|9123456789/);
});
