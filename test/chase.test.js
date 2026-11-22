import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { CHASE, chaseReadOptions, isChaseAccountPage, parseChasePage } from '../src/lib/chase.js';
import { readOptionsProblems } from '../src/lib/read-options.js';
import { accountGroupsForDisplay, applyCapture } from '../src/lib/store.js';
import { htmlToLines } from '../src/lib/text.js';
import { readPage } from '../src/page/read-page.js';

const html = readFileSync(new URL('./fixtures/chase-overview.html', import.meta.url), 'utf8');

test('Chase reads only the visible card suffix and available balance', async (t) => {
  const document = {
    body: { innerText: htmlToLines(html).join('\n'), outerHTML: html },
    title: 'Ultimate Rewards',
    querySelector: () => null,
  };
  const previous = { document: globalThis.document, location: globalThis.location };
  Object.assign(globalThis, { document, location: new URL(CHASE.overviewUrl) });
  t.after(() => Object.assign(globalThis, previous));

  const options = { ...chaseReadOptions(CHASE.overviewUrl), readOnly: true, open: [] };
  assert.equal(await readPage({ ...options, expectedPage: 'https://secure.chase.com/web/auth/' }), null);
  const read = await readPage({ ...options, expectedPage: CHASE.overviewUrl });
  assert.equal(read.ready, true);
  assert.deepEqual(read.textMatches, ['...2468)\n36,842 Available points']);
  assert.equal(read.html, undefined);
  const { records: [record] } = parseChasePage(read);
  assert.equal(record.accountKey, 'chase:2468');
  assert.equal(record.points.balance, 36_842);
  assert.equal(record.points.expiresAt, null);
});

test('Chase keeps zero and negative balances and rejects unconfirmed values', () => {
  const parse = (...textMatches) => parseChasePage({ url: CHASE.overviewUrl, textMatches });
  assert.equal(parse('••0075 Available points: 0').records[0].points.balance, 0);
  assert.equal(parse('ending in 0075\n−1,200 Available points').records[0].points.balance, -1_200);
  assert.equal(parse('...0075) 12 available points', '...0075) 12 available points').ok, true);
  assert.equal(parse().ok, false);
  assert.equal(parse('...0075) Available points\n415 Pending points').ok, false);
  assert.equal(parse('...0075) 42.50 Available points').ok, false);
  assert.equal(parse('...0075) 12 Available points', '...1212) 42 Available points').ok, false);
  assert.equal(parseChasePage({ url: 'https://secure.chase.com/web/auth/', textMatches: ['...0075) 42 Available points'] }).ok, false);
});

test('Chase reads all visible card balances from the selector without a selection', () => {
  const url = `${CHASE.selectorUrl}?source=login`;
  assert.equal(isChaseAccountPage(url), true);
  assert.equal(isChaseAccountPage('https://ultimaterewardspoints.chase.com.example.com/account-selector'), false);
  const html = readFileSync(new URL('./fixtures/chase-account-selector.html', import.meta.url), 'utf8');
  const options = chaseReadOptions(url);
  const textMatches = htmlToLines(html).join('\n').match(new RegExp(options.ready.text, 'gi'));
  assert.equal(options.expand, false);
  assert.equal(options.open, undefined);
  const { records } = parseChasePage({ url, textMatches });
  assert.deepEqual(records.map((r) => [r.accountKey, r.points.balance]), [
    ['chase:2468', 36_842], ['chase:0075', 1_250], ['chase:6004', 0],
  ]);
  assert.deepEqual(parseChasePage({ url, textMatches: [...textMatches, '...2468) 22 pts'] }).records.map((r) => r.accountKey),
    ['chase:0075', 'chase:6004'], 'a suffix with conflicting values may not overwrite an existing balance');
});

test('Chase reads the account list in its November 2026 layout ("Available Points: N pts" under each card)', () => {
  const url = CHASE.selectorUrl;
  const html = readFileSync(new URL('./fixtures/chase-account-selector-2026-11.html', import.meta.url), 'utf8');
  const textMatches = htmlToLines(html).join('\n').match(new RegExp(chaseReadOptions(url).ready.text, 'gi'));
  const { records } = parseChasePage({ url, textMatches });
  assert.deepEqual(records.map((r) => [r.accountKey, r.points.balance]), [
    ['chase:0075', 1_250], ['chase:6004', 0], ['chase:2468', 36_842],
  ], 'the screen-reader text and the visible label agree on each card');

  // The home page's card chooser lists its rows the same way.
  const { id, text } = chaseReadOptions(CHASE.overviewUrl).open[0].snapshot;
  const rows = ['Chase Freedom Flex Credit Card, Freedom Flex (...0075), Available Points: 1,250 pts'];
  assert.deepEqual(rows.flatMap((row) => row.match(new RegExp(text, 'gi'))), ['...0075), Available Points: 1,250 pts']);
  const home = parseChasePage({ url: CHASE.overviewUrl, textMatches: [], sectionMatches: { [id]: rows.flatMap((row) => row.match(new RegExp(text, 'gi'))) } });
  assert.deepEqual(home.records.map((r) => [r.accountKey, r.points.balance]), [['chase:0075', 1_250]]);
  assert.equal(parseChasePage({ url, textMatches: ['...0075), Available Points: 1,250 pts pending'] }).ok, false, 'pending points are not available points');
});

test('five-digit card endings stay distinct even when their last four digits match', () => {
  const rows = ['...00330) 50 pts', '...10330) 100 pts', '...0075) 150 pts'];
  const parsed = parseChasePage({ url: CHASE.selectorUrl, textMatches: rows });
  const home = parseChasePage({
    url: CHASE.overviewUrl,
    textMatches: ['...0330) 500 Available points'],
    sectionMatches: { 'chase-accounts': rows },
  });
  const cardBalances = (result) => result.records.map((r) => [r.accountKey, r.account.memberSuffix, r.points.balance]);
  const expected = [['chase:00330', '00330', 50], ['chase:10330', '10330', 100], ['chase:0075', '0075', 150]];
  assert.deepEqual(cardBalances(parsed), expected);
  assert.deepEqual(cardBalances(home), expected);
  const homeWithLongEnding = parseChasePage({
    url: CHASE.overviewUrl,
    textMatches: ['...00330) 50 Available points'],
    sectionMatches: { 'chase-accounts': ['...0330) 60 pts', '...0075) 150 pts'] },
  });
  assert.deepEqual(cardBalances(homeWithLongEnding), [expected[0], expected[2]]);
});

test('Chase reads the card list inside its web components, which body.innerText leaves out', async (t) => {
  const row = { innerText: 'Freedom Flex (...0075)\nAvailable Points: 1,250 pts' };
  const inner = { children: [row], querySelectorAll: () => [] };
  const list = { shadowRoot: { children: [{ innerText: 'Sapphire Preferred (...2468)\nAvailable Points: 36,842 pts' }],
    querySelectorAll: () => [{ shadowRoot: inner }] } };
  const document = {
    body: { innerText: 'Welcome!\nSelect the card you would like to use.', outerHTML: '', querySelectorAll: (selector) => (selector === '*' ? [list] : []) },
    title: 'Ultimate Rewards',
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const previous = { document: globalThis.document, location: globalThis.location };
  Object.assign(globalThis, { document, location: new URL(CHASE.selectorUrl) });
  t.after(() => Object.assign(globalThis, previous));

  const options = { ...chaseReadOptions(CHASE.selectorUrl), readOnly: true };
  assert.equal(options.deepText, true);
  const read = await readPage(options);
  assert.equal(read.checks.text, true, 'the wait sees the list too');
  const { records } = parseChasePage(read);
  assert.deepEqual(records.map((r) => [r.accountKey, r.points.balance]), [['chase:2468', 36_842], ['chase:0075', 1_250]]);
  assert.equal(await readPage({ ...options, deepText: false }).then((r) => r.textMatches.length), 0, 'without it, nothing');
});

test('Chase combines the home balance and chooser balances without picking a card', () => {
  const url = CHASE.overviewUrl;
  const options = chaseReadOptions(url);
  assert.deepEqual(readOptionsProblems(options), []);
  assert.equal(options.open[0].shadowHost, 'ur-nav-header nav-header');
  const { id } = options.open[0].snapshot;
  const textMatches = ['...2468) 36,842 Available points'];
  const list = ['...2468), 36,800 pts', '...0075), 1,250 pts', '...6004), 0 pts'];
  const { records } = parseChasePage({ url, textMatches, sectionMatches: { [id]: list } });
  assert.deepEqual(records.map((r) => [r.accountKey, r.points.balance]), [
    ['chase:2468', 36_842], ['chase:0075', 1_250], ['chase:6004', 0],
  ]);
  assert.equal(parseChasePage({ url, sectionMatches: { [id]: list } }).records.length, 3, 'the chooser also works when it hides the home content');
  const partial = parseChasePage({ url, textMatches, sectionMatches: { [id]: [] } });
  assert.equal(partial.records.length, 1);
  assert.match(partial.records[0].warnings[0], /账户列表未显示积分/);
});

test('Chase totals use cards from the same list and survive a single-card refresh', () => {
  const firstRead = '2026-11-21T12:00:00.000Z';
  const secondRead = '2026-11-21T13:00:00.000Z';
  const legacyCards = parseChasePage({ url: CHASE.selectorUrl, capturedAt: firstRead,
    textMatches: ['...2468) 10,000 pts', '...0075) 250 pts', '...6004) 0 pts'] }).records;
  assert.ok(legacyCards.every((record) => record.chaseGroupAt === firstRead));
  for (const record of legacyCards) delete record.chaseGroupAt;
  const otherLogin = parseChasePage({ url: CHASE.selectorUrl, capturedAt: secondRead,
    textMatches: ['...0987) 32,000 pts', '...5555) 200 pts'] }).records;
  let records = Object.fromEntries([...legacyCards, ...otherLogin].map((record) => [record.accountKey, record]));
  const [partial] = parseChasePage({ url: CHASE.overviewUrl, capturedAt: secondRead,
    textMatches: ['...2468) 11,000 Available points'] }).records;
  ({ records } = applyCapture(records, [], partial));
  const groups = accountGroupsForDisplay(Object.values(records));
  assert.deepEqual(groups.map((group) => group.map(({ accountKey }) => accountKey)), [
    ['chase:2468', 'chase:0075', 'chase:6004'], ['chase:0987', 'chase:5555'],
  ]);
  assert.deepEqual(groups.map((group) => group.reduce((sum, card) => sum + card.points.balance, 0)), [11_250, 32_200]);
});
