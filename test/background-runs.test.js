// The service worker end to end: one-click runs, settings, notifications and the debug log,
// against a fake chrome.* (test-support/fake-chrome.js). Covers the wiring between the background
// modules; what each page means is tested in the parser and policy tests. Each test starts from a
// fresh install with every site selected (reset) and reads what it needs first, so it runs alone
// as well as with the others.

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { BACKGROUND_SLOTS } from '../src/background/capture.js';
import { OUTLINE_CHARS, OUTLINES_TOTAL_CHARS, keepPageOutline } from '../src/background/debug.js';
import { boa, boaRewardsUrl } from '../src/lib/boa.js';
import { CHASE } from '../src/lib/chase.js';
import { addMonths, todayISO } from '../src/lib/dates.js';
import { DELTA } from '../src/lib/delta.js';
import { DISCOVER, discoverRewardsUrl } from '../src/lib/discover.js';
import { HILTON } from '../src/lib/hilton.js';
import { HYATT } from '../src/lib/hyatt.js';
import { MARRIOTT } from '../src/lib/marriott.js';
import { oneClickStatus } from '../src/lib/one-click-status.js';
import { PROGRAMS } from '../src/lib/programs.js';

import {
  BOA_CARD, DISCOVER_CARD, PAGES, REDIRECTS, USER_TAB, blockedOn, boaCardLink, boaRewardsPage, cleared, fake, fixture, injections, leavesTo, linksOn,
  local, movesOn, notifications, openedOn, readAll, reset, send,
  session, tabs,
} from '../test-support/fake-chrome.js';

beforeEach(() => reset());

test('a refresh of every site keeps only a few background tabs loading at once', async () => {
  const { create, remove } = chrome.tabs;
  const behind = new Set(); // background tabs a run opened, still open
  let most = 0;
  chrome.tabs.create = async (options) => {
    const tab = await create(options);
    if (!options.active) behind.add(tab.id);
    most = Math.max(most, behind.size);
    await new Promise(setImmediate); // a page takes a while to load: the other reads go on meanwhile
    return tab;
  };
  chrome.tabs.remove = async (id) => {
    behind.delete(id);
    return remove(id);
  };
  try {
    const res = await readAll();
    assert.deepEqual(res.results.map((r) => [r.programId, r.ok]), PROGRAMS.map((p) => [p.id, true]));
    assert.equal(most, BACKGROUND_SLOTS, `at most ${BACKGROUND_SLOTS} at once (most: ${most})`);
    assert.equal(behind.size, 0);
  } finally {
    Object.assign(chrome.tabs, { create, remove });
  }
});

test('one click reads every selected program and saves one account each', async () => {
  for (const program of PROGRAMS) {
    assert.equal((await send({ type: 'setSyncProgram', programId: program.id, enabled: true })).ok, true);
  }
  const res = await send({ type: 'oneClick' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.results.map((r) => [r.programId, r.ok, r.result]), PROGRAMS.map((p) => [p.id, true, 'ok']));
  assert.equal(Object.keys(local.dump().records).length, PROGRAMS.length);
  assert.deepEqual([...tabs.values()], [USER_TAB], 'every tab a run opened is closed and the user is back on their tab');
  assert.equal(session.dump().progress.running, false);

  const united = res.results.find((r) => r.programId === 'united');
  assert.deepEqual(united.steps.map((step) => step.page), ['overview', 'travel-bank'],
    'the overview already lists the PlusPoints batches, so their page is skipped');
  const aeroplan = res.results.find((r) => r.programId === 'aeroplan');
  assert.deepEqual(aeroplan.steps.map((step) => step.page), ['overview', 'eupgrades'], 'an Elite member\'s points never expire: Activity is skipped');
  const aeroplanCard = res.dashboard.accounts.find((acc) => acc.program === 'aeroplan');
  assert.deepEqual([aeroplanCard.account.tier, aeroplanCard.points.balance, aeroplanCard.tierProgress.sqc, aeroplanCard.credits.eUpgrades.entries.length],
    ['Aeroplan 35K', 87_654, 41_250, 2]);
  const cathayCard = res.dashboard.accounts.find((acc) => acc.program === 'cathay');
  assert.deepEqual([cathayCard.account.tier, cathayCard.points.balance, cathayCard.tierProgress.statusPoints], ['Cathay Gold', 123_456, 450]);
  const jalCard = res.dashboard.accounts.find((acc) => acc.program === 'jal');
  assert.deepEqual([jalCard.account.tier, jalCard.points.balance, jalCard.points.expiresAt, jalCard.points.expiringBalance, jalCard.tierProgress.flyOnPoints],
    ['JMB Crystal', 48_250, '2027-01-31', 1200, 36_420]);
  for (const step of res.results.flatMap((r) => r.steps)) {
    assert.ok(Number.isFinite(step.timing.loadMs) && Number.isFinite(step.timing.readMs), `${step.page} keeps its timing`);
  }
  const bilt = res.dashboard.accounts.find((acc) => acc.program === 'bilt');
  assert.ok(bilt.credits.biltCash.balance.amount > 0);
  const chase = res.dashboard.accounts.find((acc) => acc.program === 'chase');
  assert.equal(chase.accountKey, 'chase:2468');
  assert.equal(chase.points.balance, 36_842);
  assert.equal(chase.points.expiresAt, null);
});

test('BoA reads the overview, then each Customized Cash Rewards card\'s Rewards page by its link, in a tab of its own', async () => {
  const second = 'test-card-6789';
  linksOn.get(boa.openUrl).push(boaCardLink(second, '6789'));
  REDIRECTS[boaRewardsUrl(second)] = boaRewardsPage(second);
  PAGES[boaRewardsPage(second)] = PAGES[boaRewardsPage(BOA_CARD)].replace('4321', '6789').replace('$123.45', '$0.00');
  const [run] = (await send({ type: 'oneClick', programIds: ['boa'] })).results;
  assert.equal(run.result, 'ok');
  assert.deepEqual(run.steps.map(({ page, ok }) => [page, ok]), [['overview', true], ['rewards', true], ['rewards', true]]);
  const { records } = local.dump();
  assert.deepEqual([records['boa:4321'].boaSpending.spent, records['boa:6789'].boaSpending.spent], [123.45, 0]);
  assert.equal(records['boa:6789'].url, 'https://secure.bankofamerica.com/customer/myrewards/points/landing.go',
    'the card\'s own address (its adx) is not kept');
  assert.equal(openedOn.get(boaRewardsPage(BOA_CARD)), 1, 'the spending progress is opened on each card\'s page');
  assert.deepEqual([...tabs.values()], [USER_TAB], 'its tab is closed');
});

test('BoA signed out: the overview goes to the sign-in, and the run says to sign in', async () => {
  REDIRECTS[boa.openUrl] = 'https://www.bankofamerica.com/?SMAUTHReason=0&METHOD=GET&TARGET=-SM-https%3a%2f%2fsecure.bankofamerica.com%2Faccounts-home%2F';
  const [run] = (await send({ type: 'oneClick', programIds: ['boa'] })).results;
  assert.equal(run.result, 'login-needed');
  assert.equal(local.dump().records?.['boa:4321'], undefined);
});

test('a BoA card whose Rewards page goes back to the overview is reported, and the overview\'s cards are kept', async () => {
  REDIRECTS[boaRewardsUrl(BOA_CARD)] = `${boa.openUrl}?request_locale=en-us&msgId=default_error&source=aipd&target=consumerao`;
  const [run] = (await send({ type: 'oneClick', programIds: ['boa'] })).results;
  assert.equal(run.result, 'partial');
  assert.equal(run.steps.at(-1).reason, 'page-redirect');
  assert.ok(local.dump().records['boa:4321'], 'the card the overview lists is saved');
});

test('Discover reads the summary, then each Discover card\'s rewards page in the same tab, and keeps progress with its card', async () => {
  const refresh = async () => (await send({ type: 'oneClick', programIds: [DISCOVER.id] })).results[0];
  const saved = (ending) => local.dump().records[`discover:${ending}`]?.discoverQuarterly;
  const rewardsUrl = discoverRewardsUrl(DISCOVER_CARD);
  assert.equal((await refresh()).result, 'ok');
  assert.deepEqual(injections.map(({ expectedPage }) => expectedPage), [DISCOVER.overviewUrl, rewardsUrl]);
  assert.equal(injections[0].id, injections[1].id);
  assert.equal(saved('4321').earned, 18.42);
  assert.deepEqual(Object.keys(local.dump().records).filter((key) => key.startsWith('discover:')), ['discover:4321']);
  assert.match((await refresh()).text, /本次无变化/);

  PAGES[DISCOVER.overviewUrl] = PAGES[DISCOVER.overviewUrl].replaceAll('4321', '5678');
  PAGES[rewardsUrl] = PAGES[rewardsUrl].replace('4321', '5678').replace('$18.42', '$20.00');
  assert.equal((await refresh()).result, 'ok');
  assert.equal(saved('5678').earned, 20);
  assert.equal(saved('4321').earned, 18.42);

  // A rewards page of another card than the summary listed: nothing is saved for either.
  PAGES[rewardsUrl] = PAGES[rewardsUrl].replace('5678', '1111').replace('$20.00', '$21.00');
  assert.equal((await refresh()).result, 'partial');
  assert.equal(saved('5678').earned, 20);
  assert.equal(saved('1111'), undefined);

  PAGES[rewardsUrl] = '<main><p>Loading…</p></main>';
  assert.equal((await refresh()).result, 'partial');
  assert.equal(saved('5678').earned, 20);
  const { text } = await send({ type: 'debugLog' });
  assert.match(text, /page program=discover page=quarterly ok=true .*found=member,progress/);
  assert.doesNotMatch(text, /18\.42|20\.00|4321|5678|AbC/);
});

test("Discover waits while Capital One sends a card's rewards page through its root first", async () => {
  const root = 'https://myaccounts.capitalone.com/';
  const rewardsUrl = discoverRewardsUrl(DISCOVER_CARD);
  REDIRECTS[rewardsUrl] = root;
  movesOn.set(root, rewardsUrl);
  const [run] = (await send({ type: 'oneClick', programIds: [DISCOVER.id] })).results;
  assert.equal(run.result, 'ok');
  assert.equal(local.dump().records['discover:4321'].discoverQuarterly.earned, 18.42);

  movesOn.delete(root);
  const [stuck] = (await send({ type: 'oneClick', programIds: [DISCOVER.id] })).results;
  assert.equal(stuck.result, 'partial');
  assert.equal(stuck.steps.at(-1).reason, 'page-redirect');
});

test('Discover resumes an interrupted rewards read on the final rewards URL', async () => {
  const url = discoverRewardsUrl(DISCOVER_CARD);
  const finalUrl = url.replace('%2F', '%2f');
  leavesTo.set(url, finalUrl);
  PAGES[finalUrl] = PAGES[url];
  const [run] = (await send({ type: 'oneClick', programIds: [DISCOVER.id] })).results;
  assert.equal(run.result, 'ok');
  assert.equal(injections.at(-1).expectedPage, finalUrl);
  assert.equal(local.dump().records['discover:4321'].discoverQuarterly.earned, 18.42);
});

test("a card's own button reads only its site", async () => {
  const before = local.dump().records;
  const res = await send({ type: 'oneClick', programIds: ['bilt'] });
  assert.deepEqual(res.results.map((r) => r.programId), ['bilt']);
  const after = local.dump().records;
  for (const [key, record] of Object.entries(after)) {
    if (record.program !== 'bilt') assert.equal(record.capturedAt, before[key].capturedAt, `${key} was not read again`);
  }
  assert.deepEqual([...tabs.values()], [USER_TAB]);
});

test('a run of every site passes over the sites read in full within the hour; a chosen site is read anyway', async () => {
  for (const program of PROGRAMS) await send({ type: 'setSyncProgram', programId: program.id, enabled: true });
  const first = await send({ type: 'oneClick', skipFresh: true });
  assert.deepEqual(first.results.filter((r) => r.result !== 'ok').map((r) => r.programId), [], 'nothing read yet: every site is read');
  // Marriott missed a page last time: it is read again, and only it.
  const { autoRefresh } = await chrome.storage.local.get('autoRefresh');
  await chrome.storage.local.set({ autoRefresh: { ...autoRefresh, marriott: { ...autoRefresh.marriott, lastResult: 'partial' } } });
  const before = local.dump().records;
  const again = await send({ type: 'oneClick', skipFresh: true });
  assert.deepEqual(again.results.map((r) => r.programId), PROGRAMS.map((p) => p.id), 'every site keeps its line, in order');
  assert.deepEqual(again.results.filter((r) => !r.fresh).map((r) => [r.programId, r.result]), [['marriott', 'ok']]);
  for (const [key, record] of Object.entries(local.dump().records)) {
    if (record.program !== 'marriott') assert.equal(record.capturedAt, before[key].capturedAt, `${key} was not read again`);
  }
  const status = oneClickStatus(again, again.dashboard.settings);
  assert.equal(status.text, '抓取完成', 'said of the one site read (its page warns)');
  assert.deepEqual(status.details.at(-1), { name: '1 小时内读全过', text: `${PROGRAMS.filter((p) => p.id !== 'marriott').map((p) => p.name).join('、')}，这次没再读` });
  assert.match((await send({ type: 'debugLog' })).text, / capture\.dispatch programs=\S*hyatt\S* reason=fresh/);

  const skipped = await send({ type: 'oneClick', skipFresh: true });
  assert.ok(skipped.results.every((r) => r.fresh), 'all read in full a moment ago');
  assert.equal(oneClickStatus(skipped, skipped.dashboard.settings).text, '都在 1 小时内读全过');
  const chosen = await send({ type: 'oneClick', programIds: ['hyatt'] });
  assert.deepEqual(chosen.results.map((r) => [r.programId, r.result]), [['hyatt', 'ok']], 'a card\'s own button reads anyway');
});

test('a legacy four-digit record stays readable beside a new five-digit capture', async () => {
  await readAll();
  const legacyKey = 'marriott:6789';
  const currentKey = 'marriott:56789';
  const { records } = await local.get('records');
  await local.set({ records: {
    ...records,
    [legacyKey]: { ...records[currentKey], accountKey: legacyKey, account: { memberLast4: '6789' }, points: { balance: 100 } },
  } });
  try {
    const { dashboard } = await send({ type: 'oneClick', programIds: ['marriott'] });
    const accounts = new Map(dashboard.accounts.filter((record) => record.program === 'marriott').map((record) => [record.accountKey, record]));
    assert.equal(accounts.get(legacyKey).account.memberSuffix, '6789');
    assert.equal(accounts.get(legacyKey).points.balance, 100);
    assert.equal(accounts.get(currentKey).account.memberSuffix, '56789');
    assert.notEqual(accounts.get(currentKey).points.balance, 100);
  } finally {
    await send({ type: 'deleteAccounts', accountKeys: [legacyKey] });
  }
});

test('a refresh upgrades its own four-digit overview when a detail page reveals five', async () => {
  const shortKey = 'delta:5678';
  const fullKey = 'delta:45678';
  const overview = PAGES[DELTA.overviewUrl];
  const certificates = PAGES[DELTA.certificatesUrl];
  await send({ type: 'deleteAccounts', accountKeys: [fullKey] });
  try {
    PAGES[DELTA.certificatesUrl] = certificates.replace('<span>MILES AVAILABLE</span><span>28,640</span>', '');
    PAGES[DELTA.overviewUrl] = overview.replace('7312345678', 'XXXX5678');
    const first = await send({ type: 'oneClick', programIds: [DELTA.id] });
    assert.equal(first.results[0].result, 'ok');
    assert.equal(local.dump().records[shortKey], undefined);
    assert.equal(local.dump().records[fullKey].points.balance, 28_640);
    assert.ok(local.dump().records[fullKey].awards.length > 0);
    assert.equal(Object.hasOwn(local.dump().series, shortKey), false, 'the history moves with the record');
    assert.equal(local.dump().series[fullKey].points.at(-1).v, 28_640);

    PAGES[DELTA.overviewUrl] = PAGES[DELTA.overviewUrl].replace('28,640', '28,740');
    const repeat = await send({ type: 'oneClick', programIds: [DELTA.id] });
    assert.match(repeat.results[0].changes.join('\n'), /里程 \+100（28,640 → 28,740）/);
    assert.equal(local.dump().records[shortKey], undefined);
    assert.equal(local.dump().records[fullKey].points.balance, 28_740);
    await send({ type: 'deleteAccounts', accountKeys: [fullKey] });
    assert.equal(Object.hasOwn(local.dump().series, fullKey), false, 'deleting the account deletes its history');
  } finally {
    PAGES[DELTA.overviewUrl] = overview;
    PAGES[DELTA.certificatesUrl] = certificates;
  }
});

test('a permission the user took back is remembered until it is granted again', async () => {
  const revoked = async () => (await send({ type: 'dashboard' })).dashboard.revokedPrograms;
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise(setImmediate); };
  fake.hostGranted = false;
  try {
    chrome.permissions.onRemoved.listeners[0]({ origins: [...CHASE.origins] });
    await settle();
    assert.deepEqual(await revoked(), ['chase'], 'the popup will not ask for it on its own');
    fake.hostGranted = true;
    assert.deepEqual(await revoked(), [], 'granted again (in Chrome, say) is no longer revoked');
    fake.hostGranted = false;
    chrome.permissions.onAdded.listeners[0]({ origins: [...CHASE.origins] });
    await settle();
    assert.deepEqual(await revoked(), [], 'and the grant takes it off the list');
  } finally {
    fake.hostGranted = true;
  }
});

test('a disabled program disappears from the popup and returns with its saved data when enabled', async () => {
  await readAll();
  const before = local.dump();
  const hidden = await send({ type: 'setSyncProgram', programId: 'chase', enabled: false });
  assert.equal(hidden.ok, true);
  assert.equal(hidden.dashboard.accounts.some((account) => account.program === 'chase'), false);
  assert.deepEqual(local.dump().records, before.records);
  assert.deepEqual(local.dump().series, before.series);

  const restored = await send({ type: 'setSyncProgram', programId: 'chase', enabled: true });
  assert.equal(restored.dashboard.accounts.find((account) => account.program === 'chase').points.balance, 36_842);
  assert.deepEqual(local.dump().records, before.records);
});

test('every page a read reaches keeps its structure for the debug log, read or not', async () => {
  const empty = '<main><h1>Choose card</h1></main>';
  const listPage = PAGES[CHASE.selectorUrl];
  delete REDIRECTS[CHASE.selectorUrl];
  PAGES[CHASE.selectorUrl] = empty;
  try {
    await send({ type: 'clearDebugLog' });
    assert.equal((await send({ type: 'debugLog' })).outlines, 0);
    const res = await send({ type: 'oneClick', programIds: ['chase'] });
    assert.equal(res.results[0].ok, false);
    const { text: log, outlines } = await send({ type: 'debugLog' });
    assert.match(log, / page program=chase page=overview ok=false reason=balance-unavailable .*visible=true outlineChars=\d+\n/,
      'read in front: the tab was on screen, noted on the read\'s own line');
    assert.doesNotMatch(log, /outline\.saved/);
    assert.equal(outlines, 1);
    // The log ends with the page's structure, under a heading of checked fields.
    assert.match(log, /\n\n读过的页面结构（不含文字内容，每页只留最近一次）：1 页\n\n== chase · overview · \/account-selector · balance-unavailable · one-click · \d{4}-\d\d-\d\d \d\d:\d\d:\d\d · 标签页在前台 · readyState complete\n/);
    assert.match(log, /\n<main>/, 'then the structure itself');
    // A page that read fine keeps its structure too, in place of the failed one of the same page.
    PAGES[CHASE.selectorUrl] = listPage;
    await send({ type: 'oneClick', programIds: ['chase'] });
    const after = await send({ type: 'debugLog' });
    assert.match(after.text, / page program=chase page=overview ok=true .*visible=true outlineChars=\d+\n/);
    assert.match(after.text, /\n== chase · overview · \/account-selector · 读到了 · one-click · /);
    assert.doesNotMatch(after.text, /== chase · overview · \S+ · balance-unavailable/);
    // Clearing the log clears these too.
    await send({ type: 'clearDebugLog' });
    const cleared = await send({ type: 'debugLog' });
    assert.equal(cleared.outlines, 0);
    assert.doesNotMatch(cleared.text, /读过的页面结构/);
  } finally {
    PAGES[CHASE.selectorUrl] = listPage;
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
    await send({ type: 'deleteAccounts', accountKeys: ['chase:0075', 'chase:6004'] });
  }
});

test("each page's structure is stored on its own, and all of them stay under the limit, the oldest dropped", async () => {
  await readAll();
  const keys = () => Object.keys(local.dump()).filter((key) => key.startsWith('pageOutline:')).sort();
  const pages = keys();
  assert.ok(pages.length > PROGRAMS.length, `one key per page read (${pages.length})`);
  assert.deepEqual(Object.keys(local.dump().pageOutlineIndex).map((id) => `pageOutline:${id}`).sort(), pages);
  const { outlines } = await send({ type: 'debugLog' });
  assert.equal(outlines, pages.length);

  // Big pages: the newest stay, within OUTLINES_TOTAL_CHARS, and a page's own key is all a read writes.
  const huge = 'x'.repeat(OUTLINE_CHARS);
  const writes = [];
  const { set } = local;
  local.set = async (items) => {
    writes.push(Object.keys(items).sort());
    return set(items);
  };
  try {
    for (let i = 0; i < 20; i += 1) await keepPageOutline({ program: 'test', page: `p${i}`, ok: true, source: 'one-click', outline: huge });
  } finally {
    local.set = set;
  }
  assert.ok(writes.every((written) => written.length === 2 && /^pageOutline:test:p\d+$/.test(written[0]) && written[1] === 'pageOutlineIndex'),
    'each write is one page and the index');
  const kept = keys();
  const total = kept.reduce((sum, key) => sum + local.dump()[key].outline.length, 0);
  assert.ok(total <= OUTLINES_TOTAL_CHARS, `${total} chars kept`);
  assert.equal(kept.length, OUTLINES_TOTAL_CHARS / OUTLINE_CHARS);
  assert.ok(kept.includes('pageOutline:test:p19') && !kept.includes('pageOutline:test:p0'), 'the oldest went first');
  assert.ok(!pages.some((key) => kept.includes(key)), "the earlier, smaller pages were older still");

  await send({ type: 'clearDebugLog' });
  assert.deepEqual(keys(), []);
  assert.equal(local.dump().pageOutlineIndex, undefined);
});

test('a site dialog over the award list keeps the stored awards and reports the page', async () => {
  await readAll();
  const before = Object.values(local.dump().records).find((r) => r.program === 'marriott').awards.map((a) => a.id);
  assert.ok(before.length);
  blockedOn.set(MARRIOTT.overviewUrl, ['awards']);
  try {
    const res = await send({ type: 'oneClick' });
    const marriott = res.results.find((r) => r.programId === 'marriott');
    assert.equal(marriott.result, 'blocked-by-dialog');
    assert.equal(marriott.action.url, MARRIOTT.overviewUrl);
    const after = Object.values(local.dump().records).find((r) => r.program === 'marriott');
    assert.deepEqual(after.awards.map((a) => a.id), before);
    assert.equal(local.dump().autoRefresh.marriott.lastBlockedPage, 'awards');
    assert.equal(notifications.filter((n) => n.id.startsWith('dialog-blocked|')).length, 0, 'one-click shows it in the popup instead');
  } finally {
    blockedOn.clear();
  }
});

// Everything a capture saved that could identify the user or show what they hold.
function personalValues(records) {
  const values = new Set();
  const add = (v) => { if (v != null && String(v).length >= 3) values.add(String(v)); };
  for (const r of Object.values(records)) {
    add(r.account?.memberSuffix);
    add(r.url);
    add(r.points?.balance);
    if (r.points?.balance != null) add(r.points.balance.toLocaleString('en-US'));
    add(r.points?.lastActivity);
    add(r.points?.expiresAt);
    for (const credit of Object.values(r.credits || {})) {
      add(credit.balance?.amount ?? (typeof credit.balance === 'number' ? credit.balance : null));
      for (const entry of credit.entries || []) { add(entry.label); add(entry.amount); add(entry.expiresAt); }
    }
    for (const award of r.awards || []) { add(award.label); add(award.expiresAt); add(award.amount); }
  }
  return values;
}
test('the debug log describes the runs without anything personal', async () => {
  await readAll();
  // A second run with a site dialog over Marriott's awards.
  blockedOn.set(MARRIOTT.overviewUrl, ['awards']);
  await send({ type: 'oneClick' });
  const res = await send({ type: 'debugLog' });
  assert.equal(res.ok, true);
  assert.ok(res.count > 0);
  const { text } = res;
  assert.match(text, /^AwardOwl 调试日志/);
  assert.match(text, /插件 0\.2\.0 · Chrome \? · mac/);
  assert.match(text, / run\.start program=delta source=one-click foreground=true\n/);
  assert.match(text, / page program=marriott page=awards ok=true reason=blocked-by-dialog .*blocked=awards/);
  assert.match(text, / run\.end program=hyatt result=ok ms=\d+ changes=\d+/);
  assert.match(text, / page program=hyatt page=awards ok=true .*found=member,tier,balance.*awards/, 'what the parse found');
  assert.ok(injections.find(({ url }) => url === HYATT.awardsUrl).anchors.includes('description'), 'the parser markers are counted on the page');
  assert.match(text, / awards\.apply program=hyatt source=one-click action=replace reason=current-list /, 'every program with awards, not just Hilton');
  assert.match(text, / awards\.apply program=marriott /);
  assert.doesNotMatch(text, / awards\.apply program=(?:united|bilt|chase|discover) /, 'programs without an award list log none');

  // Log lines carry today's timestamp, so dates are only a leak when they are not today.
  const stamps = new Set(text.match(/\d{4}-\d{2}-\d{2}(?= \d{2}:)/g));
  const values = personalValues(local.dump().records);
  assert.ok(values.size > 30, 'the check has member numbers, balances, awards and dates to look for');
  const leaks = [...values].filter((value) => !stamps.has(value) && text.includes(value));
  assert.deepEqual(leaks, []);
  // The pages' structure at the end has each page's path, not its address.
  assert.match(text, /\n== hyatt · awards · \/profile\/en-US\/awards · 读到了 · one-click · /);
  assert.doesNotMatch(text, /https?:|www\./);
});

test('award diagnostics distinguish keeping old awards from clearing them (Hilton)', async () => {
  await send({ type: 'setSyncProgram', programId: 'hilton', enabled: true });
  const original = PAGES[HILTON.overviewUrl];
  const future = addMonths(todayISO(), 2);
  const active = original.replaceAll('Dec 3, 2026', future).replace('Jul 18, 2027', future);
  try {
    PAGES[HILTON.overviewUrl] = active;
    await send({ type: 'oneClick' });
    PAGES[HILTON.overviewUrl] = active.slice(0, active.indexOf('<div role="dialog">'));
    const incomplete = await send({ type: 'oneClick' });
    const pending = oneClickStatus(incomplete);
    assert.deepEqual(pending.awards.hilton, { result: 'ok', layout: 'inline', changes: 0, extra: 1 });
    assert.equal(incomplete.dashboard.accounts.find((r) => r.program === 'hilton').awards.length, 3);

    const used = `<section data-testid="rewards-used"><div data-testid="award-card-used">Free Night Reward</div></section>`;
    PAGES[HILTON.overviewUrl] = fixture('hilton-overview-no-rewards').replace('</main>', `${used}</main>`);
    const cleared = await send({ type: 'oneClick' });
    const status = oneClickStatus(cleared);
    assert.equal(cleared.dashboard.accounts.find((r) => r.program === 'hilton').awards.length, 0);
    assert.equal(status.awards.hilton.layout, 'list');
    assert.equal(status.details.find((detail) => detail.name === HILTON.name).items.filter((line) => line.startsWith('移除')).length, 3);

    const view = { cards: { hilton: 1 }, stored: { hilton: 0 }, shown: { hilton: 0 } };
    await send({ type: 'popupDiagnostic', event: 'awards.view', fields: view });
    await send({ type: 'popupDiagnostic', event: 'awards.status', fields: { ...status.awards.hilton, program: 'hilton', accountKey: 'hilton:54321', expiresAt: future } });
    assert.equal((await send({ type: 'popupDiagnostic', event: 'run.end', fields: {} })).ok, false);
    await send({ type: 'popupDiagnostic', event: 'hint', fields: { kind: 'stale', programs: ['hyatt'], reason: 'no-awards', text: 'World of Hyatt 还没读到券' } });
    // The popup opened again, showing the same: nothing new to log.
    await send({ type: 'popupDiagnostic', event: 'awards.view', fields: view });
    await send({ type: 'popupDiagnostic', event: 'hint', fields: { kind: 'stale', programs: ['hyatt'], reason: 'no-awards' } });
    const { text } = await send({ type: 'debugLog' });
    assert.equal(text.match(/ awards\.view /g).length, 1);
    assert.equal(text.match(/ hint kind=stale /g).length, 1);
    assert.match(text, / awards\.apply program=hilton source=one-click action=keep reason=incomplete incoming=0 before=3 after=3\n/);
    assert.match(text, / awards\.apply program=hilton source=one-click action=replace reason=confirmed-empty incoming=0 before=3 after=0\n/);
    assert.match(text, / run\.end program=hilton result=ok ms=\d+ changes=\d+ saved=1 created=0 added=0 removed=3\n/);
    assert.doesNotMatch(text, /awards\.diff|capture\.save/);
    assert.match(text, / awards\.view cards=hilton:1 stored=hilton:0 shown=hilton:0\n/);
    assert.match(text, / awards\.status program=hilton result=ok layout=list changes=\d+ extra=0\n/);
    assert.match(text, / hint kind=stale programs=hyatt reason=no-awards(?:\n|$)/, 'the hint\'s text stays out');
    assert.doesNotMatch(text, new RegExp(`hilton:54321|${future}|Hilton Free Night Reward|还没读到券`));
  } finally {
    PAGES[HILTON.overviewUrl] = original;
  }
});

test('a settings change keeps the other settings, even when sent from an older copy', async () => {
  await send({ type: 'saveSettings', settings: { autoCapture: false } }); // on by default
  await send({ type: 'saveSettings', settings: { staleDays: 14 } });
  const { settings } = await send({ type: 'saveSettings', settings: { autoCapture: true } });
  assert.equal(settings.staleDays, 14, 'the switch did not undo the number saved just before');
  assert.equal(settings.autoCapture, true);
  const next = await send({ type: 'saveSettings', settings: { staleDays: 30, syncPrograms: [], autoRefreshDays: 7 } });
  assert.equal(next.settings.autoCapture, true);
  assert.equal(next.settings.syncPrograms.length, PROGRAMS.length, 'only the four refresh and reminder settings are taken');
  assert.equal('autoRefreshDays' in next.settings, false);

  await send({ type: 'setSyncProgram', programId: 'bilt', enabled: false });
  await send({ type: 'setSyncProgram', programId: 'bilt', enabled: true });
  chrome.permissions.onRemoved.listeners[0]({ origins: [...CHASE.origins] });
  const { text } = await send({ type: 'debugLog' });
  assert.match(text, / settings staleDays=14\n/);
  assert.match(text, / settings autoCapture=true\n/);
  assert.match(text, / settings disabled=bilt\n.* settings enabled=bilt\n/s);
  assert.match(text, / permission revoked=chase/);
  assert.match(text, / · 系统通知：开\n/);
});

test('全选 / 全不选 sets every site in one save', async () => {
  await readAll();
  const none = await send({ type: 'setSyncPrograms', programIds: [] });
  assert.deepEqual(none.dashboard.settings.syncPrograms, []);
  assert.deepEqual(none.dashboard.accounts, [], 'every site is hidden; the records stay');
  assert.ok(Object.keys(local.dump().records).length > 0);
  const all = await send({ type: 'setSyncPrograms', programIds: [...PROGRAMS.map((p) => p.id), 'unknown'] });
  assert.deepEqual(all.dashboard.settings.syncPrograms, PROGRAMS.map((p) => p.id));
  const { text } = await send({ type: 'debugLog' });
  const ids = PROGRAMS.map((p) => p.id).join(',');
  assert.ok(text.includes(` settings disabled=${ids}\n`));
  assert.ok(text.includes(` settings enabled=${ids}\n`));
});

test('with notifications off nothing pops up, and turning them back on brings no burst of old reminders', async () => {
  await readAll();
  const long = '2019-06-01T00:00:00.000Z';
  const { records } = local.dump();
  for (const record of Object.values(records)) Object.assign(record, { capturedAt: long, awardsCapturedAt: long });
  await local.set({ records });
  const before = notifications.length;
  assert.equal((await send({ type: 'saveSettings', settings: { notifications: false } })).settings.notifications, false);
  assert.equal(notifications.length, before, 'the stale reminders were not shown');
  assert.ok(Object.keys(local.dump().notified).some((key) => key.startsWith('stale|') && key.endsWith(long)), 'but they count as sent');
  const { text } = await send({ type: 'debugLog' });
  assert.match(text, /notify kind=stale program=\w+ shown=false reason=setting-off/, 'the log says why none showed');
  assert.doesNotMatch(text, /notify[^\n]*\d{3}/, 'no account ending or date gets in');
  assert.equal((await send({ type: 'saveSettings', settings: { notifications: true } })).settings.notifications, true);
  assert.equal(notifications.length, before);
});

test('a test notification gets a new id each time and replaces the last; none when Chrome blocks AwardOwl', async () => {
  const isTest = ({ id }) => id.startsWith('notify-test|');
  const first = await send({ type: 'testNotification' });
  assert.deepEqual([first.ok, first.level, first.os], [true, 'granted', 'mac']);
  await send({ type: 'testNotification' });
  const tests = notifications.filter(isTest);
  assert.equal(tests.length, 2);
  assert.notEqual(tests[0].id, tests[1].id, 'a repeated id would only update the old one silently');
  assert.ok(cleared.has(tests[0].id) && !cleared.has(tests[1].id));
  fake.notificationLevel = 'denied';
  try {
    assert.equal((await send({ type: 'testNotification' })).level, 'denied');
    assert.equal(notifications.filter(isTest).length, 2);
    const { text } = await send({ type: 'debugLog' });
    assert.match(text, /notify kind=notify-test shown=true\n/);
  } finally {
    fake.notificationLevel = 'granted';
  }
});

test('clearing everything empties storage, the debug log and the last result included', async () => {
  await readAll();
  assert.ok(session.dump().lastOneClick);
  assert.equal((await send({ type: 'clearAll' })).ok, true);
  assert.deepEqual(local.dump(), {});
  assert.equal(session.dump().lastOneClick, undefined);
  assert.equal((await send({ type: 'debugLog' })).count, 0);
});

test('a run that ends after everything was cleared writes no data back', async () => {
  for (const program of PROGRAMS) await send({ type: 'setSyncProgram', programId: program.id, enabled: true });
  // Hold Hyatt's first page until "clear all data" has gone through.
  const executeScript = chrome.scripting.executeScript;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  chrome.scripting.executeScript = async (details) => {
    if (tabs.get(details.target.tabId)?.url === HYATT.awardsUrl) await gate;
    return executeScript(details);
  };
  try {
    const run = send({ type: 'oneClick' });
    while (!local.dump().autoRefresh?.hyatt) await new Promise(setImmediate);
    assert.equal((await send({ type: 'clearAll' })).ok, true);
    release();
    await run;
    assert.equal(local.dump().records, undefined);
    assert.equal(local.dump().autoRefresh, undefined, 'the run did not write its status back');
  } finally {
    chrome.scripting.executeScript = executeScript;
  }
});

test("a page read only for parts the account turned off is not opened: United's TravelBank, Delta's certificates, Delta then in the background", async () => {
  await readAll();
  const keyOf = (program) => Object.values(local.dump().records).find((record) => record.program === program).accountKey;
  const pages = async (program) => (await send({ type: 'oneClick', programIds: [program] })).results[0].steps.map(({ page }) => page);
  const frontLines = async () => (await send({ type: 'debugLog' })).text.match(/ run\.start program=delta source=one-click foreground=\w+/g);

  assert.deepEqual(await pages('united'), ['overview', 'travel-bank']);
  await send({ type: 'setSectionShown', accountKey: keyOf('united'), section: 'travelBank', shown: false });
  assert.deepEqual(await pages('united'), ['overview'], 'TravelBank is off: its page is not opened');
  assert.ok(local.dump().records[keyOf('united')].credits.travelBank, 'what it showed last is kept');

  await send({ type: 'setSectionShown', accountKey: keyOf('delta'), section: 'awards', shown: false });
  assert.deepEqual(await pages('delta'), ['overview']);
  assert.match((await frontLines()).at(-1), /foreground=false/, 'nothing left that needs a visible tab');
  await send({ type: 'setSectionShown', accountKey: keyOf('delta'), section: 'awards', shown: true });
  assert.deepEqual(await pages('delta'), ['overview', 'awards']);
  assert.match((await frontLines()).at(-1), /foreground=true/);
});

test('a backup restores into an emptied browser, hidden numbers or not', async () => {
  await readAll();
  const before = local.dump();
  const bodies = [];
  const { download } = chrome.downloads;
  chrome.downloads.download = async ({ url }) => { bodies.push(decodeURIComponent(url.slice(url.indexOf(',') + 1))); };
  try {
    assert.equal((await send({ type: 'exportBackup', popup: { accountOrder: ['x'], theme: 'dark' } })).ok, true);
  } finally {
    chrome.downloads.download = download;
  }
  const [backup] = bodies;
  assert.equal((await send({ type: 'clearAll' })).ok, true);
  // The restore page is a tab of AwardOwl's own: it is answered like the popup, not as a site's page.
  const ownTab = { id: 'award-owl', tab: { id: 7, url: 'chrome-extension://award-owl/src/popup/import.html' },
    url: 'chrome-extension://award-owl/src/popup/import.html', frameId: 0 };
  const preview = await send({ type: 'importData', text: backup, preview: true }, ownTab);
  assert.deepEqual([preview.mode, preview.accounts, preview.localAccounts], ['replace', Object.keys(before.records).length, 0]);
  assert.deepEqual(local.dump().records ?? {}, {}, 'a preview saves nothing');
  assert.deepEqual(await send({ type: 'importData', text: backup }, { ...ownTab, url: 'https://www.hyatt.com/', tab: { id: 8 } }), { ok: true },
    'a site\'s page cannot import');
  const restored = await send({ type: 'importData', text: backup }, ownTab);
  assert.deepEqual(restored.popup, { accountOrder: ['x'], theme: 'dark' });
  assert.deepEqual(local.dump().records, before.records);
  assert.deepEqual(local.dump().series, before.series);
  const again = await send({ type: 'importData', text: backup });
  assert.deepEqual([again.mode, again.added, again.updated, again.kept], ['merge', 0, 0, Object.keys(before.records).length]);
  assert.deepEqual(local.dump().series, before.series, 'the same backup twice changes nothing');
});

test('the passport reads every account\'s history, and a span the user deletes is gone', async () => {
  await readAll();
  const data = await send({ type: 'passportData' });
  assert.equal(data.ok, true);
  assert.deepEqual(data.series, local.dump().series);
  const [key, account] = Object.entries(data.series).find(([, history]) => history.points?.length);
  const [{ from }] = account.points;
  assert.deepEqual(await send({ type: 'deleteSpan', accountKey: key, metric: 'points', from }), { ok: true });
  assert.equal((local.dump().series[key].points || []).some((span) => span.from === from), false);
  assert.equal((await send({ type: 'deleteSpan', accountKey: key, metric: 'points', from })).ok, false, 'nothing left to delete');
  assert.equal((await send({ type: 'deleteSpan', accountKey: 'nope:1', metric: 'points', from })).ok, false);
});
