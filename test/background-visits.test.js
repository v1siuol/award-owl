// The service worker end to end for reads the user did not click: refresh on visit, the scheduled
// refresh, waiting for a sign-in, reads in front, several accounts, and Bilt, against
// a fake chrome.* (test-support/fake-chrome.js). Each test starts from a fresh install with every site
// selected (reset) and reads what it needs first.

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { BILT } from '../src/lib/bilt.js';
import { CHASE, CHASE_LOGIN_KEY } from '../src/lib/chase.js';
import { HILTON } from '../src/lib/hilton.js';
import { HYATT } from '../src/lib/hyatt.js';
import { IHG } from '../src/lib/ihg.js';
import { MARRIOTT } from '../src/lib/marriott.js';
import { accountIssue } from '../src/lib/next-step.js';
import { oneClickStatus } from '../src/lib/one-click-status.js';
import { PROGRAMS, programById } from '../src/lib/programs.js';

import {
  PAGES, REDIRECTS, USER_TAB, activate, alarmSettings, cleared, contentScripts, fake, hangsTo, injections, leavesTo, local, movesOn,
  notifications, partialOn, readAll, reset, send, session, slowPages, tabEvent, tabRemoved, tabs
} from '../test-support/fake-chrome.js';
import { useInstantClock } from '../test-support/instant-clock.js';

beforeEach(() => reset());

test('reads in front take turns across runs: a card refresh and the read after a sign-in', async () => {
  const { create, remove } = chrome.tabs;
  const front = new Set(); // read tabs opened in front, still open
  let most = 0;
  const probe = fake.signedIn;
  fake.signedIn = async () => false; // the Bilt sign-in tab waits until "我已登录"
  for (const programId of ['delta', 'bilt']) await send({ type: 'setSyncProgram', programId, enabled: true });
  try {
    const login = await send({ type: 'startLogin', programId: 'bilt' });
    assert.equal(login.ok, true, login.error);
    const before = [...tabs.values()].find((tab) => tab.active).id; // the Bilt sign-in tab
    chrome.tabs.create = async (options) => {
      const tab = await create(options);
      if (options.active) front.add(tab.id);
      most = Math.max(most, front.size);
      return tab;
    };
    chrome.tabs.remove = async (id) => {
      front.delete(id);
      return remove(id);
    };
    const [delta] = await Promise.all([
      send({ type: 'oneClick', programIds: ['delta'] }),
      send({ type: 'loginReadNow', programId: 'bilt' }),
    ]);
    assert.deepEqual(delta.results.map((r) => [r.programId, r.ok]), [['delta', true]]);
    assert.ok(front.size === 0 && most === 1, `one read in front at a time (most at once: ${most})`);
    assert.equal(tabs.get(before)?.active, true, 'and the user is back on the tab they were on');
  } finally {
    Object.assign(chrome.tabs, { create, remove });
    fake.signedIn = probe;
    await send({ type: 'cancelLogins' });
    for (const id of [...tabs.keys()]) if (id !== USER_TAB.id) tabs.delete(id);
    activate(USER_TAB.id);
  }
});

test('the worker hears of tabs only while a sign-in waits, and of visits only on the sites whose visits it reads', async () => {
  const listening = () => [chrome.tabs.onUpdated.listeners.length, chrome.tabs.onRemoved.listeners.length];
  const matches = () => contentScripts.get('visit')?.matches ?? [];
  // Every site selected and granted, refresh on visit on (reset): the visit script runs on all of
  // them but Bilt, which a visit never reads.
  assert.deepEqual(listening(), [0, 0], 'no listener for the tabs the user browses');
  assert.deepEqual(contentScripts.get('visit').js, ['src/page/visit.js']);
  // Chase's: its Ultimate Rewards site, never chase.com's banking pages (visitOrigins).
  assert.deepEqual(matches(), PROGRAMS.filter((program) => program.id !== BILT.id).flatMap((program) => program.visitOrigins ?? program.origins));
  assert.equal(matches().includes('https://secure.chase.com/*'), false);

  // A sign-in wait: its tab's events, until it ends.
  fake.signedIn = async () => false;
  try {
    assert.equal((await send({ type: 'startLogin', programId: 'hyatt' })).ok, true);
    assert.deepEqual(listening(), [1, 1]);
    assert.equal((await send({ type: 'startChaseLogin' })).ok, true);
    assert.deepEqual(listening(), [1, 1], 'one listener however many waits');
    await send({ type: 'cancelLogins' });
    assert.deepEqual(listening(), [1, 1], "Chase's wait still goes on");
    await send({ type: 'cancelChaseLogin' });
    assert.deepEqual(listening(), [0, 0]);
    // Closing the waiting tab ends its wait, and with it the listening.
    assert.equal((await send({ type: 'startLogin', programId: 'hyatt' })).ok, true);
    await tabRemoved(session.dump().loginWaits.hyatt.tabId);
    assert.equal(session.dump().loginWaits, undefined);
    assert.deepEqual(listening(), [0, 0]);
  } finally {
    fake.signedIn = async () => true;
  }

  // The script follows the sites: one switched off leaves it, refresh on visit off or no site left removes it.
  await send({ type: 'setSyncProgram', programId: 'hyatt', enabled: false });
  assert.ok(!matches().some((origin) => origin.includes('hyatt')));
  assert.ok(matches().some((origin) => origin.includes('marriott')));
  await send({ type: 'saveSettings', settings: { autoCapture: false } });
  assert.equal(contentScripts.has('visit'), false);
  await send({ type: 'saveSettings', settings: { autoCapture: true } });
  assert.ok(contentScripts.has('visit'));
  await send({ type: 'setSyncPrograms', programIds: [] });
  assert.equal(contentScripts.has('visit'), false);
});

test('a page may only say it was visited: nothing else is taken from a tab, nor from a frame', async () => {
  await readAll();
  const records = Object.keys(local.dump().records).length;
  const page = { id: fake.nextTab++, url: HYATT.awardsUrl, status: 'complete', active: true };
  tabs.set(page.id, page);
  const before = injections.length;
  try {
    assert.deepEqual(await send({ type: 'clearAll' }, { id: 'award-owl', tab: page, frameId: 0 }), { ok: true });
    assert.deepEqual(await send({ type: 'deleteAccounts', accountKeys: Object.keys(local.dump().records) }, { id: 'award-owl', tab: page, frameId: 0 }),
      { ok: true });
    assert.equal(Object.keys(local.dump().records).length, records, 'nothing was cleared or deleted');
    await send({ type: 'pageVisit' }, { id: 'award-owl', tab: page, frameId: 3 });
    for (let i = 0; i < 50; i += 1) await new Promise(setImmediate);
    assert.equal(injections.length, before, 'a frame inside the page is not a visit');
    await send({ type: 'pageVisit' }, { id: 'another-extension', tab: page, frameId: 0 });
    for (let i = 0; i < 50; i += 1) await new Promise(setImmediate);
    assert.equal(injections.length, before, 'nor is another extension');
    await send({ type: 'pageVisit' }, { id: 'award-owl', tab: page, frameId: 0 });
    for (let i = 0; i < 100 && injections.length === before; i += 1) await new Promise(setImmediate);
    assert.deepEqual(injections.slice(before).map(({ id, passive }) => [id, passive]), [[page.id, true]], 'the visit script\'s word is read');
  } finally {
    tabs.delete(page.id);
    activate(USER_TAB.id);
  }
});

test("a run's new tab is not read again as a visit, even when its first event comes early", async () => {
  const onUpdated = tabEvent;
  const create = chrome.tabs.create;
  // Chrome can report the new tab's URL before tabs.create resolves with its id.
  chrome.tabs.create = async (props) => {
    const tab = await create(props);
    onUpdated(tab.id, { url: tab.url }, { ...tab });
    return tab;
  };
  try {
    assert.equal((await send({ type: 'saveSettings', settings: { autoCapture: true } })).settings.autoCapture, true);
    const before = injections.length;
    await send({ type: 'oneClick' });
    for (let i = 0; i < 20; i += 1) await new Promise(setImmediate);
    const hyattReads = injections.slice(before).filter(({ url }) => url.startsWith('https://www.hyatt.com/'));
    assert.deepEqual(hyattReads.map(({ url }) => url), [HYATT.awardsUrl, HYATT.activityUrl, HYATT.overviewUrl]);
  } finally {
    chrome.tabs.create = create;
  }
});

test('a visit refresh waits for the sign-in, and runs as soon as the user has signed in', async () => {
  await readAll();
  const onUpdated = tabEvent;
  const settle = async (done = () => false) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const marriottReads = () => injections.filter(({ url }) => url === MARRIOTT.overviewUrl).length;
  const long = '2019-06-01T00:00:00.000Z';
  const { records, autoRefresh } = local.dump();
  for (const record of Object.values(records)) if (record.program === 'marriott') Object.assign(record, { capturedAt: long, awardsCapturedAt: long });
  await local.set({ records, autoRefresh: { ...autoRefresh, marriott: { lastAttemptAt: long, lastResult: 'ok' } } });
  await send({ type: 'saveSettings', settings: { autoCapture: true } });
  const home = { id: fake.nextTab++, url: 'https://www.marriott.com/default.mi', status: 'complete', active: false };
  tabs.set(home.id, home);
  const before = marriottReads();
  try {
    fake.signedIn = async () => false;
    await onUpdated(home.id, { status: 'complete' }, { ...home });
    await settle();
    assert.equal(marriottReads(), before, 'signed out: nothing is read');
    assert.equal(local.dump().autoRefresh.marriott.lastAttemptAt, long, 'and nothing counts as an attempt');

    // The user signs in while the next check waits for the page; the page then reloads.
    let signIn;
    fake.signedIn = () => new Promise((resolve) => { signIn = () => resolve(false); });
    await onUpdated(home.id, { status: 'complete' }, { ...home });
    await settle(() => signIn);
    await onUpdated(home.id, { status: 'complete' }, { ...home });
    fake.signedIn = async () => true;
    signIn();
    await settle(() => marriottReads() > before);
    assert.equal(marriottReads(), before + 1, 'the page that loaded signed in is read right away');
    assert.notEqual(local.dump().autoRefresh.marriott.lastAttemptAt, long);
  } finally {
    fake.signedIn = async () => true;
    tabs.delete(home.id);
    await tabRemoved(home.id);
    await send({ type: 'saveSettings', settings: { autoCapture: false } });
  }
});

test('a visit to BofA or Amex reads the site in a background tab, as for any site; Amex\'s Benefits page in place', async () => {
  await readAll();
  const long = '2019-06-01T00:00:00.000Z';
  const settle = async (done) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const reads = (url) => injections.filter((read) => read.url === url).length;
  const { records, autoRefresh } = local.dump();
  for (const record of Object.values(records)) if (['boa', 'amex'].includes(record.program)) record.capturedAt = long;
  await local.set({ records, autoRefresh: { ...autoRefresh, boa: { lastAttemptAt: long, lastResult: 'ok' }, amex: { lastAttemptAt: long, lastResult: 'ok' } } });
  await send({ type: 'saveSettings', settings: { autoCapture: true } });
  const boa = programById('boa');
  const amex = programById('amex');
  // A card's Rewards page in the user's tab: the whole run, from the overview, in a background tab.
  const page = { id: fake.nextTab++, url: 'https://secure.bankofamerica.com/customer/myrewards/points/landing.go', status: 'complete', active: true };
  const dashboard = { id: fake.nextTab++, url: 'https://global.americanexpress.com/dashboard', status: 'complete', active: true };
  tabs.set(page.id, page);
  tabs.set(dashboard.id, dashboard);
  const [overview, benefits] = [reads(boa.openUrl), reads(amex.openUrl)];
  try {
    await tabEvent(page.id, { status: 'complete' }, { ...page });
    await settle(() => reads(boa.openUrl) > overview);
    assert.equal(reads(boa.openUrl), overview + 1, 'BofA: the overview is read in a background tab');
    assert.notEqual(local.dump().autoRefresh.boa.lastAttemptAt, long);
    await tabEvent(dashboard.id, { status: 'complete' }, { ...dashboard });
    await settle(() => reads(amex.openUrl) > benefits);
    assert.equal(reads(amex.openUrl), benefits + 1, 'Amex: another page sends a read of Benefits to a background tab');
  } finally {
    for (const tab of [page, dashboard]) {
      tabs.delete(tab.id);
      await tabRemoved(tab.id);
    }
    await send({ type: 'saveSettings', settings: { autoCapture: false } });
  }
});

test('a visit to bilt.com reads nothing: Bilt is read in front, when the user asks', async () => {
  await readAll();
  const walletRead = injections.filter(({ url }) => url === BILT.walletUrl).at(-1);
  assert.match(walletRead.readyText, /redeem your bilt cash/, 'one-click reads Bilt in front and waits for Bilt Cash');
  const long = '2019-06-01T00:00:00.000Z';
  await local.set({ autoRefresh: { ...local.dump().autoRefresh, bilt: { lastAttemptAt: long, lastResult: 'ok' } } });
  await send({ type: 'saveSettings', settings: { autoCapture: true } });
  const home = { id: fake.nextTab++, url: 'https://www.bilt.com/', status: 'complete', active: true };
  tabs.set(home.id, home);
  const [read, opened] = [injections.length, fake.nextTab];
  try {
    await tabEvent(home.id, { status: 'complete' }, { ...home });
    // A page opened before the visit script left bilt.com may still send word.
    await send({ type: 'pageVisit' }, { id: 'award-owl', tab: { ...home }, frameId: 0 });
    for (let i = 0; i < 50; i += 1) await new Promise(setImmediate);
    assert.equal(injections.length, read, 'nothing is read, in the page or in a background tab');
    assert.equal(fake.nextTab, opened, 'no tab is opened');
    assert.equal(local.dump().autoRefresh.bilt.lastAttemptAt, long, 'and nothing counts as an attempt');
  } finally {
    tabs.delete(home.id);
    await tabRemoved(home.id);
    await send({ type: 'saveSettings', settings: { autoCapture: false } });
  }
});

test("Bilt is read under its Member ID; without it nothing is saved over another person's account", async () => {
  const saved = structuredClone({ records: local.dump().records, autoRefresh: local.dump().autoRefresh });
  const profilePage = PAGES[BILT.profileUrl];
  const bilt = () => Object.values(local.dump().records).filter((r) => r.program === 'bilt');
  try {
    // One-click: Personal information first, then Wallet, saved under the Member ID's last five digits.
    await send({ type: 'oneClick', programIds: ['bilt'] });
    assert.deepEqual(bilt().map((r) => r.accountKey), ['bilt:12345']);
    assert.equal(bilt()[0].tierProgress.eligibleSpend, 9000);
    assert.equal(bilt()[0].tierProgress.qualifyingPoints, 45000);
    const fromProfile = injections.filter(({ url }) => url === BILT.profileUrl).at(-1);
    assert.match(fromProfile.readyText, /member id/, 'it waits for the Member ID');

    // A second person's account is read under its own number; the first keeps its points.
    PAGES[BILT.profileUrl] = profilePage.replaceAll('1000012345', '2000067890');
    const before = bilt()[0].points.balance;
    await send({ type: 'oneClick', programIds: ['bilt'] });
    assert.deepEqual(bilt().map((r) => r.accountKey).sort(), ['bilt:12345', 'bilt:67890']);
    assert.equal(local.dump().records['bilt:12345'].points.balance, before);

    // No Member ID on the page: the run stops there, and neither account is written.
    PAGES[BILT.profileUrl] = profilePage.replaceAll('1000012345', '');
    const stamps = bilt().map((r) => r.capturedAt);
    const res = await send({ type: 'oneClick', programIds: ['bilt'] });
    assert.equal(res.results[0].ok, false);
    assert.deepEqual(bilt().map((r) => r.capturedAt), stamps);
  } finally {
    PAGES[BILT.profileUrl] = profilePage;
    await local.set(saved);
  }
});

test("Bilt's Personal information may open through its settings address: the run waits for the page", async (t) => {
  useInstantClock(t); // the run gives the tab 5 seconds to move on
  const saved = structuredClone(local.dump());
  // What bilt.com does at times (November 2026): the settings open over Neighborhood, and the
  // address moves back to Personal information a second after that page loads.
  const waypoint = 'https://www.bilt.com/rewards/neighborhood?openAccountSettings=%2Faccount%2Fpersonal-information';
  const run = async () => (await send({ type: 'oneClick', programIds: ['bilt'] })).results[0];
  try {
    REDIRECTS[BILT.profileUrl] = waypoint;
    movesOn.set(waypoint, BILT.profileUrl);
    const from = injections.length;
    const read = await run();
    assert.equal(read.result, 'ok');
    const reads = injections.slice(from);
    assert.deepEqual(reads.filter(({ url }) => url === BILT.profileUrl).map(({ expectedPage }) => expectedPage), [BILT.profileUrl],
      'Personal information is read once the site has moved on to it');
    assert.equal(reads.some(({ url }) => url === waypoint), false, 'nothing is read on the way');

    // The site never moves on: not a sign-in, and nothing saved.
    movesOn.delete(waypoint);
    const before = structuredClone(local.dump().records);
    const stuck = await run();
    assert.deepEqual([stuck.result, stuck.steps[0].reason, stuck.steps[0].landed], ['failed', 'page-redirect', 'same-site']);
    assert.deepEqual(local.dump().records, before);
    assert.doesNotMatch(oneClickStatus({ results: [stuck] }).text, /登录/);

    // Elsewhere on the site: the same, at once; a sign-in page asks for a sign-in.
    REDIRECTS[BILT.profileUrl] = BILT.walletUrl;
    assert.equal((await run()).steps[0].reason, 'page-redirect');
    REDIRECTS[BILT.profileUrl] = 'https://www.bilt.com/login';
    const login = await run();
    assert.equal(login.result, 'login-needed');
    assert.equal(oneClickStatus({ results: [login] }).text, '已跳过 Bilt Rewards');
    // The debug log says where the tab went, by its path.
    const log = (await send({ type: 'debugLog' })).text;
    assert.match(log, / page program=bilt page=profile ok=false reason=page-redirect landed=same-site landedPath=\/rewards\/neighborhood\n/);
    assert.match(log, / page program=bilt page=profile ok=false reason=page-redirect landed=same-site landedPath=\/wallet\n/);
    assert.match(log, / page program=bilt page=profile ok=false reason=login-needed landed=sign-in landedPath=\/login\n/);
    assert.doesNotMatch(log, /openAccountSettings/);
  } finally {
    delete REDIRECTS[BILT.profileUrl];
    movesOn.clear();
    await local.set(saved);
  }
});

test('a read in front closes the popup it was started from: the popup opens again instead of a notification', async () => {
  const run = async () => {
    await send({ type: 'clearDebugLog' });
    const res = await send({ type: 'oneClick', programIds: ['bilt'] });
    for (let i = 0; i < 20; i += 1) await new Promise(setImmediate); // the notification is not awaited
    return { res, log: (await send({ type: 'debugLog' })).text };
  };
  try {
    activate(USER_TAB.id);
    fake.popupOpen = true;
    const back = await run();
    assert.deepEqual(back.res.results.map((r) => [r.programId, r.ok]), [['bilt', true]]);
    assert.equal(fake.popupOpen, true, 'the popup is open again, on the tab the user started on');
    assert.equal(tabs.get(USER_TAB.id).active, true);
    assert.match(back.log, / popup\.reopen ok=true$/m);
    assert.doesNotMatch(back.log, / notify kind=one-click/);

    // Chrome is no longer the app in front: a notification, as before.
    fake.popupOpen = true;
    fake.windowFocused = false;
    const away = await run();
    assert.equal(fake.popupOpen, false);
    assert.match(away.log, / popup\.reopen ok=false reason=unfocused$/m);
    assert.match(away.log, / notify kind=one-click /);

    // Not started from the popup (a permission prompt had closed it): nothing to reopen.
    fake.windowFocused = true;
    fake.popupOpen = false;
    const prompted = await run();
    assert.doesNotMatch(prompted.log, /popup\.reopen/);
    assert.match(prompted.log, / notify kind=one-click /);
  } finally {
    fake.windowFocused = true;
    fake.popupOpen = false;
    activate(USER_TAB.id);
  }
});

test('a visit to My Awards reads the page passively and leaves a partly shown list to the daily read', async () => {
  await readAll();
  const onUpdated = tabEvent;
  const settle = async (done) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const hyatt = () => Object.values(local.dump().records).find((r) => r.program === 'hyatt');
  const long = '2019-06-01T00:00:00.000Z';
  const { records, autoRefresh } = local.dump();
  Object.assign(hyatt() && records[hyatt().accountKey], { capturedAt: long, awardsCapturedAt: long });
  await local.set({ records, autoRefresh: { ...autoRefresh, hyatt: { ...autoRefresh.hyatt, lastAttemptAt: long } } });
  const storedAwards = hyatt().awards.map(({ id }) => id);
  await send({ type: 'saveSettings', settings: { autoCapture: true } });
  const mine = { id: fake.nextTab++, url: HYATT.awardsUrl, status: 'complete', active: true };
  tabs.set(mine.id, mine);
  activate(mine.id);
  partialOn.add(HYATT.awardsUrl);
  const before = injections.length;
  try {
    await onUpdated(mine.id, { status: 'complete' }, { ...mine });
    await settle(() => local.dump().records[hyatt().accountKey].awardsCapturedAt !== long);
    const reads = injections.slice(before);
    const { anchors: _, readyText: __, ...first } = reads[0];
    assert.deepEqual(first, { id: mine.id, url: HYATT.awardsUrl, expectedPage: HYATT.awardsUrl, passive: true, expand: false },
      "the user's own tab: nothing is clicked or scrolled");
    assert.ok(reads.slice(1).some(({ id, url, passive }) => id !== mine.id && url === HYATT.awardsUrl && !passive),
      'the full list is read in a background tab');
    assert.deepEqual(hyatt().awards.map(({ id }) => id).sort(), storedAwards.sort(), 'the partly shown list never replaced the stored one');
  } finally {
    partialOn.delete(HYATT.awardsUrl);
    tabs.delete(mine.id);
    await tabRemoved(mine.id);
    activate(USER_TAB.id);
  }
});

test('signed out at the run, signed in at the visit: the overview visit goes on to read the awards', async () => {
  await readAll();
  const onUpdated = tabEvent;
  const settle = async (done) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const hyatt = () => Object.values(local.dump().records).find((r) => r.program === 'hyatt');
  const long = '2019-06-01T00:00:00.000Z';
  const { records } = local.dump();
  Object.assign(records[hyatt().accountKey], { capturedAt: long, awardsCapturedAt: long });
  await local.set({ records });
  await send({ type: 'saveSettings', settings: { autoCapture: true } });
  const mine = { id: fake.nextTab++, url: HYATT.overviewUrl, status: 'complete', active: true };
  REDIRECTS[HYATT.awardsUrl] = 'https://www.hyatt.com/en-US/member/sign-in';
  try {
    // The one-click run's background tab is sent to sign in.
    await send({ type: 'oneClick', programIds: ['hyatt'] });
    assert.equal(local.dump().autoRefresh.hyatt.lastResult, 'login-needed');
    assert.match((await send({ type: 'debugLog' })).text, /page program=hyatt page=awards ok=false reason=login-needed landed=sign-in/);

    // The user signs in and opens the account overview: it has no award list, so after reading it
    // in place the account pages are read in a background tab, though a run was tried today.
    delete REDIRECTS[HYATT.awardsUrl];
    tabs.set(mine.id, mine);
    activate(mine.id);
    const before = injections.length;
    await onUpdated(mine.id, { status: 'complete' }, { ...mine });
    await settle(() => hyatt().awardsCapturedAt !== long);
    const reads = injections.slice(before);
    assert.deepEqual([reads[0].id, reads[0].url, reads[0].passive], [mine.id, HYATT.overviewUrl, true], 'the overview, in place');
    assert.ok(reads.some(({ id, url, passive }) => id !== mine.id && url === HYATT.awardsUrl && !passive), 'then My Awards in the background');
    assert.notEqual(hyatt().awardsCapturedAt, long);
    assert.equal(local.dump().autoRefresh.hyatt.lastResult, 'ok');

    // Read today: another visit (in a new tab) reads the page in place only.
    const again = injections.length;
    await tabRemoved(mine.id);
    const next = { ...mine, id: fake.nextTab++ };
    tabs.set(next.id, next);
    activate(next.id);
    await onUpdated(next.id, { status: 'complete' }, { ...next });
    await settle(() => injections.length > again);
    for (let i = 0; i < 50; i += 1) await new Promise(setImmediate);
    assert.deepEqual(injections.slice(again).map(({ id }) => id), [next.id]);
  } finally {
    delete REDIRECTS[HYATT.awardsUrl];
    tabs.delete(mine.id);
    await tabRemoved(mine.id);
    activate(USER_TAB.id);
    await send({ type: 'saveSettings', settings: { autoCapture: false } });
  }
});

test('a visit to the overview opens no background tab for an award list turned off', async () => {
  await readAll();
  const hyatt = () => Object.values(local.dump().records).find((r) => r.program === 'hyatt');
  const long = '2019-06-01T00:00:00.000Z';
  const { records } = local.dump();
  Object.assign(records[hyatt().accountKey], { capturedAt: long, awardsCapturedAt: long, hidden: ['awards'] });
  const { autoRefresh } = local.dump();
  autoRefresh.hyatt = { ...autoRefresh.hyatt, lastAttemptAt: long, lastSuccessAt: long };
  await local.set({ records, autoRefresh });
  await send({ type: 'saveSettings', settings: { autoCapture: true } });
  const mine = { id: fake.nextTab++, url: HYATT.overviewUrl, status: 'complete', active: true };
  try {
    tabs.set(mine.id, mine);
    activate(mine.id);
    const before = injections.length;
    await tabEvent(mine.id, { status: 'complete' }, { ...mine });
    for (let i = 0; i < 300 && hyatt().capturedAt === long; i += 1) await new Promise(setImmediate);
    for (let i = 0; i < 50; i += 1) await new Promise(setImmediate);
    assert.notEqual(hyatt().capturedAt, long, 'the overview is read in place');
    assert.deepEqual(injections.slice(before).map(({ id }) => id), [mine.id], 'and nothing else: My Awards is off');
  } finally {
    tabs.delete(mine.id);
    await tabRemoved(mine.id);
    activate(USER_TAB.id);
    await send({ type: 'saveSettings', settings: { autoCapture: false } });
  }
});

test('two Hyatt accounts: a card whose account is not signed in waits for the switch, and reads only that one', async () => {
  await readAll();
  const onUpdated = tabEvent;
  const settle = async (done = () => false) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const hyatt = programById('hyatt');
  const { records, autoRefresh } = local.dump();
  const B = Object.values(records).find((r) => r.program === 'hyatt').accountKey; // the fixtures' account
  const A = 'hyatt:4321Z';
  await local.set({
    records: { ...records, [A]: { ...records[B], accountKey: A, account: { ...records[B].account, memberSuffix: '4321Z' } } },
    autoRefresh: { ...autoRefresh, hyatt: { ...autoRefresh.hyatt, lastResult: 'ok', signedInAccounts: [B] } },
  });
  const issue = async (key) => {
    const { dashboard } = await send({ type: 'dashboard' });
    return accountIssue(hyatt, dashboard.auto.hyatt, [dashboard.accounts.find((acc) => acc.accountKey === key)], dashboard.accounts);
  };
  const wait = () => session.dump().loginWaits?.hyatt;
  const hyattPages = [HYATT.awardsUrl, HYATT.activityUrl, HYATT.overviewUrl];
  const original = hyattPages.map((url) => PAGES[url]);
  try {
    const a = await issue(A);
    assert.deepEqual([a.result, a.text, a.action.type, a.action.expect], ['other-account', `网站当前登录的是尾号 ${B.split(':')[1]}`, 'login', A]);
    assert.equal(await issue(B), null, 'the signed-in one can be read now');

    // A's card: the site opens and waits for the sign-out first. Signed in as B, nothing is read.
    const before = injections.length;
    assert.equal((await send({ type: 'startLogin', programId: 'hyatt', expect: A })).ok, true);
    assert.deepEqual([wait().expect, wait().sawSignedOut], [A, false]);
    const tab = tabs.get(wait().tabId);
    await onUpdated(tab.id, { status: 'complete' }, { ...tab });
    await settle();
    assert.equal(injections.length, before, 'still B: no read');

    // "已切换" while B is still in: B is read and saved, and the wait goes on.
    await send({ type: 'loginReadNow', programId: 'hyatt' });
    assert.deepEqual([wait().status, wait().sawSignedOut, wait().readAs], ['waiting', false, B]);

    // Signed out, then in as A: A is read and the wait is over.
    fake.signedIn = async () => false;
    await onUpdated(tab.id, { status: 'complete' }, { ...tab });
    await settle(() => wait()?.sawSignedOut);
    assert.equal(wait().sawSignedOut, true);
    hyattPages.forEach((url, i) => { PAGES[url] = original[i].replaceAll('123456789A', '987654321Z'); });
    const capturedA = local.dump().records[A].capturedAt;
    fake.signedIn = async () => true;
    await onUpdated(tab.id, { status: 'complete' }, { ...tab });
    await settle(() => !wait());
    assert.equal(wait(), undefined);
    assert.notEqual(local.dump().records[A].capturedAt, capturedA, "A's card was read");
    assert.deepEqual(local.dump().autoRefresh.hyatt.signedInAccounts, [A]);
    assert.equal((await issue(B)).result, 'other-account', "now B's card is the one to switch to");
  } finally {
    fake.signedIn = async () => true;
    hyattPages.forEach((url, i) => { PAGES[url] = original[i]; });
    await send({ type: 'cancelLogins' });
    const { records: now, autoRefresh: status } = local.dump();
    delete now[A];
    await local.set({ records: now, autoRefresh: { ...status, hyatt: { ...status.hyatt, signedInAccounts: [B] } } });
    activate(USER_TAB.id);
  }
});

test('another account: its sign-in waits for the switch, a read without the member number is not saved, the new account is added, and only the user deletes it', async () => {
  await readAll();
  const onUpdated = tabEvent;
  const settle = async (done = () => false) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const hyatt = programById('hyatt');
  const saved = structuredClone(local.dump());
  const B = Object.values(saved.records).find((r) => r.program === 'hyatt').accountKey; // the fixtures' account
  const A = 'hyatt:4321Z';
  await local.set({ autoRefresh: { ...saved.autoRefresh, hyatt: { ...saved.autoRefresh.hyatt, lastResult: 'ok', signedInAccounts: [B] } } });
  const wait = () => session.dump().loginWaits?.hyatt;
  const lastText = () => session.dump().lastOneClick?.results?.[0]?.text;
  const hyattPages = [HYATT.awardsUrl, HYATT.activityUrl, HYATT.overviewUrl];
  const original = hyattPages.map((url) => PAGES[url]);
  const signOutThenIn = async (tab, pages) => {
    fake.signedIn = async () => false;
    await onUpdated(tab.id, { status: 'complete' }, { ...tab });
    await settle(() => wait()?.sawSignedOut);
    assert.equal(wait().sawSignedOut, true);
    hyattPages.forEach((url, i) => { PAGES[url] = pages(original[i]); });
    fake.signedIn = async () => true;
    await onUpdated(tab.id, { status: 'complete' }, { ...tab });
    await settle(() => !wait());
    assert.equal(wait(), undefined);
  };
  try {
    // The site is signed in as B, so the wait is for the sign-out first.
    assert.equal((await send({ type: 'startLogin', programId: 'hyatt', another: true })).ok, true);
    assert.deepEqual([wait().another, wait().from, wait().sawSignedOut], [true, [B], false]);
    let tab = tabs.get(wait().tabId);
    // "已切换" while B is still signed in: B is read (and kept), and the wait goes on.
    await send({ type: 'loginReadNow', programId: 'hyatt' });
    assert.deepEqual([wait().status, wait().sawSignedOut, wait().readAs], ['waiting', false, B]);

    // Signed in as someone whose pages show no member number: it can't be told from B, so nothing is saved.
    const stored = Object.keys(local.dump().records).sort();
    await signOutThenIn(tab, (page) => page.replaceAll('123456789A', ''));
    assert.deepEqual(Object.keys(local.dump().records).sort(), stored);
    assert.match(lastText(), /没读到 World of Hyatt 的会员号，分不清是不是另一个账户，这次没有保存/);

    // Again, and in as A: read, added beside B, and the result says so.
    assert.equal((await send({ type: 'startLogin', programId: 'hyatt', another: true })).ok, true);
    tab = tabs.get(wait().tabId);
    await signOutThenIn(tab, (page) => page.replaceAll('123456789A', '987654321Z'));
    assert.ok(local.dump().records[A], 'A was added');
    assert.ok(local.dump().records[B], 'B stays');
    assert.equal(session.dump().lastOneClick.results[0].changes[0], '已添加账户 尾号 4321Z');
    assert.deepEqual(local.dump().autoRefresh.hyatt.signedInAccounts, [A]);

    // The popup shows both; B's card says the site is signed in as A.
    const { dashboard } = await send({ type: 'dashboard' });
    assert.deepEqual(dashboard.accounts.filter(({ program }) => program === 'hyatt').map(({ accountKey }) => accountKey).sort(), [A, B].sort());
    assert.equal('profiles' in dashboard, false);
    const mine = dashboard.accounts.find(({ accountKey }) => accountKey === B);
    assert.equal(accountIssue(hyatt, dashboard.auto.hyatt, [mine], dashboard.accounts).text, '网站当前登录的是尾号 4321Z');

    // Only the user deletes an account.
    assert.equal((await send({ type: 'deleteAccounts', accountKeys: [A] })).ok, true);
    assert.equal(local.dump().records[A], undefined);
    assert.ok(local.dump().records[B]);
    const { text } = await send({ type: 'debugLog' });
    assert.match(text, /login\.wait program=hyatt phase=started .*targetedAnother=true/);
    assert.match(text, /login\.wait program=hyatt phase=other-account/);
    assert.match(text, /login\.wait program=hyatt phase=signed-out/);
    assert.match(text, /run\.end program=hyatt result=ok .*saved=1 created=1/);
    assert.match(text, /login\.wait program=hyatt phase=ended reason=read changes=\d+/);
    assert.match(text, /account\.delete program=hyatt count=1/);
    assert.doesNotMatch(text, /4321Z/);
  } finally {
    fake.signedIn = async () => true;
    hyattPages.forEach((url, i) => { PAGES[url] = original[i]; });
    await send({ type: 'cancelLogins' });
    await local.clear();
    await local.set(saved);
    activate(USER_TAB.id);
  }
});

test('signing in in another tab ends the wait: read by refresh on visit, or on request', async () => {
  const onUpdated = tabEvent;
  const settle = async (done) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const opened = [];
  REDIRECTS[CHASE.selectorUrl] = 'https://secure01ea.chase.com/web/auth/';
  REDIRECTS[HYATT.awardsUrl] = 'https://www.hyatt.com/en-US/member/sign-in';
  try {
    // Chase: waiting on the tab AwardOwl opened; the user signs in in a tab of their own instead.
    await send({ type: 'saveSettings', settings: { autoCapture: true } });
    assert.equal((await send({ type: 'startChaseLogin' })).ok, true);
    await settle(() => session.dump()[CHASE_LOGIN_KEY]?.status === 'waiting');
    opened.push(session.dump()[CHASE_LOGIN_KEY].tabId);
    const own = { id: fake.nextTab++, url: CHASE.selectorUrl, status: 'complete', active: true };
    tabs.set(own.id, own);
    opened.push(own.id);
    activate(own.id);
    await onUpdated(own.id, { status: 'complete' }, { ...own });
    await settle(() => session.dump()[CHASE_LOGIN_KEY] === null);
    assert.equal(session.dump()[CHASE_LOGIN_KEY], null, 'refresh on visit read Chase, so the wait is over');
    assert.equal(alarmSettings.has('chase-login'), false);

    // With refresh on visit off, "读取当前页" reads the Chase page in front.
    await send({ type: 'saveSettings', settings: { autoCapture: false } });
    assert.equal((await send({ type: 'startChaseLogin' })).ok, true, 'brings back the waiting tab or opens one');
    await settle(() => session.dump()[CHASE_LOGIN_KEY]?.status === 'waiting');
    opened.push(session.dump()[CHASE_LOGIN_KEY].tabId);
    activate(own.id);
    const before = local.dump().records['chase:2468'].capturedAt;
    const readNow = await send({ type: 'startChaseLogin', currentPage: true });
    assert.equal(readNow.ok, true, readNow.error);
    await settle(() => session.dump()[CHASE_LOGIN_KEY] === null);
    assert.notEqual(local.dump().records['chase:2468'].capturedAt, before);

    // Any other site: "我已登录" reads it without waiting for the tab AwardOwl opened.
    assert.equal((await send({ type: 'startLogin', programId: 'hyatt' })).ok, true);
    await settle(() => session.dump().loginWaits?.hyatt);
    opened.push(session.dump().loginWaits.hyatt.tabId);
    delete REDIRECTS[HYATT.awardsUrl];
    assert.equal((await send({ type: 'loginReadNow', programId: 'hyatt' })).ok, true);
    assert.equal(session.dump().loginWaits, undefined);
    assert.equal(session.dump().lastOneClick.resumedLogin, HYATT.name);
    assert.deepEqual(await send({ type: 'loginReadNow', programId: 'hyatt' }), { ok: false, error: '没有在等这个网站的登录。' });
  } finally {
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
    delete REDIRECTS[HYATT.awardsUrl];
    await send({ type: 'cancelChaseLogin' });
    await send({ type: 'cancelLogins' });
    for (const id of opened) tabs.delete(id);
    activate(USER_TAB.id);
  }
});

test('"该刷新了" opens the account\'s site and reads it once the user has signed in there', async () => {
  await readAll();
  const onAlarm = chrome.alarms.onAlarm.listeners[0];
  const onUpdated = tabEvent;
  const click = chrome.notifications.onClicked.listeners[0];
  const settle = async (done = () => false) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const signInPage = 'https://www.hyatt.com/en-US/member/sign-in';
  const hyatt = () => Object.values(local.dump().records).find((r) => r.program === 'hyatt');
  const long = '2019-06-01T00:00:00.000Z';
  const { records } = local.dump();
  for (const record of Object.values(records)) if (record.program === 'hyatt') Object.assign(record, { capturedAt: long, awardsCapturedAt: long });
  await local.set({ records });
  // The reminder check (every few hours) finds Hyatt's data old.
  await onAlarm({ name: 'perk-check' });
  const reminder = notifications.find(({ id }) => id.startsWith(`stale|${hyatt().accountKey}|`));
  assert.match(reminder.title, /该刷新了/);

  // Signed out: the click opens Hyatt for this account, and nothing is read on the sign-in page.
  REDIRECTS[HYATT.awardsUrl] = signInPage;
  fake.signedIn = async () => false;
  try {
    await click(reminder.id);
    await settle(() => session.dump().loginWaits?.hyatt);
    const wait = session.dump().loginWaits.hyatt;
    assert.equal(wait.expect, hyatt().accountKey, 'it waits for the account the reminder is about');
    assert.deepEqual([tabs.get(wait.tabId).url, tabs.get(wait.tabId).active], [signInPage, true]);
    assert.ok(cleared.has(reminder.id));
    await onUpdated(wait.tabId, { status: 'complete' }, { ...tabs.get(wait.tabId) });
    await settle();
    assert.equal(session.dump().loginWaits.hyatt.status, 'waiting');

    // Signed in, the site sends the tab back to My Awards: AwardOwl reads Hyatt itself.
    delete REDIRECTS[HYATT.awardsUrl];
    fake.signedIn = async () => true;
    const before = notifications.length;
    const tab = await chrome.tabs.update(wait.tabId, { url: HYATT.awardsUrl });
    await onUpdated(wait.tabId, { status: 'complete' }, tab);
    await settle(() => !session.dump().loginWaits);
    assert.equal(session.dump().loginWaits, undefined, 'the wait is over');
    assert.notEqual(hyatt().awardsCapturedAt, long, 'Hyatt was read');
    assert.equal(oneClickStatus(session.dump().lastOneClick, local.dump().settings).text, `${HYATT.name} 登录后已完成抓取`);
    assert.deepEqual(notifications.slice(before), [], 'the popup shows the result; no notification');

    // Without the permission to read the site, the click just opens it.
    fake.hostGranted = false;
    const opened = tabs.size;
    await click(`stale|${hyatt().accountKey}|${long}`);
    await settle(() => tabs.size > opened);
    assert.equal([...tabs.values()].at(-1).url, HYATT.awardsUrl);
    assert.equal(session.dump().loginWaits, undefined);
  } finally {
    delete REDIRECTS[HYATT.awardsUrl];
    await send({ type: 'cancelLogins' });
  }
});

test('an account page that goes on to the sign-in page while it is read: signed out, said once', async () => {
  const signIn = 'https://www.hyatt.com/en-US/member/sign-in?returnUrl=%2Fprofile';
  leavesTo.set(HYATT.awardsUrl, signIn);
  try {
    const res = await send({ type: 'oneClick', programIds: ['hyatt'] });
    const [hyatt] = res.results;
    assert.deepEqual([hyatt.result, hyatt.steps[0].reason, hyatt.steps[0].landed], ['login-needed', 'login-needed', 'sign-in']);
    assert.equal(hyatt.action.type, 'login', 'the result offers the sign-in');
    assert.equal(local.dump().autoRefresh.hyatt.lastResult, 'login-needed', 'and the card signs in from its refresh icon');
    assert.match((await send({ type: 'debugLog' })).text, / page program=hyatt page=awards ok=false reason=login-needed landed=sign-in\b/);
  } finally {
    leavesTo.clear();
    await send({ type: 'oneClick', programIds: ['hyatt'] });
  }
  // A page that failed in another way is the program's line, not repeated under it.
  const status = oneClickStatus({ ok: false, results: [{ programId: 'hyatt', programName: 'World of Hyatt', ok: false, result: 'failed',
    text: 'World of Hyatt：抓取失败：页面还没加载出内容，稍等再试。', changes: [],
    steps: [{ page: 'awards', ok: false, reason: 'empty', error: '页面还没加载出内容，稍等再试。' }] }] }, null);
  assert.equal(status.details.filter((detail) => JSON.stringify(detail).includes('页面还没加载出内容')).length, 1);
});

test("an account whose tier progress is turned off skips the page read only for it", async () => {
  await readAll();
  const hyatt = () => Object.values(local.dump().records).find((r) => r.program === 'hyatt');
  const overviewReads = () => injections.filter(({ url }) => url === HYATT.overviewUrl).length;
  const key = hyatt().accountKey;
  try {
    assert.equal((await send({ type: 'setSectionShown', accountKey: key, section: 'progress', shown: false })).ok, true);
    assert.deepEqual(hyatt().hidden, ['progress']);
    const before = overviewReads();
    const res = await send({ type: 'oneClick', programIds: ['hyatt'] });
    assert.deepEqual(res.results[0].steps.map(({ page }) => page), ['awards', 'activity'], 'Account Overview is not opened');
    assert.equal(overviewReads(), before);
    assert.deepEqual(hyatt().hidden, ['progress'], 'and the choice survives the read');
  } finally {
    await send({ type: 'setSectionShown', accountKey: key, section: 'progress', shown: true });
  }
  assert.equal(hyatt().hidden, undefined);
  const res = await send({ type: 'oneClick', programIds: ['hyatt'] });
  assert.deepEqual(res.results[0].steps.map(({ page }) => page), ['awards', 'activity', 'overview']);
});

test('an account page that moves itself to the sign-in page while it is read: signed out at once, not a timeout', async () => {
  // IHG, signed out: its account page loads, then sends the tab to the sign-in page, and Chrome
  // never answers the read.
  hangsTo.set(IHG.overviewUrl, 'https://www.ihg.com/rewardsclub/us/en/sign-in/?fwdest=%2Frewardsclub%2Fus%2Fen%2Faccount-mgmt%2Fhome');
  await send({ type: 'setSyncPrograms', programIds: ['ihg'] });
  try {
    const started = Date.now();
    const res = await send({ type: 'oneClick' });
    assert.equal(res.results[0].result, 'login-needed');
    assert.match(res.results[0].steps[0].error, /要求重新登录/);
    assert.ok(Date.now() - started < 5000);
  } finally {
    hangsTo.clear();
    await send({ type: 'setSyncPrograms', programIds: PROGRAMS.map((p) => p.id) });
  }
});

test("Bilt sending its account page elsewhere on the site: signed out when no one shows signed in there", async () => {
  // Bilt, signed out, sends Personal information to Neighborhood Benefits, not to a sign-in page.
  REDIRECTS[BILT.profileUrl] = 'https://www.bilt.com/rewards/neighborhood';
  await send({ type: 'setSyncPrograms', programIds: ['bilt'] });
  try {
    fake.signedIn = async () => false;
    const out = await send({ type: 'oneClick' });
    assert.equal(out.results[0].result, 'login-needed');
    assert.match(out.results[0].steps[0].error, /要求重新登录/);
    // Signed in there, the page itself did not open: said as such.
    fake.signedIn = async () => true;
    const moved = await send({ type: 'oneClick' });
    assert.equal(moved.results[0].steps[0].reason, 'page-redirect');
  } finally {
    fake.signedIn = async () => true;
    delete REDIRECTS[BILT.profileUrl];
    await send({ type: 'setSyncPrograms', programIds: PROGRAMS.map((p) => p.id) });
  }
});

test('a run sent to a sign-in page stops at once, without waiting for that page to load', async () => {
  const signIn = 'https://www.hilton.com/en/auth2/guest/login/';
  REDIRECTS[HILTON.overviewUrl] = signIn;
  slowPages.add(signIn);
  await send({ type: 'setSyncPrograms', programIds: ['hilton'] });
  try {
    const started = Date.now();
    const res = await send({ type: 'oneClick' });
    assert.equal(res.results[0].result, 'login-needed');
    assert.match(res.results[0].steps[0].error, /要求重新登录/);
    assert.ok(Date.now() - started < 5000, 'the sign-in page never finished loading, and that did not matter');
  } finally {
    delete REDIRECTS[HILTON.overviewUrl];
    slowPages.delete(signIn);
    await send({ type: 'setSyncPrograms', programIds: PROGRAMS.map((p) => p.id) });
  }
});

test('a waiting sign-in tab is watched by one probe at a time; a page load starts a fresh one', async () => {
  const onAlarm = chrome.alarms.onAlarm.listeners[0];
  const onUpdated = tabEvent;
  const settle = async (done = () => false) => {
    for (let i = 0; i < 100 && !done(); i += 1) await new Promise(setImmediate);
  };
  let answer;
  fake.signedIn = () => new Promise((resolve) => { answer = resolve; });
  try {
    assert.equal((await send({ type: 'startLogin', programId: 'ihg' })).ok, true);
    await settle(() => session.dump().loginWaits?.ihg);
    const before = fake.probes;
    await onAlarm({ name: 'login-wait' });
    await onAlarm({ name: 'login-wait' });
    await settle();
    assert.equal(fake.probes - before, 1, 'the half-minute checks leave a watched page alone');
    const { tabId } = session.dump().loginWaits.ihg;
    onUpdated(tabId, { status: 'complete' }, { ...tabs.get(tabId) });
    await settle();
    assert.equal(fake.probes - before, 2, 'a new page gets its own probe');
    answer(false);
  } finally {
    fake.signedIn = async () => true;
    answer?.(false);
    await send({ type: 'cancelLogins' });
    for (const tab of [...tabs.values()]) if (tab.id !== USER_TAB.id) tabs.delete(tab.id);
    activate(USER_TAB.id);
  }
});
