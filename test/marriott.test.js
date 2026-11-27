import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { isMarriottUrl, isOverviewPage, parseMarriottPage } from '../src/lib/marriott.js';
import { ALL_ORIGINS, PROGRAMS, programById, programFor } from '../src/lib/programs.js';
import { applyCapture } from '../src/lib/store.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const OVERVIEW = 'https://www.marriott.com/loyalty/myAccount/default.mi';
const TODAY = '2026-11-20';
const CAPTURED_AT = '2026-11-20T12:00:00.000Z';

test('Marriott URL checks', () => {
  assert.equal(isMarriottUrl('https://www.marriott.com/default.mi'), true);
  assert.equal(isMarriottUrl('https://marriott.com.evil.example/'), false);
  assert.equal(isMarriottUrl('http://www.marriott.com/'), false);
  assert.equal(isOverviewPage(OVERVIEW), true);
  assert.equal(isOverviewPage('https://www.marriott.com/loyalty/myAccount/default'), true);
  assert.equal(isOverviewPage('https://www.marriott.com/loyalty/myAccount/activity.mi'), false);
});

test('overview with the Awards panel open', () => {
  const res = parseMarriottPage({ html: fixture('marriott-overview.html'), url: `${OVERVIEW}?x=1`, capturedAt: CAPTURED_AT, today: TODAY });
  assert.equal(res.ok, true);
  const r = res.record;
  assert.equal(r.program, 'marriott');
  assert.equal(r.accountKey, 'marriott:56789');
  assert.deepEqual(r.account, { memberSuffix: '56789', memberNumber: '123456789', tier: 'Gold Elite', status: null }, 'the benefits list of all tiers is ignored');
  assert.deepEqual(r.points, { balance: 87250, lastActivity: '2026-03-03', expiresAt: '2028-03-03', expiresInferred: false });
  assert.equal(r.sourcePage, 'awards');
  assert.equal(r.url, OVERVIEW);
  assert.deepEqual(
    r.awards.map((a) => [a.type, a.label, a.category, a.expiresAt]),
    [
      ['free-night', 'Free Night Award valued up to 35K pts: Boundless Anniversary', '35K', '2027-08-14'],
      ['free-night', 'Free Night Award valued up to 85K pts: Brilliant Anniversary', '85K', '2026-12-02'],
      ['suite-upgrade', 'Nightly Upgrade Award', null, '2027-01-31'],
    ],
  );
  assert.deepEqual(r.warnings, []);
  assert.ok(!JSON.stringify({ ...r, account: { ...r.account, memberNumber: null } }).includes('123456789'), 'the whole member number is kept only for copying');
});

test('overview without the Awards panel keeps the stored awards', () => {
  const html = fixture('marriott-overview.html').replace(/<div data-component-name="m-ui-library-Modal"[\s\S]*<\/div>\s*<\/body>/, '</body>');
  const res = parseMarriottPage({ html, url: OVERVIEW, capturedAt: CAPTURED_AT, today: TODAY });
  assert.equal(res.ok, true);
  assert.equal(res.record.sourcePage, 'other');
  assert.equal(res.record.points.expiresAt, '2028-03-03');
  assert.ok(res.record.warnings.some((w) => w.includes('Awards 面板')));

  let state = applyCapture({}, {}, parseMarriottPage({ html: fixture('marriott-overview.html'), url: OVERVIEW, capturedAt: CAPTURED_AT, today: TODAY }).record);
  state = applyCapture(state.records, state.series, res.record);
  assert.equal(state.records['marriott:56789'].awards.length, 3);
});

test('balance stays within its node and uses the live snapshot when present', () => {
  const html = fixture('marriott-overview.html').replace('>87,250</span>', '></span><span>5,000 bonus points</span>');
  const parse = (pointsBalance) => parseMarriottPage({ html, url: OVERVIEW, today: TODAY, pointsBalance }).record;
  assert.equal(parse().points.balance, null, 'numbers next to an empty balance are ignored');
  assert.equal(parse(87250).points.balance, 87250);
  assert.equal(parse(0).points.balance, 0, 'a zero balance remains valid');

  const previous = applyCapture({}, {}, parse(87250));
  const next = applyCapture(previous.records, previous.series, parse(null));
  assert.equal(next.saved.after.points.balance, 87250, 'a missing reading keeps a saved balance');
  assert.ok(parse(null).warnings.includes('没读到积分余额。'));
});

test("an Awards panel is an empty list only when each of its sections says so", () => {
  // Two sections as the live panel has them (id="…_body"), with Marriott's empty message, or still without rows.
  const panel = (free, suite) => fixture('marriott-overview.html').replace(/<div class="nights-wrapper[\s\S]*?<\/div><\/div>\s*/g, '')
    .replace('<button type="button">Close</button>', `<div id="free-night-awards_body">${free}</div><div id="suite-night-awards_body">${suite}</div><button type="button">Close</button>`);
  const empty = '<div data-testid="empty-awards-instruction"><p>Members with free night awards see them here.</p></div>';
  const r = parseMarriottPage({ html: panel(empty, empty), url: OVERVIEW, today: TODAY }).record;
  assert.deepEqual([r.awards, r.sourcePage, r.noAwards], [[], 'awards', true]);

  // Opened before its rows came in: the list last read stays.
  const before = applyCapture({}, {}, parseMarriottPage({ html: fixture('marriott-overview.html'), url: OVERVIEW, capturedAt: CAPTURED_AT, today: TODAY }).record);
  for (const [free, suite] of [['', ''], ['', empty]]) {
    const loading = parseMarriottPage({ html: panel(free, suite), url: OVERVIEW, capturedAt: '2026-12-01T12:00:00.000Z', today: TODAY }).record;
    assert.deepEqual([loading.sourcePage, loading.noAwards], ['other', false]);
    assert.ok(loading.warnings.includes('Awards 面板里的券还没加载出来，券列表保持上次的结果。'));
    assert.equal(applyCapture(before.records, before.series, loading).saved.after.awards.length, 3);
  }
});

test('a signed-out or unrelated Marriott page is rejected', () => {
  const res = parseMarriottPage({ html: '<html><body><div data-testid="common-static-SignInDrawer">Sign In or Join</div></body></html>', url: OVERVIEW, today: TODAY });
  assert.equal(res.ok, false);
  assert.match(res.error, /登录/);
});

test('a newer Marriott capture replaces the shown expiry even without a last-activity date', () => {
  const first = parseMarriottPage({ html: fixture('marriott-overview.html'), url: OVERVIEW, capturedAt: CAPTURED_AT, today: TODAY }).record;
  let state = applyCapture({}, {}, first);
  state = applyCapture(state.records, state.series, {
    ...first,
    capturedAt: '2026-12-01T12:00:00.000Z',
    points: { balance: 90000, lastActivity: null, expiresAt: '2028-11-30', expiresInferred: false },
  });
  assert.equal(state.records['marriott:56789'].points.expiresAt, '2028-11-30');
});

test('programs registry', () => {
  assert.deepEqual(PROGRAMS.map((p) => p.id), ['hyatt', 'marriott', 'hilton', 'ihg', 'united', 'delta', 'american', 'alaska', 'aeroplan', 'cathay', 'jal', 'bilt', 'chase', 'discover', 'boa', 'amex']);
  assert.deepEqual(ALL_ORIGINS, ['https://*.hyatt.com/*', 'https://*.marriott.com/*', 'https://*.hilton.com/*', 'https://*.ihg.com/*', 'https://www.united.com/*', 'https://www.delta.com/*', 'https://www.aa.com/*', 'https://www.alaskaair.com/*', 'https://www.aircanada.com/*', 'https://www.cathaypacific.com/*', 'https://www.jal.co.jp/*', 'https://www121.jal.co.jp/*', 'https://jallogin.jal.co.jp/*', 'https://www.bilt.com/*', 'https://ultimaterewardspoints.chase.com/*', 'https://secure.chase.com/*', 'https://myaccounts.capitalone.com/*', 'https://secure.bankofamerica.com/*', 'https://global.americanexpress.com/*']);
  assert.equal(programFor('https://www.marriott.com/default.mi').id, 'marriott');
  assert.equal(programFor('https://www.hyatt.com/loyalty/en-US').id, 'hyatt');
  assert.equal(programFor('https://example.com/'), null);
  const marriott = programById('marriott');
  assert.equal(marriott.isAccountPage(OVERVIEW), true);
  assert.ok(marriott.readOptions(OVERVIEW).open, 'the overview needs the Awards button clicked');
  assert.match('Awards2', new RegExp(marriott.readOptions(OVERVIEW).open[0].text, 'i'), 'button text runs into the count');
  assert.doesNotMatch('Awards and Benefits', new RegExp(marriott.readOptions(OVERVIEW).open[0].text, 'i'));
  assert.equal(programById('hyatt').readOptions('https://www.hyatt.com/profile/en-US/account-activity').maxClicks, 3);
});

test('Marriott tier: lifetime prefix, fallback to the own-benefits heading, warning without the member number', () => {
  const base = fixture('marriott-overview.html');
  const parse = (html) => parseMarriottPage({ html, url: OVERVIEW, today: TODAY }).record;
  assert.equal(parse(base.replace('>Gold Elite</h2>', '>Lifetime Platinum Elite</h2>')).account.tier, 'Platinum Elite');

  const noHeading = base.replace('<h2 data-component-name="a-ui-library-Heading" data-testid="ui-library-Heading" class="t-subtitle-l mb-1">Gold Elite</h2>', '');
  assert.equal(parse(noHeading).account.tier, null, 'the carousel listing every tier is not used');
  const withOwnSection = noHeading.replace('<p>Offer ends', '<h3>Titanium Elite Exclusive Benefits</h3><p>Offer ends');
  assert.equal(parse(withOwnSection).account.tier, 'Titanium Elite');

  const r = parse(noHeading);
  const warning = r.warnings.find((w) => w.includes('会籍'));
  assert.ok(warning);
  assert.ok(!warning.includes('123456789'), 'the warning never carries the member number');
});
