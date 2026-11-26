import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { AEROPLAN, isAeroplanActivity, isAeroplanEUpgrades, isAeroplanOverview, parseAeroplanPage } from '../src/lib/aeroplan.js';
import { rewardParts } from '../src/lib/awards.js';
import { extraBalances } from '../src/lib/balances.js';
import { captureChanges } from '../src/lib/capture-changes.js';
import { toCSV, toJSON } from '../src/lib/export.js';
import { maskRecords } from '../src/lib/mask.js';
import { pointsExpiryExempt, programById, programFor } from '../src/lib/programs.js';
import { dueReminders } from '../src/lib/reminders.js';
import { pageWanted } from '../src/lib/sections.js';
import { applyCapture, normalizeSettings } from '../src/lib/store.js';
import { nextTierName, tierGapText, tierTicks, tierTone } from '../src/lib/tiers.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/aeroplan-${name}.html`, import.meta.url), 'utf8');
const today = '2026-11-26';
const capturedAt = `${today}T20:00:00Z`;
const parse = (html, url = AEROPLAN.overviewUrl, context = {}) => parseAeroplanPage({ html, url, today, capturedAt, ...context });
const settings = normalizeSettings({ syncPrograms: ['aeroplan'] });
const program = programById('aeroplan');
// A member without Elite status: "Aeroplan Member" in the banner and the account menu (the base
// level's wording was not seen live).
const asMember = (html) => html.replaceAll('Aeroplan 35K', 'Aeroplan Member');

test('Aeroplan uses only the allowed HTTPS host and its three dashboard pages', () => {
  assert.equal(programFor(AEROPLAN.overviewUrl), program);
  assert.equal(isAeroplanOverview(`${AEROPLAN.overviewUrl}/`), true);
  assert.equal(isAeroplanActivity(AEROPLAN.activityUrl), true);
  assert.equal(isAeroplanEUpgrades(AEROPLAN.eUpgradesUrl), true);
  assert.equal(program.isAccountPage('https://www.aircanada.com/aeroplan/member/dashboard/eupgrades/flights'), false,
    'the flights tab lists bookings: never read');
  assert.equal(program.isAccountPage('https://www.aircanada.com/aeroplan/member/aeroplanoverview'), false, 'where the site sends a signed-out visitor');
  assert.equal(programFor('http://www.aircanada.com/aeroplan/member/dashboard'), null);
  assert.equal(programFor('https://www.aircanada.com.example/'), null);
  assert.equal(parse('<form><input type="password"></form>').reason, 'login-needed');
  assert.equal(parse(fixture('overview'), 'https://www.aircanada.com/aeroplan/member/aeroplanoverview').reason, 'not-account-page');
});

test('Status gives the member number from the account menu, the tier, points and this year\'s SQC', () => {
  const { record } = parse(fixture('overview'), `${AEROPLAN.overviewUrl}?tab=status`);
  assert.deepEqual(record.account, { memberSuffix: '00345', memberNumber: '100200345', tier: 'Aeroplan 35K', status: null });
  assert.equal(record.accountKey, 'aeroplan:00345');
  assert.equal(record.url, AEROPLAN.overviewUrl);
  assert.equal(record.points.balance, 87654);
  assert.deepEqual(record.tierProgress, { year: 2026, sqc: 41250 });
  assert.deepEqual(record.warnings, []);
  assert.doesNotMatch(JSON.stringify({ ...record, account: { ...record.account, memberNumber: null } }), /Sample|100200345|tab=/);

  const zero = parse(fixture('overview').replaceAll('87,654', '0').replace('<h2>41,250</h2>', '<h2>0</h2>')).record;
  assert.equal(zero.points.balance, 0);
  assert.equal(zero.tierProgress.sqc, 0);
  // Without the banner (not rendered yet), the menu still has the tier and the points.
  const menuOnly = parse(fixture('overview').replace(/<section id="mainContainer"[\s\S]*<\/section>/, '')).record;
  assert.equal(menuOnly.account.tier, 'Aeroplan 35K');
  assert.equal(menuOnly.points.balance, 87654);
  assert.deepEqual(menuOnly.warnings, ['没读到今年的 SQC。']);
  // The menu not opened: no member number, so nothing is saved.
  assert.equal(parse(fixture('overview').replace('100 200 345', '')).reason, 'missing-account-data');
});

test('the SQC ladder runs 25K to Super Elite, each level with its own colour', () => {
  assert.deepEqual(tierTicks('aeroplan', 'sqc').map(({ at }) => at), [25000, 35000, 50000, 75000, 125000]);
  assert.equal(tierGapText('aeroplan', { year: 2026, sqc: 41250 }, 'Aeroplan 35K'), '升 Aeroplan 50K 还差 8,750 SQC');
  assert.equal(tierGapText('aeroplan', { year: 2026, sqc: 0 }, 'Aeroplan Member'), '升 Aeroplan 25K 还差 25,000 SQC');
  assert.equal(tierGapText('aeroplan', { year: 2026, sqc: 130000 }, 'Aeroplan Super Elite'), '已够保级 Aeroplan Super Elite');
  assert.equal(nextTierName('aeroplan', 'Aeroplan 75K'), 'Aeroplan Super Elite');
  assert.deepEqual(['Aeroplan 25K', 'Aeroplan 35K', 'Aeroplan 50K', 'Aeroplan 75K', 'Aeroplan Super Elite', 'Aeroplan Member'].map(tierTone),
    ['silver', 'gold', 'platinum', 'titanium', 'top', null]);
  for (const [shown, tier] of [['Aeroplan 25K', 'Aeroplan 25K'], ['Aeroplan Super Elite', 'Aeroplan Super Elite'], ['Aeroplan Member', 'Aeroplan Member']]) {
    assert.equal(parse(fixture('overview').replaceAll('Aeroplan 35K', shown)).record.account.tier, tier);
  }
});

test('an Elite member\'s points never expire, so Activity is read only for a member without status', () => {
  const activity = program.pages.find((page) => page.page === 'activity');
  const elite = parse(fixture('overview')).record;
  const member = parse(asMember(fixture('overview'))).record;
  assert.equal(activity.shouldVisit(elite), false);
  assert.equal(activity.shouldVisit(member), true);
  assert.equal(pointsExpiryExempt(program, elite.account.tier, elite.points), true);
  assert.equal(pointsExpiryExempt(program, member.account.tier, member.points), false);
});

test('Activity dates the points\' expiry 18 months after the newest transaction', () => {
  const first = applyCapture({}, [], parse(asMember(fixture('overview'))).record);
  const { record } = parse(asMember(fixture('activity')), AEROPLAN.activityUrl, { overviewMember: '00345' });
  assert.equal(record.sourcePage, 'activity');
  assert.deepEqual(record.points, { balance: 87654, lastActivity: '2026-11-14', expiresAt: '2028-05-14', expiresInferred: true });
  assert.doesNotMatch(JSON.stringify(record), /SAMPL3|Sample Partner|25,000/);
  const saved = applyCapture(first.records, first.history, record).saved.after;
  assert.equal(saved.points.expiresAt, '2028-05-14');
  assert.match(program.inferredNote(saved.points.lastActivity), /2026-11-14 \+ 18 个月/);

  // Elite: the same activity, no expiry.
  const elite = applyCapture({}, [], parse(fixture('overview')).record);
  const eliteActivity = parse(fixture('activity'), AEROPLAN.activityUrl, { overviewMember: '00345' }).record;
  assert.equal(applyCapture(elite.records, elite.history, eliteActivity).saved.after.points.expiresAt, null);

  assert.equal(parse(fixture('activity'), AEROPLAN.activityUrl, { overviewMember: '99999' }).reason, 'member-mismatch');
  const empty = parse(asMember(fixture('activity')).replace(/<mat-accordion[\s\S]*<\/mat-accordion>/, ''), AEROPLAN.activityUrl).record;
  assert.equal(empty.points.expiresAt, null);
  assert.deepEqual(empty.warnings, ['Aeroplan 最近 6 个月没有积分记录，推算不了积分过期日。']);
});

test('eUpgrade credits are the card\'s passes, one per expiry date, kept when the list is not read in full', () => {
  const { record } = parse(fixture('eupgrades'), AEROPLAN.eUpgradesUrl, { overviewMember: '00345' });
  const credits = record.credits.eUpgrades;
  assert.equal(credits.balance, undefined, 'no balance of their own: not shown beside the points');
  assert.deepEqual(credits.entries.map(({ type, quantity, expiresAt }) => [type, quantity, expiresAt]),
    [['aeroplan-eupgrade', 4, '2027-01-05'], ['aeroplan-eupgrade', 8, '2028-01-05']]);
  assert.deepEqual(rewardParts(credits.entries[0]), { name: 'eUpgrade', value: '4 张升舱券' });
  assert.equal(record.sourcePage, 'other', 'not an award list');
  assert.deepEqual(extraBalances(applyCapture({}, [], record).saved.after), []);

  const before = applyCapture({}, [], record);
  for (const partial of [
    fixture('eupgrades').replace(/<ul class="eupgrade-tab-expiring-credits-list"[\s\S]*?<\/ul>/, ''),
    fixture('eupgrades').replace('>12</span>', '>13</span>'),
  ]) {
    const read = parse(partial, AEROPLAN.eUpgradesUrl);
    assert.equal(read.record.credits, undefined);
    assert.deepEqual(read.record.warnings, ['没读到完整的 eUpgrade 升舱券列表，保留上次的数据。']);
    assert.equal(applyCapture(before.records, before.history, read.record).saved.after.credits.eUpgrades.entries.length, 2);
  }

  const none = parse(fixture('eupgrades').replace('>12</span>', '>0</span>').replace(/<ul class="eupgrade-tab-expiring-credits-list"[\s\S]*?<\/ul>/, ''),
    AEROPLAN.eUpgradesUrl).record;
  assert.deepEqual(none.credits.eUpgrades.entries, []);
  // Turned off, the page is not opened.
  const eupgrades = program.pages.find((page) => page.page === 'eupgrades');
  assert.equal(pageWanted({ ...before.saved.after, hidden: ['awards'] }, eupgrades.parts), false);
});

test('Aeroplan points, SQC and eUpgrades feed reminders, progress reporting and masked export', () => {
  const initial = applyCapture({}, [], parse(asMember(fixture('overview'))).record);
  let { records, history } = initial;
  ({ records, history } = applyCapture(records, history, parse(asMember(fixture('activity')), AEROPLAN.activityUrl).record));
  ({ records } = applyCapture(records, history, parse(asMember(fixture('eupgrades')), AEROPLAN.eUpgradesUrl).record));
  const { notifications } = dueReminders({ records, settings, today });
  assert.ok(notifications.some(({ message }) => /eUpgrade 在 2027-01-05 过期/.test(message)));
  assert.ok(captureChanges(initial.saved, today, settings).some((message) => /SQC 41,250/.test(message)));
  const csv = toCSV(records, today);
  assert.match(csv, /Air Canada Aeroplan,尾号 00345,Aeroplan Member,87654,2028-05-14,yes/);
  assert.match(csv, /41250 SQC/);
  assert.match(csv, /aeroplan-eupgrade,eUpgrade 4 张升舱券,,2027-01-05/);
  assert.doesNotMatch(toJSON(maskRecords(records), capturedAt), /00345|87654|100200345/);
});
