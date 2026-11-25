import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { DELTA, parseDeltaPage } from '../src/lib/delta.js';
import { toCSV } from '../src/lib/export.js';
import { maskRecords } from '../src/lib/mask.js';
import { pointsExpiryExempt, programFor } from '../src/lib/programs.js';
import { dueReminders } from '../src/lib/reminders.js';
import { applyCapture, normalizeSettings } from '../src/lib/store.js';
import { tierDeadline, tierGapText, tierTicks } from '../src/lib/tiers.js';

const read = (name) => readFileSync(new URL(`./fixtures/delta-${name}.html`, import.meta.url), 'utf8');
const today = '2026-11-21';
const capturedAt = `${today}T20:00:00Z`;
const parse = (html, url = DELTA.certificatesUrl, context = {}) => parseDeltaPage({ html, url, today, capturedAt, ...context });

test('Delta is available for optional sync on its two account pages', () => {
  const program = programFor(DELTA.overviewUrl);
  assert.equal(program.id, 'delta');
  assert.equal(program.isAccountPage(DELTA.certificatesUrl), true);
  assert.equal(program.isAccountPage('https://www.delta.com/skymiles/login'), false);
  assert.deepEqual(program.pages.map(({ page }) => page), ['overview', 'awards']);
  assert.equal(program.pages[1].requiresOverviewMember, true);
  assert.equal(programFor('https://www.delta.com.example/myskymiles/overview'), null);
  assert.equal(pointsExpiryExempt(program, 'SkyMiles Member'), true);
  assert.deepEqual(normalizeSettings({ syncPrograms: ['delta'] }).syncPrograms, ['delta']);
});

test('the certificates page syncs miles and scoped active rewards without storing identifiers', () => {
  const { record } = parse(read('certificates'), `${DELTA.certificatesUrl}?session=private`);
  assert.deepEqual(record.account, { memberSuffix: '45678', memberNumber: '7312345678', tier: 'SkyMiles Member', status: null });
  assert.equal(record.points.balance, 28640);
  assert.equal(record.points.expiresAt, null);
  assert.equal(record.url, DELTA.certificatesUrl);
  assert.deepEqual(record.awards.map(({ type, expiresAt, deadlineLabel, amount, currency }) => [type, expiresAt, deadlineLabel, amount, currency]), [
    ['delta-ecredit', '2027-01-25', undefined, 175.5, 'CAD'],
    ['companion-certificate', '2026-12-08', '完成旅行截止', undefined, undefined],
  ]);
  assert.doesNotMatch(JSON.stringify(record), /0061234567890|session=/);
  assert.equal(parse(read('certificates').replace('28,640', '0')).record.points.balance, 0);
});

test('only a complete wallet replaces the saved awards', () => {
  const html = read('certificates');
  const initial = applyCapture({}, [], parse(html).record);
  const withWallet = (contents) => html.replace(/<idp-edoc-ecert>[\s\S]*?<\/idp-edoc-ecert>/, `<idp-edoc-ecert>${contents}</idp-edoc-ecert>`);
  const empty = parse(withWallet('<idp-add-edoc><p aria-label="addErrMsg">You currently have no recent or active certificates or eCredits to display here.</p></idp-add-edoc><h2>Look Up eCredits or Certificates</h2>')).record;
  assert.equal(empty.noAwards, true);
  assert.deepEqual(applyCapture(initial.records, initial.history, empty).saved.after.awards, []);
  for (const contents of ['<p>Loading…</p>', '<h3>eCredit</h3><p>Issued Nov 8, 2026</p>']) {
    const partial = parse(withWallet(contents)).record;
    assert.equal(partial.sourcePage, 'overview');
    assert.deepEqual(applyCapture(initial.records, initial.history, partial).saved.after.awards, initial.saved.after.awards);
  }
});

test('only posted MQDs count towards the Medallion bar and its year-end deadline', () => {
  const html = read('overview');
  const initial = applyCapture({}, [], parse(read('certificates')).record);
  const record = parse(html, DELTA.overviewUrl, { overviewMember: '45678' }).record;
  const { saved } = applyCapture(initial.records, initial.history, record);
  assert.deepEqual(record.tierProgress, { year: 2026, mqd: 4299.5 });
  assert.equal(saved.after.awards.length, 2);
  assert.match(tierGapText('delta', record.tierProgress, record.account.tier), /Silver Medallion.*\$700\.5 MQD/);
  assert.equal(tierDeadline(record.tierProgress), '2026-12-31');
  assert.deepEqual(tierTicks('delta', 'mqd').map(({ at }) => at), [5000, 10000, 15000, 28000]);
  const zero = parse(html.replace(/>\$1,842<|>\$2,500<|>-\$42.50</g, '>--<'), DELTA.overviewUrl).record;
  assert.deepEqual(zero.tierProgress, { year: 2026, mqd: 0 });
  const partial = parse(html.replace('>$2,500<', '>Pending $2,500<'), DELTA.overviewUrl).record;
  assert.equal(partial.tierProgress, undefined);
  const missing = applyCapture(initial.records, initial.history, record);
  assert.equal(applyCapture(missing.records, missing.history, partial).saved.after.tierProgress.mqd, 4299.5);
});

test('Delta rejects a login page and a different member during the same refresh', () => {
  assert.equal(parse('<input type="password">').reason, 'login-needed');
  assert.equal(parse('', 'https://www.delta.com/skymiles/login').reason, 'not-account-page');
  assert.equal(parse(read('overview'), DELTA.overviewUrl, { overviewMember: '9999' }).reason, 'member-mismatch');
});

test('Delta preserves visible digits and associates a four-digit detail page with its five-digit overview', () => {
  const html = read('certificates');
  const withEnding = (ending) => html.replace('7312345678', `XXXX${ending}`);
  assert.equal(parse(withEnding('5678')).record.account.memberSuffix, '5678');
  assert.equal(parse(html.replace('7312345678', '5678')).record.account.memberSuffix, '5678');
  assert.equal(parse(withEnding('05678')).record.account.memberSuffix, '05678');
  assert.equal(parse(withEnding('5678'), DELTA.certificatesUrl, { overviewMember: '05678' }).record.accountKey, 'delta:05678');
  assert.equal(parse(withEnding('05678'), DELTA.certificatesUrl, { overviewMember: '5678' }).record.accountKey, 'delta:05678');
  assert.equal(parse(withEnding('15678'), DELTA.certificatesUrl, { overviewMember: '05678' }).reason, 'member-mismatch');
});

test('Delta travel rewards participate in reminders and exports', () => {
  const initial = applyCapture({}, [], parse(read('certificates')).record);
  const { records } = applyCapture(initial.records, initial.history, parse(read('overview'), DELTA.overviewUrl).record);
  const { notifications } = dueReminders({ records, settings: normalizeSettings({ syncPrograms: ['delta'] }), today });
  assert.ok(notifications.some(({ message }) => /CA\$175\.50.*2027-01-25/.test(message)));
  assert.ok(notifications.some(({ message }) => /Companion Certificate 完成旅行截止 2026-12-08/.test(message)));
  const csv = toCSV(records, today);
  assert.match(csv, /Delta Air Lines,尾号 45678,SkyMiles Member,28640/);
  assert.match(csv, /\$4299\.5 MQD/);
  assert.match(csv, /Delta eCredit CA\$175\.50/);
  assert.doesNotMatch(toCSV(maskRecords(records), today), /175\.50|45678|28640/);
});

test('with no status in the banner (November 2026), the tier comes from the header account panel', () => {
  // The header's account panel, as an outline of the real page showed it (text replaced).
  const header = `<idp-header><dialog class="pop-up"><section id="mach-core-account-summary-header">
    <div id="mach-core-account-summary-greeting">Hi Traveler</div>
    <div id="mach-core-account-summary-status">
      <span id="mach-core-account-summary-current-status-label">Current Status:</span>
      <span id="mach-core-account-summary-status-value">SkyMiles® Member</span>
      <span class="sr-only">Current Status: SkyMiles® Member</span>
    </div></section></dialog></idp-header>`;
  const overview = read('overview').replace(/<div>CURRENT STATUS:[^\n]*<\/div>\n/, '');
  assert.doesNotMatch(overview, /CURRENT STATUS/, 'the banner has no status line');
  assert.equal(parse(overview, DELTA.overviewUrl).record.account.tier, null, 'nothing else on the page says it');
  const { record } = parse(header + overview, DELTA.overviewUrl);
  assert.deepEqual(record.account, { memberSuffix: '45678', memberNumber: '7312345678', tier: 'SkyMiles Member', status: null });
  assert.equal(record.points.balance, 28640, 'member number and miles still come from the banner');
});
