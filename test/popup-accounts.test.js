// The popup's account cards and their menus, rendered in a DOM (jsdom) from a dashboard built the
// way the worker builds it: a sign-in to another account in a card's menu, and a Chase sign-in's
// own menu beside its cards' menus. The popup modules touch
// `document` when they load, so the page is set up for the whole file before they are imported.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { JSDOM } from 'jsdom';

import { buildDashboard, normalizeSettings } from '../src/lib/store.js';

const { window } = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://award-owl.test/src/popup/popup.html' });
for (const name of ['document', 'window', 'Node', 'NodeFilter', 'CSS', 'localStorage', 'getComputedStyle']) {
  const value = name === 'window' ? window : name === 'getComputedStyle' ? window.getComputedStyle.bind(window) : window[name];
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
globalThis.CSS ??= { escape: (text) => String(text).replace(/["\\]/g, '\\$&') };
const sent = []; // what the popup sent the worker
globalThis.chrome = { runtime: { sendMessage: async (msg) => { sent.push(msg); return { ok: false }; } } };
const { accountsView } = await import('../src/popup/views/accounts.js');
const { cardIndexView, placeCardIndex } = await import('../src/popup/views/card-index.js');
const { placeAccountMenu } = await import('../src/popup/views/account.js');
const { h, markMasks } = await import('../src/popup/dom.js');
const { reportAwardsRender } = await import('../src/popup/diagnostics.js');
const { showError, ui } = await import('../src/popup/ui.js');

const TODAY = '2026-11-22';
const AT = '2026-11-22T12:00:00.000Z';
const account = (program, suffix, extra = {}) => ({
  program, programName: { chase: 'Chase Ultimate Rewards', discover: 'Discover', hyatt: 'World of Hyatt', marriott: 'Marriott Bonvoy' }[program],
  accountKey: `${program}:${suffix}`, account: { memberSuffix: suffix, tier: null, status: null },
  points: { balance: 100, lastActivity: null, expiresAt: null, expiresInferred: false },
  awards: [], sourcePage: 'overview', capturedAt: AT, ...extra,
});
const records = Object.fromEntries([
  account('chase', '0075', { groupAt: AT }),
  account('chase', '2468', { groupAt: AT }),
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
  assert.doesNotMatch(text(masked), /85\.43|18\.42|4321|尾号/);
  assert.match(text(masked), /Q4 5%\$••• \/ \$75/, 'the cap is the card\'s, not the member\'s');
  ui.masked = false;
});

test("an airline's or hotel's card copies the whole member number by its own button, and still shows the ending; a bank card has none", () => {
  const hyatt = account('hyatt', '6789A', { account: { memberSuffix: '6789A', memberNumber: '123456789A', tier: null, status: null } });
  const all = { ...records, [hyatt.accountKey]: hyatt };
  ui.dashboard = { ...buildDashboard(all, settings, TODAY), today: TODAY };
  ui.masked = false;
  const cards = Object.fromEntries([...show(accountsView()).querySelectorAll('article.account')].map((card) => [card.dataset.key, card]));
  const member = cards['hyatt:6789A'].querySelector('.acc-member');
  assert.equal(text(member), '尾号 6789A', 'the card shows the ending only');
  assert.equal(member.querySelector('button.copy-member').getAttribute('aria-label'), '复制 World of Hyatt 完整会员号');
  assert.doesNotMatch(text(document.body), /123456789A/);
  assert.equal(cards['hyatt:1111A'].querySelector('button.copy-member'), null, 'no whole number read, nothing to copy');
  assert.equal(document.querySelectorAll('button.copy-member').length, 1, 'Chase cards have none');
  ui.masked = true;
  try {
    assert.equal(show(accountsView()).querySelectorAll('button.copy-member').length, 0, 'none while numbers are hidden');
  } finally {
    ui.masked = false;
  }
});

test('Bilt Cash says its dates are in the App, since the site shows none; not under a zero balance', () => {
  const bilt = (amount) => account('bilt', '12345', { programName: 'Bilt Rewards', credits: { biltCash: { balance: { amount, currency: 'USD' }, capturedAt: AT } } });
  for (const [amount, note] of [[12.4, true], [0, false]]) {
    ui.dashboard = { ...buildDashboard({ 'bilt:12345': bilt(amount) }, normalizeSettings({ syncPrograms: ['bilt'] }), TODAY), today: TODAY };
    const card = show(accountsView()).querySelector('article.account');
    const box = [...card.querySelectorAll('.stats > div')].find((stat) => stat.querySelector('dt')?.textContent.startsWith('Bilt Cash'));
    const line = box?.querySelector('.expiry .info') ?? null;
    assert.equal(line?.textContent ?? null, note ? '到期日在 App 里' : null, `balance ${amount}`);
    if (note) assert.match(line.dataset.tip, /第 12 个月的月底到期.*不提醒 Bilt Cash 到期/);
  }
});

test('hidden numbers: no member endings, accounts of one site told apart as 账户 1 / 2, and a batch of PlusPoints is a balance', () => {
  const united = account('united', '23456', { programName: 'United MileagePlus', credits: { plusPoints: { balance: 80, capturedAt: AT,
    entries: [{ id: 'p', type: 'plus-points', label: 'PlusPoints', quantity: 40, expiresAt: '2027-01-31' }] },
  clubPasses: { capturedAt: AT, entries: [{ id: 'c', type: 'club-pass', label: 'United Club 单次通行证', quantity: 1, expiresAt: '2027-01-31' }] } } });
  const all = { ...records, [united.accountKey]: united };
  ui.dashboard = { ...buildDashboard(all, normalizeSettings({ syncPrograms: ['hyatt', 'united'] }), TODAY), today: TODAY };
  ui.masked = true;
  try {
    const cards = Object.fromEntries([...show(accountsView()).querySelectorAll('article.account')].map((card) => [card.dataset.key, card]));
    assert.deepEqual(['hyatt:1111A', 'hyatt:2222B', 'united:23456'].map((key) => cards[key].querySelector('.acc-member')?.textContent ?? null),
      ['账户 1', '账户 2', null], 'one account of a site needs no name');
    assert.match(text(cards['united:23456']), /PlusPoints ••• 点.*United Club 单次通行证 1 张/);
    assert.doesNotMatch(text(document.body), /尾号|40 点|1111A|23456/);
    // Drawn as grey bars: each run of dots in a span of its own, the text unchanged.
    const before = text(document.body);
    markMasks(document.body);
    assert.equal(text(document.body), before);
    assert.ok([...document.querySelectorAll('.mask')].every((el) => /^•+$/.test(el.textContent)));
    assert.equal(cards['united:23456'].querySelector('.award-value .mask')?.textContent, '•••');
    // A text box keeps its dots as they are (a textarea shows only its own text).
    const box = document.body.appendChild(document.createElement('textarea'));
    box.textContent = '"•••• •99999"';
    markMasks(document.body);
    assert.equal(box.value, '"•••• •99999"');
    assert.equal(box.querySelector('.mask'), null);
    // Numbered in the order the cards are shown: the user put the second Hyatt account first.
    localStorage.setItem('accountOrder', JSON.stringify(['hyatt:2222B', 'hyatt:1111A']));
    const reordered = Object.fromEntries([...show(accountsView()).querySelectorAll('article.account')].map((card) => [card.dataset.key, card]));
    assert.deepEqual(['hyatt:2222B', 'hyatt:1111A'].map((key) => reordered[key].querySelector('.acc-member')?.textContent), ['账户 1', '账户 2']);
  } finally {
    ui.masked = false;
    localStorage.removeItem('accountOrder');
  }
});

test('the debug log gets one awards line for every site, sent again only when it changes, and the errors the popup shows', () => {
  const award = (id, expiresAt) => ({ id, type: 'free-night', label: `Award ${id}`, expiresAt, details: [] });
  const hyatt = account('hyatt', '1111A', { awards: [award('a', '2026-12-01'), award('b', '2026-11-19')], awardsCapturedAt: AT });
  const marriott = account('marriott', '2222B');
  const dashboard = { ...buildDashboard({ [hyatt.accountKey]: hyatt, [marriott.accountKey]: marriott }, settings, TODAY), today: TODAY };
  ui.dashboard = dashboard;
  const root = show(accountsView());
  sent.length = 0;
  reportAwardsRender(root, dashboard, null);
  reportAwardsRender(root, dashboard, null);
  const views = sent.filter((msg) => msg.event === 'awards.view');
  assert.equal(views.length, 1, 'a render that shows the same says nothing');
  assert.deepEqual(views[0].fields, {
    cards: { hyatt: 1, marriott: 1 }, stored: { hyatt: 2, marriott: 0 }, shown: { hyatt: 2, marriott: 0 },
    expired: { hyatt: 1 }, unread: { marriott: 1 }, upcomingRows: {}, next: [],
  }, 'the rarer measures only where they are not 0');
  showError(new Error('导出失败'), 'data');
  assert.deepEqual(sent.at(-1), { type: 'popupDiagnostic', event: 'error', fields: { where: 'popup', request: 'data', message: '导出失败' } });
  ui.notice = null;
});

test("an Amex card shows this month's credit and the days left in the month; an earlier month's bar waits for a read", () => {
  const credits = [{ name: '$300 Brilliant Dining Credit', value: 10, max: 25, month: '2026-11', capturedAt: AT }];
  const render = (today) => {
    const record = account('amex', '12345', { programName: 'Amex Marriott Bonvoy Brilliant', amexCredits: credits });
    ui.dashboard = { ...buildDashboard({ [record.accountKey]: record }, normalizeSettings({ syncPrograms: ['amex'] }), today), today };
    return text(show(accountsView()).querySelector('article.account'));
  };
  const now = render(TODAY);
  assert.match(now, /Brilliant Dining Credit剩 8 天\$10\.00 \/ \$25$/, 'November 22 to 30');
  assert.doesNotMatch(now, /积分|今年|月/);
  assert.ok(document.querySelector('.credit-meter').classList.contains('soon'));
  assert.match(render('2026-11-30'), /Brilliant Dining Credit今天截止\$10\.00/);
  assert.ok(document.querySelector('.credit-meter').classList.contains('critical'), 'the last week is red');
  assert.match(render('2026-12-01'), /Brilliant Dining Credit剩 30 天待同步/);
  credits[0].value = 25;
  assert.match(render(TODAY), /Brilliant Dining Credit已用完\$25\.00 \/ \$25$/);
  assert.ok(document.querySelector('.credit-meter').classList.contains('ok'));
  credits[0].value = 10;
  ui.masked = true;
  assert.match(render(TODAY), /Brilliant Dining Credit剩 8 天\$••• \/ \$25$/, 'masked like any amount, with the card\'s cap');
  assert.equal(document.querySelector('.credit-meter progress'), null);
  ui.masked = false;
  // A bar that names no month: shown as read, with no month-end and nothing to sync.
  credits[0].month = null;
  assert.match(render(TODAY), /Brilliant Dining Credit\$10\.00 \/ \$25$/);
  assert.equal(document.querySelector('.credit-meter .badge'), null);
  credits[0].month = '2026-11';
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

test("a Chase sign-in has its own menu: another sign-in, or deleting its cards; a card still on its list has no menu of its own", () => {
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
  assert.equal(view.querySelector('[data-account-menu="chase:2468"]'), null, 'deleting it would only last until the next read');
  assert.deepEqual(menu('hyatt:1111A'), ['调整显示内容', '登录另一个账户', '删除这条记录']);
  ui.openMenu = null;
  placeAccountMenu();
});

test("choosing what a card shows: a part turned off is gone, and in edit mode it stays in place, faded, with its check", async () => {
  const award = { id: 'free-night|x|2026-12-30|1', type: 'free-night', label: 'Free Night Award', expiresAt: '2026-12-30', details: [] };
  const hyatt = account('hyatt', '1111A', { awards: [award], awardsCapturedAt: AT, hidden: ['awards'] });
  ui.dashboard = { ...buildDashboard({ [hyatt.accountKey]: hyatt }, settings, TODAY), today: TODAY };
  ui.masked = false;
  localStorage.setItem('sectionsHint', 'seen');
  const card = () => show(accountsView()).querySelector('article.account');

  assert.equal(card().querySelector('.award'), null, 'the award list is off');
  assert.equal(card().querySelector('input[data-section]'), null, 'no switches out of edit mode');

  ui.editing = hyatt.accountKey;
  const editing = card();
  assert.ok(editing.classList.contains('editing'));
  assert.ok(editing.querySelector('.award').classList.contains('section-off'), 'the award stays, faded');
  const switches = Object.fromEntries([...editing.querySelectorAll('input[data-section]')].map((input) => [input.dataset.section.split('|')[1], input]));
  assert.deepEqual(Object.keys(switches), ['points', 'awards']);
  assert.equal(switches.awards.checked, false);
  assert.ok(switches.awards.closest('li.award').classList.contains('section-off'), "the list's check is on its first row");
  assert.equal(editing.querySelector('.awards-head'), null, 'and the list has no head of its own');
  assert.equal(switches.points.disabled, true, 'the last part shown stays');
  assert.equal(editing.querySelector('button.more'), null, 'the menu waits until 完成');
  assert.match(text(editing.querySelector('.edit-note')), /到期也不再提醒/);
  assert.ok(editing.querySelector('.acc-head button.edit-done'), '完成 where the … was');

  sent.length = 0;
  switches.awards.checked = true;
  switches.awards.dispatchEvent(new window.Event('change'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sent[0], { type: 'setSectionShown', accountKey: hyatt.accountKey, section: 'awards', shown: true });
  // A click anywhere on a part turns it, through its check.
  sent.length = 0;
  switches.awards.checked = false; // as it was saved
  editing.querySelector('li.award .award-label').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sent[0], { type: 'setSectionShown', accountKey: hyatt.accountKey, section: 'awards', shown: true });
  sent.length = 0;
  editing.querySelector('.stats dd').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sent.length, 0, 'the last part shown stays');

  editing.querySelector('button.edit-done').click();
  assert.equal(ui.editing, null);
});

test('the one-time hint goes on the first card with parts to choose from, and stays closed once closed', () => {
  const marriott = account('marriott', '2222', { awardsCapturedAt: AT });
  ui.dashboard = { ...buildDashboard({ ...records, [marriott.accountKey]: marriott }, settings, TODAY), today: TODAY };
  ui.editing = null;
  localStorage.removeItem('sectionsHint');
  const hints = () => [...show(accountsView()).querySelectorAll('.section-hint')];
  assert.equal(hints().length, 1);
  assert.equal(hints()[0].closest('article').dataset.key, 'hyatt:1111A');
  assert.match(text(hints()[0]), /关掉的项目到期不再提醒/);
  hints()[0].querySelector('button').click();
  assert.equal(hints().length, 0);
  assert.equal(localStorage.getItem('sectionsHint'), 'seen');
});

test('while a card is edited the summary at the top stays as it was, so the card does not move; it catches up at 完成', async () => {
  const { expirySummaryView } = await import('../src/popup/views/expiry-summary.js');
  const award = { id: 'free-night|x|2026-12-01|1', type: 'free-night', label: 'Free Night Award', expiresAt: '2026-12-01', details: [] };
  const hyatt = account('hyatt', '1111A', { awards: [award], awardsCapturedAt: AT });
  const dashboard = (hidden) => ({ ...buildDashboard({ [hyatt.accountKey]: { ...hyatt, ...(hidden && { hidden }) } }, settings, TODAY), today: TODAY });
  const title = () => text(expirySummaryView().querySelector('.group-title'));
  ui.dashboard = dashboard();
  ui.editing = null;
  assert.equal(title(), '1 项快到期');

  document.body.replaceChildren(accountsView());
  ui.openMenu = hyatt.accountKey;
  placeAccountMenu();
  [...document.querySelectorAll('.account-menu button')].find((button) => text(button) === '调整显示内容').click();
  assert.equal(ui.editing, hyatt.accountKey);

  ui.dashboard = dashboard(['awards']); // the award list turned off, as the worker saves it
  assert.equal(title(), '1 项快到期', 'unchanged while editing');
  document.body.replaceChildren(accountsView());
  document.querySelector('button.edit-done').click();
  assert.equal(ui.editing, null);
  assert.equal(title(), '60 天内没有到期');
});

test('a click outside the card being edited ends the editing, and still does what it does; a click inside does not', () => {
  const hyatt = account('hyatt', '1111A', { awardsCapturedAt: AT });
  const marriott = account('marriott', '2222', { awardsCapturedAt: AT });
  ui.dashboard = { ...buildDashboard({ [hyatt.accountKey]: hyatt, [marriott.accountKey]: marriott }, settings, TODAY), today: TODAY };
  let clicked = 0;
  const settingsButton = () => document.querySelector('#settings');
  const page = () => {
    document.body.replaceChildren(h('button', { id: 'settings', onclick: () => { clicked += 1; } }), accountsView());
  };
  ui.editing = hyatt.accountKey;
  ui.summaryAccounts = ui.dashboard.accounts;
  page();
  document.querySelector(`article[data-key="${hyatt.accountKey}"] .stats dt`).click();
  assert.equal(ui.editing, hyatt.accountKey, 'inside the card: still editing');
  document.querySelector(`article[data-key="${marriott.accountKey}"]`).click();
  assert.equal(ui.editing, null, 'another card: editing ends');
  assert.equal(ui.summaryAccounts, null);
  ui.editing = hyatt.accountKey;
  page();
  settingsButton().click();
  assert.equal(ui.editing, null, 'the settings button: editing ends');
  assert.equal(clicked, 1, 'and the button still works');
});

test("a card's menu says how many of its parts are off; a part fades at once when turned", async () => {
  const award = { id: 'free-night|x|2026-12-30|1', type: 'free-night', label: 'Free Night Award', expiresAt: '2026-12-30', details: [] };
  const hyatt = account('hyatt', '1111A', { awards: [award], awardsCapturedAt: AT, tierProgress: { nights: 3, year: 2026 } });
  const menu = (hidden) => {
    ui.dashboard = { ...buildDashboard({ [hyatt.accountKey]: { ...hyatt, ...(hidden && { hidden }) } }, settings, TODAY), today: TODAY };
    ui.editing = null;
    document.body.replaceChildren(accountsView());
    ui.openMenu = hyatt.accountKey;
    placeAccountMenu();
    const items = [...document.querySelectorAll('.account-menu button')].map(text);
    ui.openMenu = null;
    placeAccountMenu();
    return items[0];
  };
  assert.equal(menu(), '调整显示内容');
  assert.equal(menu(['awards']), '调整显示内容 · 已关 1 项');
  assert.equal(menu(['awards', 'progress', 'nothing-here']), '调整显示内容 · 已关 2 项', 'a part the card does not have is not counted');

  ui.editing = hyatt.accountKey;
  document.body.replaceChildren(accountsView());
  const row = document.querySelector('li.award');
  assert.equal(row.classList.contains('section-off'), true);
  row.click();
  assert.equal(row.classList.contains('section-off'), false, 'before the save comes back');
  ui.editing = null;
});

test("the row of the cards' icons follows their order, marks what expires within 7 days, and shows only when the cards run past the first screen", () => {
  const award = (expiresAt) => ({ id: `free-night|x|${expiresAt}|1`, type: 'free-night', label: 'Free Night Award', expiresAt, details: [] });
  const cards = {
    ...records,
    'hyatt:1111A': { ...records['hyatt:1111A'], awards: [award('2026-11-27')], awardsCapturedAt: AT },
    'hyatt:2222B': { ...records['hyatt:2222B'], awards: [award('2027-01-10')], awardsCapturedAt: AT },
  };
  ui.dashboard = { ...buildDashboard(cards, settings, TODAY), today: TODAY };
  localStorage.setItem('accountOrder', JSON.stringify(['hyatt:2222B', 'chase:0075', 'chase:2468', 'hyatt:1111A']));
  const items = [...cardIndexView().querySelectorAll('button.card-index-item')];
  assert.deepEqual(items.map((item) => item.dataset.key), ['hyatt:2222B', 'chase:0075', 'hyatt:1111A'], 'one per card, a group once');
  assert.deepEqual(items.map((item) => item.dataset.tip), ['World of Hyatt · 尾号 2222B', 'Chase Ultimate Rewards', 'World of Hyatt · 尾号 1111A'],
    'a program on two cards is told apart by the ending');
  assert.deepEqual(items.map((item) => Boolean(item.querySelector('.dot'))), [false, false, true], 'a dot within 7 days, none within 60');
  assert.equal(items[2].getAttribute('aria-label'), 'World of Hyatt · 尾号 1111A，有即将到期的项目');
  ui.masked = true;
  assert.deepEqual([...cardIndexView().querySelectorAll('button')].map((item) => item.dataset.tip), ['World of Hyatt · 账户 1', 'Chase Ultimate Rewards', 'World of Hyatt · 账户 2']);
  ui.masked = false;

  const page = (bottom) => {
    const app = h('div', null, h('header', { class: 'top' }), accountsView());
    app.querySelector('.accounts').getBoundingClientRect = () => ({ bottom });
    placeCardIndex(app);
    return app;
  };
  assert.equal(page(560).querySelector('.card-index'), null, 'every card shows at once');
  const app = page(900);
  assert.ok(app.querySelector('header.top > nav.card-index'));
  let revealed = null;
  const card = app.querySelector('.account[data-key="hyatt:1111A"]');
  card.scrollIntoView = () => { revealed = card.dataset.key; };
  globalThis.matchMedia ??= () => ({ matches: false });
  document.body.replaceChildren(app);
  app.querySelector('.card-index-item[data-key="hyatt:1111A"]').click();
  assert.equal(revealed, 'hyatt:1111A');
  localStorage.removeItem('accountOrder');
  const { 'hyatt:2222B': _, ...two } = records;
  ui.dashboard = { ...buildDashboard(two, settings, TODAY), today: TODAY };
  assert.equal(cardIndexView(), null, 'two cards: the other is one scroll away');
});
