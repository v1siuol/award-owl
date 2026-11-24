// The popup's 「添加账户」 list and the cards' menus, rendered in a DOM (jsdom) from a dashboard built
// the way the worker builds it: each site with what is stored for it and a sign-in to another
// account, and a Chase sign-in's own menu beside its cards' menus. The popup modules touch
// `document` when they load, so the page is set up for the whole file before they are imported.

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
const { addAccountView } = await import('../src/popup/views/add-account.js');
const { placeAccountMenu } = await import('../src/popup/views/account.js');
const { ui } = await import('../src/popup/ui.js');

const TODAY = '2026-11-22';
const AT = '2026-11-22T12:00:00.000Z';
const account = (program, suffix, extra = {}) => ({
  program, programName: { chase: 'Chase Ultimate Rewards', discover: 'Discover', hyatt: 'World of Hyatt', marriott: 'Marriott Bonvoy' }[program],
  accountKey: `${program}:${suffix}`, account: { memberSuffix: suffix, tier: null, status: null },
  points: { balance: 100, lastActivity: null, expiresAt: null, expiresInferred: false },
  awards: [], sourcePage: 'overview', capturedAt: AT, ...extra,
});
const records = Object.fromEntries([
  account('chase', '0075', { chaseGroupAt: AT }),
  account('chase', '2468', { chaseGroupAt: AT }),
  account('hyatt', '1111A'),
  account('hyatt', '2222B'),
].map((record) => [record.accountKey, record]));
const settings = normalizeSettings({ syncPrograms: ['hyatt', 'marriott', 'chase'] });
const text = (node) => node.textContent.replace(/\s+/g, ' ').trim();

function show(view) {
  document.body.replaceChildren(view);
  return view;
}

test('the Discover card shows this quarter only and masks both the number and the progress bar', () => {
  const active = { categories: 'Restaurants', status: 'active', quarter: '2026 Q4', earned: 18.42, cap: 75, capturedAt: AT };
  const render = (progress, { masked = false, today = TODAY, eligible } = {}) => {
    const record = account('discover', '4321', { discoverQuarterly: progress, discoverQuarterlyCard: eligible,
      credits: { discoverRewards: { balance: { amount: 85.43, currency: 'USD' }, capturedAt: AT } } });
    ui.dashboard = { ...buildDashboard({ [record.accountKey]: record }, normalizeSettings({ syncPrograms: ['discover'] }), today), today };
    ui.masked = masked;
    return show(accountsView()).querySelector('article.account');
  };
  assert.equal(render(undefined).querySelector('.flex-quarter'), null);
  assert.equal(render({ ...active, status: 'ineligible' }).querySelector('.flex-quarter'), null);
  assert.match(text(render(undefined, { eligible: true })), /Q4 5%待同步/);
  const card = render(active);
  assert.equal(card.querySelector('progress').value, 18.42);
  assert.equal(card.querySelector('progress').max, 75);
  assert.match(text(card), /Q4 5%\$18\.42 \/ \$75/, 'the bar says it is cash back');
  assert.match(text(card), /Discover Rewards\$85\.43/);
  const categories = card.querySelector('.quarter-categories');
  assert.deepEqual([categories.textContent, categories.dataset.tip], ['Restaurants', 'Restaurants'], 'on a line of their own, whole on hover');
  assert.doesNotMatch(text(render(active, { today: '2027-01-01' })), /Restaurants/);
  assert.doesNotMatch(text(card), /积分/);
  assert.match(text(render({ ...active, status: 'inactive' })), /待激活/);
  assert.match(text(render(active, { today: '2027-01-01' })), /Q1 5%待同步/);
  const masked = render(active, { masked: true });
  assert.equal(masked.querySelector('progress'), null);
  assert.doesNotMatch(text(masked), /85\.43|18\.42|4321/);
  ui.masked = false;
});

test("an Amex card shows this month's credit and the days left in the month; an earlier month's bar waits for a read", () => {
  const credits = [{ name: '$300 Brilliant Dining Credit', value: 10, max: 25, month: '2026-11', capturedAt: AT }];
  const render = (today) => {
    const record = account('amex', '12345', { programName: 'Amex Marriott Bonvoy Brilliant', amexCredits: credits });
    ui.dashboard = { ...buildDashboard({ [record.accountKey]: record }, normalizeSettings({ syncPrograms: ['amex'] }), today), today };
    return text(show(accountsView()).querySelector('article.account'));
  };
  const now = render(TODAY);
  assert.match(now, /Brilliant Dining Credit 剩 8 天\$10\.00 \/ \$25$/, 'November 22 to 30');
  assert.doesNotMatch(now, /积分|今年|月/);
  assert.ok(document.querySelector('.credit-meter').classList.contains('soon'));
  assert.match(render('2026-11-30'), /Brilliant Dining Credit 今天截止\$10\.00/);
  assert.ok(document.querySelector('.credit-meter').classList.contains('critical'), 'the last week is red');
  assert.match(render('2026-12-01'), /Brilliant Dining Credit 剩 30 天待同步/);
  credits[0].value = 25;
  assert.match(render(TODAY), /Brilliant Dining Credit 已用完\$25\.00 \/ \$25$/);
  assert.ok(document.querySelector('.credit-meter').classList.contains('ok'));
});

test('an award that expired within 30 days stays on the card, greyed with its date, after the current ones; older ones are dropped', () => {
  const award = (id, expiresAt) => ({ id, type: 'free_night', label: `Award ${id}`, expiresAt, details: [] });
  const record = account('marriott', '56789', { awardsCapturedAt: AT,
    awards: [award('gone', '2026-10-22'), award('lately', '2026-10-23'), award('current', '2027-07-12')] });
  ui.dashboard = { ...buildDashboard({ [record.accountKey]: record }, settings, TODAY), today: TODAY };
  const rows = [...show(accountsView()).querySelectorAll('article.account .award')];
  assert.deepEqual(rows.map((row) => [row.dataset.id, row.classList.contains('expired')]),
    [['current', false], ['lately', true]]);
  assert.match(text(rows[1]), /到期 2026-10-23.*已过期/);
  assert.doesNotMatch(text(document.body), /另有/);
});

test('「添加账户」 opens a list of the sites: what each has, and a sign-in to another account', () => {
  ui.page = 'main';
  ui.dashboard = { ...buildDashboard(records, settings, TODAY), today: TODAY };
  ui.addingAccount = false;
  assert.equal(text(show(addAccountView())), '＋ 添加账户');

  ui.addingAccount = true;
  ui.loginWaits = { marriott: { status: 'waiting', another: true, from: [], tabId: 9, expiresAt: Date.now() + 60_000 } };
  const rows = [...show(addAccountView()).querySelectorAll('.list-row')]
    .map((row) => [...row.querySelector('.site-label').childNodes].map(text).concat(text(row.lastElementChild)));
  assert.deepEqual(rows, [
    ['World of Hyatt', '2 个账户', '登录另一个'],
    ['Marriott Bonvoy', '还没有账户', '等待登录…'],
    ['Chase Ultimate Rewards', '尾号 0075 等 2 张卡', '登录另一个'],
  ]);
  ui.loginWaits = null;
  ui.addingAccount = false;

  // Before the first capture the start card says what to do instead.
  ui.dashboard = { ...buildDashboard({}, settings, TODAY), today: TODAY };
  assert.equal(addAccountView(), null);
});

test("a Chase sign-in has its own menu: another sign-in, or deleting its cards; a card's line deletes only that card", () => {
  ui.dashboard = { ...buildDashboard(records, settings, TODAY), today: TODAY };
  const view = show(accountsView());
  const keys = [...view.querySelectorAll('[data-account-menu]')].map((button) => button.dataset.accountMenu);
  assert.equal(new Set(keys).size, keys.length, 'every menu has its own key');
  const menu = (key) => {
    ui.openMenu = key;
    placeAccountMenu();
    return [...document.querySelectorAll('.account-menu button')].map(text);
  };
  assert.deepEqual(menu(keys.find((key) => key.startsWith('group@chase:'))), ['登录另一个账户', '删除这组卡']);
  assert.deepEqual(menu('chase:2468'), ['删除这条记录']);
  assert.deepEqual(menu('hyatt:1111A'), ['登录另一个账户', '删除这条记录']);
  ui.openMenu = null;
  placeAccountMenu();
});
