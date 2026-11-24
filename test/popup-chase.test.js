// The popup's Chase card, rendered in a DOM (jsdom) from a dashboard built the way the worker
// builds it: card names and endings, the total, the Freedom quarterly rows, a card gone from the
// list, and hidden numbers. The popup modules touch `document` when they load, so the page is set
// up for the whole file before they are imported.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { JSDOM } from 'jsdom';

import { buildDashboard, normalizeSettings } from '../src/lib/store.js';

const { window } = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://award-owl.test/src/popup/popup.html' });
for (const name of ['document', 'window', 'Node', 'CSS', 'localStorage', 'getComputedStyle']) {
  const value = name === 'window' ? window : name === 'getComputedStyle' ? window.getComputedStyle.bind(window) : window[name];
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
globalThis.CSS ??= { escape: (text) => String(text).replace(/["\\]/g, '\\$&') };
globalThis.chrome = { runtime: { sendMessage: async () => ({ ok: false }) } };
const { accountsView } = await import('../src/popup/views/accounts.js');
const { ui } = await import('../src/popup/ui.js');

const TODAY = '2026-11-22';
const AT = '2026-11-22T12:00:00.000Z';
const card = (ending, balance, extra = {}) => ({
  program: 'chase', programName: 'Chase Ultimate Rewards', accountKey: `chase:${ending}`,
  account: { memberSuffix: ending, tier: null, status: null },
  points: { balance, lastActivity: null, expiresAt: null, expiresInferred: false },
  awards: [], sourcePage: 'overview', capturedAt: AT, chaseGroupAt: AT, ...extra,
});
const records = Object.fromEntries([
  card('0075', 1_250, { chaseCardName: 'Freedom Flex', chaseQuarterlyCard: true,
    chaseQuarterlyCategories: { quarter: '2026 Q4', text: 'Example stores' },
    chaseQuarterlyProgress: { unit: 'cash', value: 12.34, quarter: '2026 Q4', capturedAt: AT } }),
  card('2468', 36_842, { chaseCardName: 'Sapphire Preferred' }),
  card('6004', 300, { chaseCardName: 'Freedom', chaseQuarterlyCard: true }),
  card('7777', 50, { chaseQuarterlyCard: true }),
  card('1111', 999, { chaseCardName: 'Freedom Unlimited', chaseMissingSince: '2026-11-01T00:00:00.000Z' }),
].map((record) => [record.accountKey, record]));

function render({ masked = false } = {}) {
  ui.dashboard = { ...buildDashboard(records, normalizeSettings({ syncPrograms: ['chase'] }), TODAY), today: TODAY };
  ui.masked = masked;
  const view = accountsView();
  // An element's text, a space between its parts (the popup lays them out side by side).
  const text = (node) => (node ? [...node.childNodes].map((child) => child.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ') : null);
  const rows = [...view.querySelectorAll('.chase-cards > li')];
  return {
    view,
    total: view.textContent,
    lines: rows.map((row) => text(row.querySelector('.chase-card-line'))),
    names: rows.map((row) => text(row.querySelector('.chase-card-name'))),
    quarters: rows.map((row) => text(row.querySelector('.flex-quarter'))),
    bars: rows.map((row) => row.querySelector('progress')),
  };
}

test("each Chase card shows its name and ending, and the total leaves out a card gone from the list", () => {
  const { view, total, lines, names } = render();
  assert.equal(view.querySelectorAll('article.account').length, 1, 'one card for the sign-in');
  assert.match(total, /38,442/, '1,250 + 36,842 + 300 + 50, without the 999 of the card gone');
  // Listed by ending.
  assert.deepEqual(names, ['Freedom Flex', 'Freedom Unlimited', 'Sapphire Preferred', 'Freedom', null]);
  assert.deepEqual(lines, ['Freedom Flex 尾号 0075 1,250', 'Freedom Unlimited 尾号 1111 已不在列表', 'Sapphire Preferred 尾号 2468 36,842',
    'Freedom 尾号 6004 300', '尾号 7777 50']);
});

test('every Freedom card has its quarter: the progress read, 待同步 without one, and "Freedom" when Chase gave no name', () => {
  const { quarters, bars } = render();
  assert.deepEqual(quarters, ['Q4 5% 返现 $12.34 / $75 Example stores', null, 'Chase Travel 酒店额度 待同步', 'Q4 5% 待同步', 'Freedom · Q4 5% 待同步'],
    'none for a card gone from the list, nor for a card without quarterly categories; the Sapphire Preferred\'s hotel credit, not read yet');
  const [categories] = render().view.querySelectorAll('.quarter-categories');
  assert.deepEqual([categories.textContent, categories.dataset.tip], ['Example stores', 'Example stores'], 'the categories on a line of their own, whole on hover');
  assert.deepEqual([bars[0]?.getAttribute('value'), bars[0]?.getAttribute('max')], ['12.34', '75']);
  assert.equal(bars.filter(Boolean).length, 1, 'a bar only where there is progress');
});

test("a Sapphire Preferred's hotel credit: what is used of the year's, the time left, 已用完 once all is, 待同步 past the year", () => {
  const sapphire = records['chase:2468'];
  const credit = (earned, renewsAt = '2027-07-28') => ({ chaseHotelCredit: { earned, max: 100, renewsAt, capturedAt: '2026-11-22T12:00:00.000Z', entries: [] } });
  const row = () => render().view.querySelectorAll('.chase-cards > li')[2].querySelector('.credit-meter, .flex-quarter');
  const text = (node) => node.textContent.replace(/\s+/g, ' ').trim();
  try {
    sapphire.credits = credit(40);
    assert.equal(text(row()), 'Chase Travel 酒店额度 剩 8 个月 6 天$40.00 / $100');
    assert.equal(row().querySelector('.badge').dataset.tip, '2027-07-28 截止');
    assert.equal(row().querySelector('progress').getAttribute('value'), '40');
    sapphire.credits = credit(100);
    assert.equal(text(row()), 'Chase Travel 酒店额度 已用完$100.00 / $100');
    assert.ok(row().classList.contains('ok'));
    sapphire.credits = credit(100, '2026-11-01');
    assert.equal(text(row()), 'Chase Travel 酒店额度待同步', 'a new year: read again');
    assert.doesNotMatch(text(render({ masked: true }).view.querySelectorAll('.chase-cards > li')[2]), /\$40|\$100\.00/);
  } finally {
    delete sapphire.credits;
    ui.masked = false;
  }
});

test('hidden numbers hide balances and progress but keep the card names', () => {
  const { total, lines, quarters, bars } = render({ masked: true });
  assert.doesNotMatch(`${total} ${lines.join(' ')} ${quarters.join(' ')}`, /36,842|1,250|12\.34|0075|2468/);
  assert.match(lines[2], /^Sapphire Preferred /);
  assert.equal(bars.filter(Boolean).length, 0);
});
