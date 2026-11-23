import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  CHASE, chaseCardKeys, chaseCardName, chaseHomeCardKey, chaseQuarterlyReads, chaseReadOptions, chaseVisitInPlace, isChaseAccountPage,
  markMissingChaseCards, parseChasePage,
} from '../src/lib/chase.js';
import { accountIssue } from '../src/lib/next-step.js';
import { programById } from '../src/lib/programs.js';
import { readOptionsProblems } from '../src/lib/read-options.js';
import { dueReminders } from '../src/lib/reminders.js';
import { accountGroupsForDisplay, applyCapture, buildDashboard, normalizeSettings } from '../src/lib/store.js';
import { htmlElements, htmlToLines } from '../src/lib/text.js';
import { readPage } from '../src/page/read-page.js';
import { useInstantClock } from '../test-support/instant-clock.js';

const html = readFileSync(new URL('./fixtures/chase-overview.html', import.meta.url), 'utf8');

const sectionMatches = (rows) => ({ 'chase-accounts': rows });
// Synthetic account indexes in the form of Chase's card links.
const FLEX_HOME = `${CHASE.overviewUrl}?AI=100000001`;
const SAPPHIRE_HOME = `${CHASE.overviewUrl}?AI=100000002`;
const fixtureRows = (html, marker) => [...htmlElements(html, marker)].map(({ contents }) =>
  htmlToLines(contents).join(' ').match(new RegExp(chaseReadOptions(CHASE.selectorUrl).snapshotList.text, 'i'))?.[0] ?? null);

test('the visible home balance is used for diagnostics but cannot be saved on its own', async (t) => {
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
  assert.equal(parseChasePage(read).reason, 'card-list-incomplete');
});

test('Chase keeps zero and negative balances and rejects unconfirmed values', () => {
  const parse = (...rows) => parseChasePage({ url: CHASE.selectorUrl, sectionMatches: sectionMatches(rows) });
  assert.equal(parse('••0075 Available points: 0 pts').records[0].points.balance, 0);
  assert.equal(parse('ending in 0075\n−1,200 Available points').records[0].points.balance, -1_200);
  assert.equal(parse('...0075) 12 available points', '...0075) 12 available points').reason, 'card-list-incomplete');
  assert.equal(parse().ok, false);
  assert.equal(parse('...0075) Available points\n415 Pending points').ok, false);
  assert.equal(parse('...0075) 42.50 Available points').ok, false);
  assert.equal(parse('...0075) 12 Available points', null).reason, 'card-list-incomplete');
  assert.equal(parseChasePage({ url: 'https://secure.chase.com/web/auth/', textMatches: ['...0075) 42 Available points'] }).ok, false);
});

test('Chase reads all visible card balances from the selector without a selection', () => {
  const url = `${CHASE.selectorUrl}?source=login`;
  assert.equal(isChaseAccountPage(url), true);
  assert.equal(isChaseAccountPage('https://ultimaterewardspoints.chase.com.example.com/account-selector'), false);
  const html = readFileSync(new URL('./fixtures/chase-account-selector.html', import.meta.url), 'utf8');
  const options = chaseReadOptions(url);
  const rows = fixtureRows(html, /^<label\b/i);
  assert.deepEqual(readOptionsProblems(options), []);
  assert.equal(options.expand, false);
  assert.equal(options.open, undefined);
  const { records } = parseChasePage({ url, sectionMatches: sectionMatches(rows) });
  assert.deepEqual(records.map((r) => [r.accountKey, r.points.balance]), [
    ['chase:2468', 36_842], ['chase:0075', 1_250], ['chase:6004', 0],
  ]);
  assert.equal(parseChasePage({ url, sectionMatches: sectionMatches([...rows, '...2468) 22 pts']) }).reason,
    'card-list-incomplete', 'two rows with the same suffix cannot be saved as one card');
});

test('Chase reads the account list in its November 2026 layout ("Available Points: N pts" under each card)', () => {
  const url = CHASE.selectorUrl;
  const html = readFileSync(new URL('./fixtures/chase-account-selector-2026-11.html', import.meta.url), 'utf8');
  const rows = fixtureRows(html, /^<li class="list-item--navigational"/i);
  const { records } = parseChasePage({ url, sectionMatches: sectionMatches(rows) });
  assert.deepEqual(records.map((r) => [r.accountKey, r.points.balance]), [
    ['chase:0075', 1_250], ['chase:6004', 0], ['chase:2468', 36_842],
  ], 'the screen-reader text and the visible label agree on each card');

  // The home page's card chooser lists its rows the same way.
  const { id, text } = chaseReadOptions(CHASE.overviewUrl).open[0].snapshot;
  const label = 'Chase Freedom Flex Credit Card, Freedom Flex (...0075), Available Points: 1,250 pts';
  const match = label.match(new RegExp(text, 'i'))?.[0];
  assert.equal(match, 'Freedom Flex (...0075), Available Points: 1,250 pts');
  const home = parseChasePage({ url: CHASE.overviewUrl, sectionMatches: { [id]: [match] } });
  assert.deepEqual(home.records.map((r) => [r.accountKey, r.points.balance]), [['chase:0075', 1_250]]);
  assert.equal(parseChasePage({ url, textMatches: ['...0075), Available Points: 1,250 pts pending'] }).ok, false, 'pending points are not available points');
});

test('five-digit card endings stay distinct even when their last four digits match', () => {
  const rows = ['...00330) 50 pts', '...10330) 100 pts', '...0075) 150 pts'];
  const parsed = parseChasePage({ url: CHASE.selectorUrl, sectionMatches: sectionMatches(rows) });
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
    sectionMatches: { 'chase-accounts': ['...0330) 50 pts', '...0075) 150 pts'] },
  });
  assert.deepEqual(cardBalances(homeWithLongEnding), [expected[2], expected[0]]);
});

test('Chase reads the card list inside its web components, which body.innerText leaves out', async (t) => {
  const options = { ...chaseReadOptions(CHASE.selectorUrl), readOnly: true };
  const { host, row } = options.snapshotList;
  const flexText = 'Freedom Flex (...0075)\nAvailable Points: 1,250 pts';
  const sapphireText = 'Sapphire Preferred (...2468)\nAvailable Points: 36,842 pts';
  const sapphire = { innerText: sapphireText, textContent: sapphireText };
  // As on the live list (November 2026): the row's screen-reader text, then its label and balance,
  // with framework comments between. textContent runs them together ("…1,250 ptsFreedom Flex").
  const text = (value) => ({ nodeType: 3, nodeValue: value, textContent: value });
  const node = (...childNodes) => ({ nodeType: 1, childNodes,
    textContent: childNodes.filter((child) => child.nodeType !== 8).map((child) => child.textContent).join('') });
  const comment = { nodeType: 8, nodeValue: '?lit$1$', textContent: '?lit$1$' };
  const flex = {
    ...node(node(text('Chase Freedom Flex Credit Card, Freedom Flex (...0075), Available Points: 1,250 pts')), comment,
      node(text('Freedom Flex (...0075)')), node(text('Available Points: 1,250 pts'))),
    innerText: flexText,
  };
  assert.match(flex.textContent, /ptsFreedom Flex/);
  const inner = { children: [flex], querySelectorAll: (selector) => selector === row ? [flex] : [] };
  // Each row is also a link to that card's home (only Chase's own /home?AI= links come back).
  const link = (label, href) => ({ href, innerText: '', textContent: '', getAttribute: (name) => (name === 'aria-label' ? label : null) });
  const links = [link('Choose Freedom Flex (...0075)', FLEX_HOME), link('Choose Sapphire Preferred (...2468)', SAPPHIRE_HOME),
    link('Choose Freedom Flex (...0075)', 'https://example.com/home?AI=1'), link('Rewards help', `${CHASE.overviewUrl}?AI=3`)];
  const list = { querySelectorAll: () => [], shadowRoot: { children: [sapphire],
    querySelectorAll: (selector) => selector === row ? [sapphire] : selector === '*' ? [{ shadowRoot: inner }]
      : selector === options.snapshotLinks.selector ? links : [] } };
  const document = {
    body: { innerText: 'Welcome!\nSelect the card you would like to use.', outerHTML: '', querySelectorAll: (selector) => (selector === '*' ? [list] : []) },
    title: 'Ultimate Rewards',
    querySelector: () => null,
    querySelectorAll: (selector) => selector === host || selector === '*' ? [list] : [],
  };
  const previous = { document: globalThis.document, location: globalThis.location };
  Object.assign(globalThis, { document, location: new URL(CHASE.selectorUrl) });
  t.after(() => Object.assign(globalThis, previous));
  useInstantClock(t); // the read waits for the list to stop changing

  assert.equal(options.deepText, true);
  const read = await readPage(options);
  assert.equal(read.checks.text, true, 'the wait sees the list too');
  const parsed = parseChasePage(read);
  assert.deepEqual(parsed.records.map((r) => [r.accountKey, r.points.balance]), [['chase:2468', 36_842], ['chase:0075', 1_250]]);
  assert.deepEqual(read.sectionMatches['chase-accounts'], ['Sapphire Preferred (...2468) Available Points: 36,842 pts',
    'Freedom Flex (...0075), Available Points: 1,250 pts'], 'each row keeps its name: its parts are read with spaces between');
  assert.deepEqual(parsed.records.map((r) => r.chaseQuarterlyCard), [false, true]);
  assert.deepEqual(parsed.records.map((r) => r.chaseCardName), ['Sapphire Preferred', 'Freedom Flex']);
  assert.deepEqual(read.links, [{ label: 'Choose Freedom Flex (...0075)', href: FLEX_HOME },
    { label: 'Choose Sapphire Preferred (...2468)', href: SAPPHIRE_HOME }], 'only card links to Chase’s own homes');
  // No card is chosen on the selector page: read Flex's home, and leave it chosen.
  assert.equal(parsed.activeCard, null);
  assert.deepEqual(chaseQuarterlyReads({ read, parsed }), { pages: [{ url: FLEX_HOME, card: '0075' }], back: null });
  assert.equal(await readPage({ ...options, deepText: false }).then((r) => r.textMatches.length), 0, 'without it, nothing');
});

test("a Freedom Flex not selected on home is read on its own home, then the selected card is chosen again", () => {
  const rows = ['Freedom Flex (...0075) 25 pts', '...2468) 23 pts'];
  const links = [{ label: 'Choose Freedom Flex (...0075)', href: FLEX_HOME }, { label: 'Choose Sapphire Preferred (...2468)', href: SAPPHIRE_HOME }];
  const home = (ending, meter) => {
    const read = { url: CHASE.overviewUrl, textMatches: [`...${ending}) 25 Available points`], sectionMatches: sectionMatches(rows), meter, links };
    return { read, parsed: parseChasePage({ ...read, capturedAt: '2026-11-22T12:00:00Z' }) };
  };
  const sapphire = home('2468');
  assert.equal(sapphire.parsed.activeCard, '2468');
  assert.deepEqual(chaseQuarterlyReads(sapphire), { pages: [{ url: FLEX_HOME, card: '0075' }], back: SAPPHIRE_HOME });
  // Flex is the selected card and its tracker was read: nothing more to open.
  assert.equal(chaseQuarterlyReads(home('0075', { matches: ['$12.34/$75.00'] })), null);
  // Flex selected, tracker not shown: read it again, nothing to go back to.
  assert.deepEqual(chaseQuarterlyReads(home('0075')), { pages: [{ url: FLEX_HOME, card: '0075' }], back: null });
  // No links on the page (an older layout): nothing to open.
  assert.equal(chaseQuarterlyReads({ read: { ...sapphire.read, links: undefined }, parsed: sapphire.parsed }), null);
  // No Freedom Flex: nothing to open.
  assert.equal(chaseQuarterlyReads({ read: sapphire.read, parsed: { ...sapphire.parsed, records: sapphire.parsed.records.slice(1) } }), null);
  assert.equal(programById('chase').followUp.pick, chaseQuarterlyReads);
});

test('several Freedom Flex cards are each read on their own home, and the selected card is chosen again', () => {
  const FLEX2_HOME = `${CHASE.overviewUrl}?AI=100000003`;
  const rows = ['Freedom Flex (...0075) 25 pts', 'Freedom Flex (...1111) 300 pts', 'Sapphire Preferred (...2468) 23 pts'];
  const links = [{ label: 'Choose Freedom Flex (...0075)', href: FLEX_HOME }, { label: 'Choose Freedom Flex (...1111)', href: FLEX2_HOME },
    { label: 'Choose Sapphire Preferred (...2468)', href: SAPPHIRE_HOME }];
  const capturedAt = '2026-11-22T12:00:00Z';
  const page = (url, textMatches, meter) => {
    const read = { url, textMatches, sectionMatches: sectionMatches(rows), meter, links };
    return { read, parsed: parseChasePage({ ...read, capturedAt }) };
  };
  const home = (ending, meter) => page(CHASE.overviewUrl, [`...${ending}) 25 Available points`], meter);
  const progressOf = ({ parsed }) => parsed.records.map((r) => [r.account.memberSuffix, r.chaseQuarterlyCard, r.chaseQuarterlyProgress?.value ?? null]);

  // The selector page: both are Flex, neither has its progress; both homes are read, the last stays chosen.
  const selector = page(CHASE.selectorUrl, ['x']);
  assert.deepEqual(progressOf(selector), [['0075', true, null], ['1111', true, null], ['2468', false, null]]);
  assert.deepEqual(selector.parsed.records.map((r) => r.chaseCardName), ['Freedom Flex', 'Freedom Flex', 'Sapphire Preferred']);
  assert.deepEqual(chaseQuarterlyReads(selector), { pages: [{ url: FLEX_HOME, card: '0075' }, { url: FLEX2_HOME, card: '1111' }], back: null });
  // Sapphire selected: both homes, then Sapphire's.
  assert.deepEqual(chaseQuarterlyReads(home('2468')),
    { pages: [{ url: FLEX_HOME, card: '0075' }, { url: FLEX2_HOME, card: '1111' }], back: SAPPHIRE_HOME });
  // One Flex selected, its tracker shown: only the other is read, then the selected one again. The
  // tracker goes to the selected card alone.
  const first = home('0075', { matches: ['$12.34/$75.00'] });
  assert.deepEqual(progressOf(first), [['0075', true, 12.34], ['1111', true, null], ['2468', false, null]]);
  assert.deepEqual(chaseQuarterlyReads(first), { pages: [{ url: FLEX2_HOME, card: '1111' }], back: FLEX_HOME });
  const second = home('1111', { matches: ['$40.00/$75.00'] });
  assert.deepEqual(progressOf(second), [['0075', true, null], ['1111', true, 40], ['2468', false, null]]);
  assert.deepEqual(chaseQuarterlyReads(second), { pages: [{ url: FLEX_HOME, card: '0075' }], back: FLEX2_HOME });

  // Each Flex home is read for its own card: the other Flex's home is the wrong card.
  const flexHome = (ending, card) => parseChasePage({ url: FLEX_HOME, textMatches: [`...${ending})\n300\nAvailable points`],
    meter: { matches: ['$5.00/$75.00'] }, capturedAt, followCard: card });
  const own = flexHome('1111', '1111');
  assert.deepEqual([own.records[0].accountKey, own.records[0].chaseQuarterlyProgress.value], ['chase:1111', 5]);
  assert.equal(flexHome('0075', '1111').reason, 'wrong-card', 'Chase stayed on the other Flex');
});

test('the original Freedom has quarterly 5% categories too; Freedom Unlimited, Rise and Student do not', () => {
  const FREEDOM_HOME = `${CHASE.overviewUrl}?AI=100000004`;
  const rows = ['Freedom (...4321), Available Points: 900 pts', 'Freedom Flex (...0075) 25 pts',
    'Freedom Unlimited (...6004) 0 pts', 'Freedom Rise (...5555) 1 pts', 'Freedom Student (...7777) 2 pts', 'Sapphire Preferred (...2468) 23 pts'];
  const read = { url: CHASE.overviewUrl, textMatches: ['...2468) 23 Available points'], sectionMatches: sectionMatches(rows),
    links: [{ label: 'Choose Freedom (...4321)', href: FREEDOM_HOME }, { label: 'Choose Freedom Flex (...0075)', href: FLEX_HOME },
      { label: 'Choose Sapphire Preferred (...2468)', href: SAPPHIRE_HOME }] };
  const parsed = parseChasePage({ ...read, capturedAt: '2026-11-22T12:00:00Z' });
  assert.deepEqual(parsed.records.map((r) => [r.account.memberSuffix, r.chaseCardName, r.chaseQuarterlyCard]), [
    ['4321', 'Freedom', true], ['0075', 'Freedom Flex', true], ['6004', 'Freedom Unlimited', false],
    ['5555', 'Freedom Rise', false], ['7777', 'Freedom Student', false], ['2468', 'Sapphire Preferred', false],
  ]);
  // Both homes are read for their progress, then the selected card's again.
  assert.deepEqual(chaseQuarterlyReads({ read, parsed }),
    { pages: [{ url: FREEDOM_HOME, card: '4321' }, { url: FLEX_HOME, card: '0075' }], back: SAPPHIRE_HOME });
  // Freedom selected: its tracker is read on home with the list.
  const home = parseChasePage({ ...read, textMatches: ['...4321) 900 Available points'], meter: { matches: ['$30.00/$75.00'] },
    capturedAt: '2026-11-22T12:00:00Z' });
  assert.equal(home.records[0].chaseQuarterlyProgress.value, 30);
  // And on its own home, for that card alone.
  const own = parseChasePage({ url: FREEDOM_HOME, textMatches: ['...4321)\n900\nAvailable points'], meter: { matches: ['$1,000/$1,500'] },
    capturedAt: '2026-11-22T12:00:00Z', followCard: '4321' });
  assert.deepEqual([own.records[0].accountKey, own.records[0].chaseQuarterlyCard, own.records[0].chaseQuarterlyProgress.unit],
    ['chase:4321', true, 'spend']);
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
  for (const rows of [[], [list[0], null, list[2]], list.slice(1)]) {
    const partial = parseChasePage({ url, textMatches, sectionMatches: { [id]: rows } });
    assert.equal(partial.reason, 'card-list-incomplete');
    assert.equal(partial.records, undefined);
  }
});

test('Chase totals group each full list and ignore a later single-card read', () => {
  const firstRead = '2026-11-21T12:00:00.000Z';
  const secondRead = '2026-11-21T13:00:00.000Z';
  const legacyCards = parseChasePage({ url: CHASE.selectorUrl, capturedAt: firstRead,
    sectionMatches: sectionMatches(['...2468) 10,000 pts', '...0075) 250 pts', '...6004) 0 pts']) }).records;
  assert.ok(legacyCards.every((record) => record.chaseGroupAt === firstRead));
  for (const record of legacyCards) delete record.chaseGroupAt;
  const otherLogin = parseChasePage({ url: CHASE.selectorUrl, capturedAt: secondRead,
    sectionMatches: sectionMatches(['...0987) 32,000 pts', '...5555) 200 pts']) }).records;
  const records = Object.fromEntries([...legacyCards, ...otherLogin].map((record) => [record.accountKey, record]));
  const partial = parseChasePage({ url: CHASE.overviewUrl, capturedAt: secondRead, textMatches: ['...2468) 11,000 Available points'] });
  assert.equal(partial.ok, false);
  assert.equal(partial.records, undefined);
  const groups = accountGroupsForDisplay(Object.values(records));
  assert.deepEqual(groups.map((group) => group.map(({ accountKey }) => accountKey)), [
    ['chase:2468', 'chase:0075', 'chase:6004'], ['chase:0987', 'chase:5555'],
  ]);
  assert.deepEqual(groups.map((group) => group.reduce((sum, card) => sum + card.points.balance, 0)), [10_250, 32_200]);
});

test("a card of another Chase sign-in with the same ending keeps its own record", () => {
  const card = (ending, group, extra = {}) => ({ program: 'chase', accountKey: `chase:${ending}`, account: { memberSuffix: ending.split('-')[0] }, chaseGroupAt: group, ...extra });
  const read = (...endings) => endings.map((ending) => ({ program: 'chase', accountKey: `chase:${ending}`, account: { memberSuffix: ending } }));
  const keys = (stored, incoming) => chaseCardKeys(Object.fromEntries(stored.map((r) => [r.accountKey, r])), incoming).map((r) => r.accountKey);
  const first = [card('0075', 'g1'), card('1111', 'g1')];

  assert.deepEqual(keys(first, read('0075', '1111')), ['chase:0075', 'chase:1111'], 'the same sign-in again');
  assert.deepEqual(keys(first, read('0075', '1111', '3333')), ['chase:0075', 'chase:1111', 'chase:3333'], 'a new card');
  assert.deepEqual(keys(first, read('0075', '2222')), ['chase:0075-2', 'chase:2222'],
    'another sign-in: of g1 only 0075 is here (not more than half), so its 0075 is another card');
  const both = [...first, card('0075-2', 'g2'), card('2222', 'g2')];
  assert.deepEqual(keys(both, read('0075', '2222')), ['chase:0075-2', 'chase:2222'], 'and it keeps that key');
  assert.deepEqual(keys(both, read('0075', '1111')), ['chase:0075', 'chase:1111']);
  assert.deepEqual(keys([card('0075', 'g1')], read('0075', '2222')), ['chase:0075', 'chase:2222'],
    'a group of one card cannot be told apart: taken as the same');
});

test('a card gone from its Chase list stays with its sign-in, marked, and is neither out of date nor another sign-in', () => {
  const card = (ending, at) => ({ program: 'chase', programName: 'Chase Ultimate Rewards', accountKey: `chase:${ending}`,
    account: { memberSuffix: ending, tier: null, status: null }, points: { balance: 100 }, awards: [], sourcePage: 'overview',
    capturedAt: at, chaseGroupAt: at });
  let records = {};
  // As background/capture.js saves a list read.
  const read = (endings, at) => {
    const before = records;
    const saved = [];
    for (const record of chaseCardKeys(records, endings.map((ending) => card(ending, at)))) {
      const applied = applyCapture(records, [], record);
      records = applied.records;
      saved.push(applied.saved.after.accountKey);
    }
    records = markMissingChaseCards(before, records, saved, at);
  };
  const SEP = '2026-09-01T10:00:00.000Z';
  const NOV = '2026-11-20T10:00:00.000Z';
  const settings = normalizeSettings({ syncPrograms: ['chase'] });
  read(['2468', '0075', '6004'], SEP);
  read(['2468', '0075'], NOV); // 6004 closed

  assert.equal(records['chase:6004'].chaseMissingSince, NOV);
  assert.equal(records['chase:6004'].points.balance, 100, 'its last balance stays');
  const { accounts } = buildDashboard(records, settings, '2026-11-22');
  const groups = accountGroupsForDisplay(accounts);
  assert.deepEqual(groups.map((group) => group.map(({ accountKey }) => accountKey).sort()), [['chase:0075', 'chase:2468', 'chase:6004']],
    'still one card on the main page');
  assert.equal(accounts.find(({ accountKey }) => accountKey === 'chase:6004').stale, false);
  const status = { lastResult: 'ok', signedInAccounts: ['chase:2468', 'chase:0075'] };
  assert.equal(accountIssue(programById('chase'), status, groups[0], accounts), null, 'not taken for another sign-in');
  assert.deepEqual(dueReminders({ records, settings, notified: {}, today: '2027-01-30' }).notifications.map(({ id }) => id.split('|')[1]).sort(),
    ['chase:0075', 'chase:2468'], 'no "该刷新了" for it');

  // Read again without it: it stays marked since the first time. Another card goes: the sign-in is still known by the one left.
  read(['2468', '0075'], '2026-11-21T10:00:00.000Z');
  assert.equal(records['chase:6004'].chaseMissingSince, NOV);
  read(['2468'], '2026-11-22T10:00:00.000Z');
  assert.deepEqual(Object.keys(records).sort(), ['chase:0075', 'chase:2468', 'chase:6004'], 'the card left keeps its record, no "-2"');
  assert.ok(records['chase:0075'].chaseMissingSince);

  // Back on the list: read, and the mark is gone.
  read(['2468', '6004'], '2026-11-23T10:00:00.000Z');
  assert.equal(records['chase:6004'].chaseMissingSince, undefined);
  assert.equal(records['chase:6004'].capturedAt, '2026-11-23T10:00:00.000Z');

  // Another sign-in's list leaves this one's cards alone.
  read(['7777', '8888'], '2026-11-24T10:00:00.000Z');
  assert.equal(records['chase:2468'].chaseMissingSince, undefined);
  assert.equal(records['chase:6004'].chaseMissingSince, undefined);
});

test('only the selected Freedom Flex gets its quarterly tracker and keeps it on balance-only refreshes', () => {
  const rows = ['Freedom Flex (...0075) 25 pts', 'Freedom Flex (...6004) 22 pts', '...2468) 23 pts'];
  const capturedAt = '2026-11-22T12:00:00Z';
  const read = (meter, ending = '0075', list = rows) => parseChasePage({ url: CHASE.overviewUrl,
    textMatches: [`...${ending}) 25 Available points`], sectionMatches: sectionMatches(list), meter, capturedAt }).records;
  for (const [meter, unit, value] of [
    [{ matches: ['$0.00/$75.00 earned'] }, 'cash', 0],
    [{ matches: ['$25.43 earned'] }, 'cash', 25.43],
    [{ matches: ['You earned your $75 max in 5% cash back rewards for this quarter'] }, 'cash', 75],
    [{ matches: ['$1,250.25 of $1,500 spent'] }, 'spend', 1250.25],
    [{ matches: [], percent: 42.5 }, 'percent', 42.5],
  ]) {
    const [flex, ...other] = read(meter);
    assert.deepEqual(flex.chaseQuarterlyProgress, { unit, value, capturedAt, quarter: '2026 Q4' });
    assert.ok(other.every((r) => !r.chaseQuarterlyProgress));
    const { records } = applyCapture({}, [], flex);
    const next = applyCapture(records, [], read(undefined)[0]);
    assert.deepEqual(next.saved.after.chaseQuarterlyProgress, flex.chaseQuarterlyProgress);
  }
  assert.ok(read({ matches: ['$22/$75 earned'] }, '2468').every((r) => !r.chaseQuarterlyProgress));
  assert.ok(read({ matches: ['$22/$75 earned'] }, '0075',
    ['Freedom Flex (...00075) 25 pts', 'Freedom Flex (...10075) 25 pts']).every((r) => !r.chaseQuarterlyProgress));
  for (const meter of [{ matches: ['$0', '$75'] }, { matches: ['$79/$75 earned'] },
    { matches: ['$12/$75 earned', '$19/$75 earned'] }, { percent: 105 }]) {
    assert.equal(read(meter)[0].chaseQuarterlyProgress, undefined);
  }
});

test("a Freedom Flex's own home is read for that card alone, without the card list", () => {
  const capturedAt = '2026-11-22T12:00:00Z';
  const flexHome = (ending, meter) => parseChasePage({ url: FLEX_HOME, textMatches: [`...${ending})\n1,250\nAvailable points`], meter, capturedAt,
    followCard: '0075' });
  const read = flexHome('0075', { matches: ['$12.34/$75.00'], percent: null });
  assert.equal(read.ok, true, 'no card list needed: the list was read just before');
  assert.equal(read.cardOnly, true);
  const [flex] = read.records;
  assert.deepEqual([flex.accountKey, flex.points.balance, flex.chaseQuarterlyCard], ['chase:0075', 1_250, true]);
  assert.deepEqual([flex.chaseQuarterlyProgress.unit, flex.chaseQuarterlyProgress.value], ['cash', 12.34]);
  assert.equal(flex.chaseGroupAt, undefined, 'the card stays in the group its list read gave it');
  assert.equal(flexHome('0075').records[0].chaseQuarterlyProgress, undefined, 'no tracker: the balance alone');
  assert.equal(flexHome('2468').reason, 'wrong-card', 'Chase did not switch to the Flex');
  assert.equal(parseChasePage({ url: FLEX_HOME, textMatches: [], followCard: '0075' }).reason, 'balance-unavailable');
  assert.equal(chaseQuarterlyReads({ read: { links: [{ label: 'Choose Freedom Flex (...0075)', href: FLEX_HOME }] }, parsed: read }), null,
    'nothing more to read after it');
  // It keeps its group: merged into the stored card, the other cards untouched.
  const stored = { ...flex, chaseGroupAt: '2026-11-22T11:59:00Z', chaseQuarterlyProgress: undefined, points: { balance: 1_000 } };
  const { records } = applyCapture({ 'chase:0075': stored }, [], flex);
  assert.equal(records['chase:0075'].chaseGroupAt, '2026-11-22T11:59:00Z');
  assert.equal(records['chase:0075'].points.balance, 1_250);
});

test("a Chase card's name is read from its list row, without Chase, Card or the marks", () => {
  assert.equal(chaseCardName('Sapphire Preferred (...2468), 36,842 pts'), 'Sapphire Preferred');
  assert.equal(chaseCardName('Freedom Flex (...0075), Available Points: 1,250 pts'), 'Freedom Flex');
  assert.equal(chaseCardName('Chase Sapphire Preferred® (...2468)'), 'Sapphire Preferred');
  assert.equal(chaseCardName('Ink Business Preferred® Credit Card (...1234) 5 pts'), 'Ink Business Preferred');
  assert.equal(chaseCardName('Freedom Unlimited ending in 6004 0 pts'), 'Freedom Unlimited');
  assert.equal(chaseCardName('(...2468) 36,842 pts'), null, 'a row with no name');
  assert.equal(chaseCardName(`${'A'.repeat(45)} (...2468) 1 pts`), null, 'too long to be a card name');
  // A row without a name leaves the record without one, so a stored name stays.
  const parsed = parseChasePage({ url: CHASE.selectorUrl, textMatches: ['x'],
    sectionMatches: { 'chase-accounts': ['...2468) 36,842 pts', 'Freedom Flex (...0075) 1,250 pts'] } });
  assert.deepEqual(parsed.records.map((r) => 'chaseCardName' in r), [false, true]);
  assert.deepEqual(parsed.records.map((r) => r.chaseQuarterlyCard), [false, true]);
});

test("a visit reads Chase in place: the card list as shown, or on a card's home that card alone", () => {
  assert.deepEqual(chaseVisitInPlace(CHASE.selectorUrl), {});
  assert.deepEqual(chaseVisitInPlace(`${CHASE.overviewUrl}?AI=3`), { cardHome: true });
  assert.equal(chaseVisitInPlace('https://ultimaterewardspoints.chase.com/travel'), null);

  const capturedAt = '2026-11-22T12:00:00Z';
  const home = (matches, meter) => parseChasePage({ url: CHASE.overviewUrl, textMatches: matches, meter, capturedAt, cardHome: true });
  const sapphire = home(['...2468) 36,842 Available points']);
  assert.deepEqual([sapphire.ok, sapphire.cardOnly, sapphire.cardHome, sapphire.activeCard], [true, true, true, '2468']);
  assert.deepEqual(sapphire.records.map((r) => [r.accountKey, r.points.balance, r.chaseQuarterlyCard]), [['chase:2468', 36_842, undefined]],
    'that card only, and not taken for a Freedom without a tracker');
  const flex = home(['...0075) 1,400 Available points'], { matches: ['$12.34 earned'] });
  assert.deepEqual([flex.records[0].chaseQuarterlyCard, flex.records[0].chaseQuarterlyProgress.value], [true, 12.34], 'a tracker says it is a Freedom');
  assert.equal(home([]).reason, 'balance-unavailable');
  assert.equal(home(['...0075) 1,400 Available points', '...2468) 36,842 Available points']).reason,
    'balance-unavailable', 'two cards on one home: which one is it?');
  assert.equal(parseChasePage({ url: CHASE.selectorUrl, textMatches: [], capturedAt, cardHome: true }).reason, 'balance-unavailable');
});

test("a card's home updates a card already stored, and only one: the list's sign-in decides between two", () => {
  const card = (key, group, extra = {}) => ({ program: 'chase', accountKey: key, account: { memberSuffix: key.split(':')[1].split('-')[0] },
    chaseGroupAt: group, ...extra });
  const records = Object.fromEntries([card('chase:2468', 'g1'), card('chase:0075', 'g1'), card('chase:0075-2', 'g2'),
    card('chase:6004', 'g1', { chaseMissingSince: '2026-11-01' })].map((r) => [r.accountKey, r]));
  assert.equal(chaseHomeCardKey(records, '2468'), 'chase:2468');
  assert.equal(chaseHomeCardKey(records, '9999'), null, 'a card new to AwardOwl waits for the list');
  assert.equal(chaseHomeCardKey(records, '6004'), null, 'a card gone from its list is not read again');
  assert.equal(chaseHomeCardKey(records, '0075'), null, 'two sign-ins have it: unknown which');
  assert.equal(chaseHomeCardKey(records, '0075', ['chase:0075-2', 'chase:7777']), 'chase:0075-2', 'the sign-in Chase was last read as');
});
