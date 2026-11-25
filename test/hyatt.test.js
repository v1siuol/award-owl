import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { awardCategory, classifyAward, isActivityPage, isAwardsPage, isHyattUrl, parseHyattPage } from '../src/lib/hyatt.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const AWARDS_URL = 'https://www.hyatt.com/profile/en-US/awards?tab=current#top';
const TODAY = '2026-11-20';
const CAPTURED_AT = '2026-11-20T12:00:00.000Z';

test('URL checks', () => {
  assert.equal(isHyattUrl('https://www.hyatt.com/profile/en-US/awards'), true);
  assert.equal(isHyattUrl('https://world.hyatt.com/content/gp/en/rewards.html'), true);
  assert.equal(isHyattUrl('https://hyatt.com.evil.example/'), false);
  assert.equal(isHyattUrl('http://www.hyatt.com/'), false);
  assert.equal(isAwardsPage('https://www.hyatt.com/profile/zh-CN/awards'), true);
  assert.equal(isAwardsPage('https://www.hyatt.com/profile/en-US/account-activity'), false);
  assert.equal(isActivityPage('https://www.hyatt.com/profile/zh-CN/account-activity'), true);
  assert.equal(isActivityPage('https://www.hyatt.com/profile/en-US/awards'), false);
  assert.equal(isActivityPage('https://www.hyatt.com/loyalty/en-US'), false);
});

test('awards page with data-locator markup', () => {
  const res = parseHyattPage({ html: fixture('hyatt-awards.html'), url: AWARDS_URL, capturedAt: CAPTURED_AT, today: TODAY });
  assert.equal(res.ok, true);
  const r = res.record;
  assert.equal(res.diagnostics.strategy, 'locator');
  assert.deepEqual(r.account, { memberSuffix: '6789A', memberNumber: '123456789A', tier: 'Discoverist', status: 'Member since May 3, 2019' });
  assert.equal(r.accountKey, 'hyatt:6789A');
  assert.equal(r.points.balance, 1381);
  assert.equal(r.points.lastActivity, null, '"Member since" next to the balance is not points activity');
  assert.equal(r.points.expiresAt, null, 'awards page has no activity rows, so no inferred expiry');
  assert.equal(r.sourcePage, 'awards');
  assert.equal(r.url, 'https://www.hyatt.com/profile/en-US/awards', 'query and hash are dropped');
  assert.deepEqual(r.warnings, []);

  assert.deepEqual(
    r.awards.map((a) => [a.type, a.label, a.expiresAt]),
    [
      ['free-night', 'Category 1-4 Free Night Award', '2026-12-10'],
      ['free-night', 'Category 1-4 Free Night Award', '2026-12-10'],
      ['suite-upgrade', 'Suite Upgrade Award', '2027-02-28'],
      ['club-access', 'Club Access Award', null],
      ['guest-of-honor', 'Guest of Honor Award & Benefits', '2026-11-25'],
    ],
  );
  assert.notEqual(r.awards[0].id, r.awards[1].id, 'identical awards keep separate ids');
  assert.equal(r.awards[0].category, 'Category 1-4');
  assert.deepEqual(r.awards[2].details, ['Valid for up to 7 nights on a paid stay']);
  assert.equal(r.awards[3].expiresText, 'See award details');
  assert.ok(!JSON.stringify({ ...r, account: { ...r.account, memberNumber: null } }).includes('123456789A'), 'the whole member number is kept only for copying');
});

test('data-locator strings inside scripts and templates are ignored', () => {
  const html = `<span data-locator="type">Globalist</span>
    <h3 data-locator="description">Suite Upgrade Award</h3><p data-locator="expiration">Expires Feb 28, 2027</p>
    <script>const card = (label) => \`<h3 data-locator="description">\${label}</h3>\`;</script>
    <template><h3 data-locator="description">Template Award</h3></template>`;
  const res = parseHyattPage({ html, url: AWARDS_URL, today: TODAY });
  assert.deepEqual(res.record.awards.map((a) => a.label), ['Suite Upgrade Award']);
});

test('awards page without data-locator falls back to text', () => {
  const res = parseHyattPage({ html: fixture('hyatt-awards-no-locators.html'), url: AWARDS_URL, capturedAt: CAPTURED_AT, today: TODAY });
  assert.equal(res.ok, true);
  assert.equal(res.diagnostics.strategy, 'text');
  assert.equal(res.record.account.tier, 'Explorist');
  assert.equal(res.record.accountKey, 'hyatt:default');
  assert.deepEqual(
    res.record.awards.map((a) => [a.label, a.expiresAt]),
    [
      ['Category 1-7 Free Night Award', '2027-01-05'],
      ['Suite Upgrade Award', '2027-03-01'],
      ['Club Access Award', '2027-02-01'],
    ],
    'the "Status valid through" line must not become an award',
  );
  assert.ok(res.record.warnings.some((w) => w.includes('兜底')));
});

const ACTIVITY_URL = 'https://www.hyatt.com/profile/en-US/account-activity';

test('activity cards: only rows that moved points count', () => {
  const res = parseHyattPage({ html: fixture('hyatt-activity.html'), url: ACTIVITY_URL, capturedAt: CAPTURED_AT, today: TODAY });
  assert.equal(res.ok, true);
  const r = res.record;
  assert.equal(r.sourcePage, 'activity');
  assert.deepEqual(r.awards, []);
  assert.equal(r.points.balance, 1461);
  assert.equal(res.diagnostics.activityCards, 5);
  // Later rows that must not count: "Night Redeemed 1" (Nov 12) and a 0-point award stay (Nov 5-8).
  assert.equal(r.points.lastActivity, '2026-10-14');
  assert.equal(r.points.expiresAt, '2028-10-14');
  assert.equal(r.points.expiresInferred, true);
  assert.deepEqual(r.warnings, []);
});

test('activity cards: a stay range counts from its last day, redemptions count too', () => {
  const card = (date, label, value) =>
    `<div data-js="past-activity-card"><div>Stay</div><div>${date}</div><div>${label}</div><div><b>${value}</b></div></div>`;
  const header = '<div data-locator="type">Explorist</div><div data-locator="points-balance">9,000</div>';
  const parse = (cards) => parseHyattPage({ html: header + cards.join(''), url: ACTIVITY_URL, today: TODAY }).record.points;
  assert.equal(parse([card('Dec 30, 2025 - Jan 2, 2026', 'Points', '3,100')]).lastActivity, '2026-01-02');
  assert.equal(parse([card('Mar 3, 2026', 'Points', '-25,000'), card('Feb 1, 2026', 'Points', '700')]).lastActivity, '2026-03-03');
  assert.equal(parse([card('2026年10月14日', '积分', '500')]).lastActivity, '2026-10-14', 'zh-CN page');
  assert.equal(parse([card('Dec 1, 2026', 'Points', '500')]).lastActivity, null, 'a future date is not activity');
  const none = parseHyattPage({ html: header + card('Oct 1, 2026', 'Night Redeemed', '1'), url: ACTIVITY_URL, today: TODAY });
  assert.equal(none.record.points.expiresAt, null);
  assert.ok(none.record.warnings.some((w) => w.includes('推算不了')));
});

test('activity page without cards falls back to text, ignoring bare numbers', () => {
  const res = parseHyattPage({ html: fixture('hyatt-activity-no-cards.html'), url: ACTIVITY_URL, capturedAt: CAPTURED_AT, today: TODAY });
  assert.equal(res.ok, true);
  assert.equal(res.record.points.lastActivity, '2026-10-30', 'a signed amount counts; future promo dates are ignored');
  assert.ok(res.record.warnings.some((w) => w.includes('兜底')));

  const html = `<div data-locator="type">Explorist</div>
    <p>Member since Jan 5, 2026</p><p>1,461</p>
    <p>Jun 1, 2026</p><p>Stay</p><p>2</p>
    <p>May 2, 2026</p><p>Bonus</p><p>+800</p>`;
  const r = parseHyattPage({ html, url: ACTIVITY_URL, today: TODAY }).record;
  assert.equal(r.points.lastActivity, '2026-05-02', '"Member since" and a bare "2" do not count');
});

test('other pages never infer points activity', () => {
  const html = fixture('hyatt-activity.html');
  for (const url of ['https://www.hyatt.com/profile/en-US/account-overview', AWARDS_URL]) {
    const r = parseHyattPage({ html, url, today: TODAY }).record;
    assert.equal(r.points.lastActivity, null, url);
  }
});

test('My Awards with no awards is a valid empty list, not a warning', () => {
  const html = `<div data-locator="type">Discoverist</div><div data-locator="points-balance">812</div>
    <div data-locator="status">Member since May 3, 2019</div><div data-locator="member-number">123456789A</div>
    <main><p>To review your redeemed awards and gifting history, visit Account Activity.</p>
    <p>There are no awards currently available on your account.</p></main>`;
  const res = parseHyattPage({ html, url: AWARDS_URL, today: TODAY });
  assert.equal(res.ok, true);
  assert.deepEqual(res.record.awards, []);
  assert.equal(res.record.noAwards, true);
  assert.deepEqual(res.record.warnings, []);
});

test('an inferred expiry already in the past is flagged', () => {
  const html = `<div data-locator="type">Discoverist</div><div data-locator="points-balance">812</div>
    <div data-js="past-activity-card"><div>Jan 3, 2024</div><div>Points</div><div>500</div></div>`;
  const r = parseHyattPage({ html, url: ACTIVITY_URL, today: TODAY }).record;
  assert.equal(r.points.expiresAt, '2026-01-03');
  assert.ok(r.warnings.some((w) => w.includes('已经过了')));
});

test('empty or unrelated pages are rejected', () => {
  assert.equal(parseHyattPage({ html: '', url: AWARDS_URL, today: TODAY }).ok, false);
  const res = parseHyattPage({ html: '<html><body><p>Sign in to your account</p></body></html>', url: AWARDS_URL, today: TODAY });
  assert.equal(res.ok, false);
  assert.match(res.error, /登录/);
});

test('award classification', () => {
  assert.equal(classifyAward('Free Night Award (Category 1-7)'), 'free-night');
  assert.equal(classifyAward('Suite Upgrade Award'), 'suite-upgrade');
  assert.equal(classifyAward('Club Lounge Access'), 'club-access');
  assert.equal(classifyAward('FIND Experience Credit'), 'other');
  assert.equal(classifyAward('Club Access Award'), 'club-access');
  assert.equal(classifyAward('Guest of Honour'), 'guest-of-honor');
  assert.equal(classifyAward('Free Parking Award'), 'parking');
  assert.equal(awardCategory('Cat 1–4 Free Night'), 'Category 1-4');
  assert.equal(awardCategory('Ultimate Free Night Award'), 'Ultimate');
  assert.equal(awardCategory('Suite Upgrade Award'), null);
});
