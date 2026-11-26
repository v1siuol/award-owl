import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { captureChanges } from '../src/lib/capture-changes.js';
import { toCSV, toJSON } from '../src/lib/export.js';
import { JAL, isJalMileage, isJalSignInHop, isJalStatement, parseJalPage } from '../src/lib/jal.js';
import { maskRecords } from '../src/lib/mask.js';
import { programById, programFor } from '../src/lib/programs.js';
import { applyCapture, normalizeSettings } from '../src/lib/store.js';
import { nextTierName, tierGapText, tierTicks, tierTone } from '../src/lib/tiers.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const mileage = fixture('jal-mileage');
const statement = fixture('jal-statement');
const today = '2026-11-26';
const capturedAt = `${today}T20:00:00Z`;
const parse = (html, url) => parseJalPage({ html, url, today, capturedAt });
const settings = normalizeSettings({ syncPrograms: ['jal'] });
const program = programById('jal');

test('JAL uses only its HTTPS hosts, Mileage and Mileage Statement', () => {
  assert.equal(programFor(JAL.mileageUrl), program);
  assert.equal(programFor(JAL.statementUrl), program);
  assert.equal(isJalMileage('https://www.jal.co.jp/en-jp/mileage.html'), true, 'any English edition');
  assert.equal(isJalMileage('https://www.jal.co.jp/ja-jp/mileage.html'), false);
  assert.equal(isJalStatement('https://www121.jal.co.jp/JmbWeb/JR/CnfMlg_en.do'), true, 'any region');
  assert.equal(isJalStatement('https://www121.jal.co.jp/JmbWeb/AR/CnfMlg_ja.do'), false);
  assert.equal(isJalSignInHop('https://jallogin.jal.co.jp/contents/login'), true);
  assert.equal(program.isAccountPage('https://jallogin.jal.co.jp/contents/login'), false);
  assert.equal(programFor('http://www.jal.co.jp/en-us/mileage.html'), null);
  assert.equal(programFor('https://www.jal.co.jp.example/en-us/mileage.html'), null);
  assert.deepEqual(program.pages.map(({ url }) => url), [JAL.statementUrl, JAL.mileageUrl], 'Mileage Statement first: signed out, it stays on the sign-in page');
  assert.equal(parse(statement, 'https://www.jal.co.jp/en-us/top.html').reason, 'not-account-page');
});

test('Mileage Statement gives the balance and the earliest month with miles to expire', () => {
  const { record } = parse(statement, `${JAL.statementUrl}?code=abc`);
  assert.equal(record.accountKey, 'jal:default');
  assert.deepEqual(record.account, { memberSuffix: null, tier: null, status: null });
  assert.equal(record.url, JAL.statementUrl);
  assert.deepEqual(record.points, { balance: 48250, lastActivity: null, expiresAt: '2027-01-31', expiresInferred: false, expiringBalance: 1200 });
  assert.equal(record.tierProgress, undefined);
  assert.deepEqual(record.warnings, []);
  assert.doesNotMatch(JSON.stringify(record), /SAMPLE|code=/);

  // Values with commas, and none to expire (a balance of 0).
  const comma = parse(statement.replace('name="expMlg" value="1200"', 'name="expMlg" value="1,200"'), JAL.statementUrl).record;
  assert.equal(comma.points.expiringBalance, 1200);
  const none = parse(statement.replace(/name="expMlg" value="\d+"/g, 'name="expMlg" value="0"').replace('>48,250<', '>0<'), JAL.statementUrl).record;
  assert.deepEqual([none.points.balance, none.points.expiresAt, none.points.expiringBalance], [0, null, undefined]);
  const noForm = parse(statement.replace(/<form name="mlgDetails">[\s\S]*<\/form>/, ''), JAL.statementUrl).record;
  assert.deepEqual([noForm.points.balance, noForm.points.expiresAt], [48250, null]);
  assert.deepEqual(noForm.warnings, ['没读到 JAL 里程的过期明细。']);

  assert.equal(parse('<form><input type="password"></form>', JAL.statementUrl).reason, 'login-needed');
  assert.equal(parse('<div class="blueBoxBg"></div>', JAL.statementUrl).reason, 'missing-account-data');
});

test('Mileage gives the FLY ON status and this year\'s FLY ON Points', () => {
  const { record } = parse(mileage, JAL.mileageUrl);
  assert.deepEqual(record.account, { memberSuffix: null, tier: 'JMB Crystal', status: null });
  assert.deepEqual(record.points, { balance: 48250, lastActivity: null, expiresAt: null, expiresInferred: false });
  assert.deepEqual(record.tierProgress, { year: 2026, flyOnPoints: 36420 });
  assert.deepEqual(record.warnings, []);
  assert.doesNotMatch(JSON.stringify(record), /SAMPLE/);

  for (const [shown, tier] of [['-', 'JMB'], ['JMB SAPPHIRE', 'JMB Sapphire'], ['JGC Premier', 'JGC Premier'], ['JMB Diamond', 'JMB Diamond']]) {
    assert.equal(parse(mileage.replace('>JMB Crystal<', `>${shown}<`), JAL.mileageUrl).record.account.tier, tier);
  }
  const unread = parse(mileage.replace('>JMB Crystal<', '>Gold<').replace(/>36,420</g, '><'), JAL.mileageUrl).record;
  assert.equal(unread.account.tier, null);
  assert.equal(unread.tierProgress, undefined);
  assert.deepEqual(unread.warnings, ['没读到 JAL FLY ON 会籍。', '没读到今年的 FLY ON Points。']);
  // Signed out, the page's scripts draw no dashboard.
  assert.equal(parse('<main><h1>Mileage</h1></main>', JAL.mileageUrl).reason, 'login-needed');
});

test('FLY ON ladder: Crystal 30,000, Sapphire 50,000, Diamond 100,000; tier colours', () => {
  assert.deepEqual(tierTicks('jal', 'flyOnPoints').map(({ at }) => at), [30000, 50000, 100000]);
  assert.equal(tierGapText('jal', { year: 2026, flyOnPoints: 36420 }, 'JMB Crystal'), '升 JMB Sapphire 还差 13,580 FLY ON Points');
  assert.equal(tierGapText('jal', { year: 2026, flyOnPoints: 0 }, 'JMB'), '升 JMB Crystal 还差 30,000 FLY ON Points');
  assert.equal(nextTierName('jal', 'JMB Sapphire'), 'JMB Diamond');
  assert.deepEqual(['JMB', 'JMB Crystal', 'JGC Sapphire', 'JGC Premier', 'JMB Diamond', 'JGC Diamond'].map(tierTone),
    [null, 'silver', 'gold', 'platinum', 'top', 'top']);
});

test('both pages make one JAL card: miles, the expiring batch, status and FLY ON Points', () => {
  const first = applyCapture({}, [], parse(statement, JAL.statementUrl).record);
  const second = applyCapture(first.records, first.history, parse(mileage, JAL.mileageUrl).record);
  const card = second.records['jal:default'];
  assert.deepEqual(card.points, { balance: 48250, lastActivity: null, expiresAt: '2027-01-31', expiresInferred: false, expiringBalance: 1200 });
  assert.equal(card.account.tier, 'JMB Crystal');

  // Next read: the January batch used up, so February's is the earliest.
  const later = statement.replace('name="expMlg" value="1200"', 'name="expMlg" value="0"').replace('>48,250<', '>47,050<');
  const third = applyCapture(second.records, second.history, parse(later, JAL.statementUrl).record);
  assert.deepEqual(third.records['jal:default'].points, { balance: 47050, lastActivity: null, expiresAt: '2027-06-30', expiresInferred: false, expiringBalance: 3050 });

  const more = applyCapture(third.records, third.history, parse(mileage.replace(/>36,420</g, '>40,000<'), JAL.mileageUrl).record);
  assert.ok(captureChanges(more.saved, today, settings).some((message) => /FLY ON Points 36,420 → 40,000/.test(message)));
  const csv = toCSV(more.records, today);
  assert.match(csv, /JAL Mileage Bank,,JMB Crystal,48250,/);
  assert.match(csv, /2026 40000 FLY ON Points/);
  const masked = toJSON(maskRecords(more.records), capturedAt);
  assert.doesNotMatch(masked, /48250|3050/);
  assert.match(program.pointsNote, /36 个月/);
});
