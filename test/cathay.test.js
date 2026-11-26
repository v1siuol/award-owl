import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { CATHAY, isCathaySummary, parseCathayPage } from '../src/lib/cathay.js';
import { captureChanges } from '../src/lib/capture-changes.js';
import { toCSV, toJSON } from '../src/lib/export.js';
import { maskRecords } from '../src/lib/mask.js';
import { pointsExpiryExempt, programById, programFor } from '../src/lib/programs.js';
import { applyCapture, normalizeSettings } from '../src/lib/store.js';
import { nextTierName, tierDeadline, tierGapText, tierTicks, tierTone } from '../src/lib/tiers.js';

const fixture = readFileSync(new URL('./fixtures/cathay-summary.html', import.meta.url), 'utf8');
const today = '2026-11-26';
const capturedAt = `${today}T20:00:00Z`;
const parse = (html = fixture, url = CATHAY.summaryUrl) => parseCathayPage({ html, url, today, capturedAt });
const settings = normalizeSettings({ syncPrograms: ['cathay'] });
const program = programById('cathay');

test('Cathay uses only the allowed HTTPS host and its Membership summary page', () => {
  assert.equal(programFor(CATHAY.summaryUrl), program);
  assert.equal(isCathaySummary('https://www.cathaypacific.com/cx/en_HK/membership/my-account/miles-and-points/membership-summary.html'), true);
  assert.equal(isCathaySummary('https://www.cathaypacific.com/cx/zh_HK/membership/my-account/miles-and-points/membership-summary.html'), false,
    'the parser reads the English page');
  assert.equal(program.isAccountPage('https://www.cathaypacific.com/cx/en_US/membership/my-account.html'), false);
  assert.equal(program.isAccountPage('https://www.cathaypacific.com/cx/en_US/membership/my-account/miles-and-points/membership-summaryXhtml'), false);
  assert.equal(programFor('http://www.cathaypacific.com/cx/en_US/membership/my-account.html'), null);
  assert.equal(programFor('https://www.cathaypacific.com.example/'), null);
  assert.equal(parse('<form><input type="password"></form>').reason, 'login-needed');
  assert.equal(parse(fixture, 'https://www.cathaypacific.com/cx/en_US/membership/my-account.html').reason, 'not-account-page');
});

test('Membership summary gives the membership number, status, Asia Miles and Status Points', () => {
  const { record } = parse(fixture, `${CATHAY.summaryUrl}?cxsource=TOP_NAV`);
  assert.deepEqual(record.account, { memberSuffix: '23456', memberNumber: '1700123456', tier: 'Cathay Gold', status: null });
  assert.equal(record.accountKey, 'cathay:23456');
  assert.equal(record.url, CATHAY.summaryUrl);
  assert.deepEqual(record.points, { balance: 123456, lastActivity: null, expiresAt: null, expiresInferred: false });
  assert.deepEqual(record.tierProgress, { year: 2026, statusPoints: 450, deadline: '2026-12-31' });
  assert.deepEqual(record.warnings, []);
  assert.doesNotMatch(JSON.stringify({ ...record, account: { ...record.account, memberNumber: null } }), /Sample|1700123456|cxsource|2017|52,300/);

  for (const [shown, tier] of [['Green member', 'Cathay Green'], ['Silver member', 'Cathay Silver'], ['Diamond member', 'Cathay Diamond'],
    ['Diamond Exec member', 'Cathay Diamond Exec']]) {
    assert.equal(parse(fixture.replace('Gold member', shown)).record.account.tier, tier);
  }
  const zero = parse(fixture.replace('<b>123,456</b>', '<b>0</b>').replace('<b>450</b>', '<b>0</b>')).record;
  assert.equal(zero.points.balance, 0);
  assert.equal(zero.tierProgress.statusPoints, 0);
  // The header's number alone (the summary not drawn yet) is not enough to save anything.
  assert.equal(parse(fixture.replace(/<div id="mpo-miles-and-points"[\s\S]*<\/div>\s*<\/div>\s*<\/div>\s*<\/body>/, '</body>')).reason,
    'missing-account-data');
  const unread = parse(fixture.replace('Gold member', 'Member').replace('<b>450</b>', '<b></b>')).record;
  assert.equal(unread.account.tier, null);
  assert.equal(unread.tierProgress, undefined);
  assert.deepEqual(unread.warnings, ['没读到国泰会籍等级。', '没读到 Status Points。']);
});

test('the Status Points ladder runs Silver to Diamond Exec; the site shows no miles expiry', () => {
  assert.deepEqual(tierTicks('cathay', 'statusPoints').map(({ at }) => at), [300, 600, 1200, 2400]);
  assert.equal(tierGapText('cathay', { year: 2026, statusPoints: 450 }, 'Cathay Gold'), '升 Cathay Diamond 还差 750 Status Points');
  assert.equal(tierGapText('cathay', { year: 2026, statusPoints: 0 }, 'Cathay Green'), '升 Cathay Silver 还差 300 Status Points');
  assert.equal(tierGapText('cathay', { year: 2026, statusPoints: 2500 }, 'Cathay Diamond Exec'), '已够保级 Cathay Diamond Exec');
  assert.equal(nextTierName('cathay', 'Cathay Diamond'), 'Cathay Diamond Exec');
  assert.equal(tierDeadline(parse().record.tierProgress), '2026-12-31');
  assert.deepEqual(['Cathay Green', 'Cathay Silver', 'Cathay Gold', 'Cathay Diamond', 'Cathay Diamond Exec'].map(tierTone),
    [null, 'silver', 'gold', 'platinum', 'top']);
  assert.equal(pointsExpiryExempt(program, 'Cathay Diamond Exec', parse().record.points), false);
  assert.match(program.pointsNote, /18 个月/);
});

test('Cathay miles and Status Points feed progress reporting and masked export', () => {
  const first = applyCapture({}, [], parse(fixture.replace('<b>450</b>', '<b>300</b>')).record);
  const second = applyCapture(first.records, first.history, parse().record);
  assert.ok(captureChanges(second.saved, today, settings).some((message) => /Status Points 300 → 450/.test(message)));
  const csv = toCSV(second.records, today);
  assert.match(csv, /Cathay Asia Miles,尾号 23456,Cathay Gold,123456,,/);
  assert.match(csv, /2026 450 Status Points/);
  assert.doesNotMatch(toJSON(maskRecords(second.records), capturedAt), /23456|123456|1700123456/);
});
