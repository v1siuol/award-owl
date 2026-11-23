// The service worker end to end for reads the user did not click: refresh on visit, the scheduled
// refresh, waiting for a sign-in, reads in front, several accounts and profiles, and Bilt, against
// a fake chrome.* (test-support/fake-chrome.js). Each test starts from a fresh install with every site
// selected (reset) and reads what it needs first.

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { BILT } from '../src/lib/bilt.js';
import { CHASE, CHASE_LOGIN_KEY } from '../src/lib/chase.js';
import { HILTON } from '../src/lib/hilton.js';
import { HYATT } from '../src/lib/hyatt.js';
import { MARRIOTT } from '../src/lib/marriott.js';
import { memberText } from '../src/lib/mask.js';
import { accountIssue, nextStep } from '../src/lib/next-step.js';
import { whoseText } from '../src/lib/profiles.js';
import { accountGroupsForDisplay } from '../src/lib/store.js';
import { oneClickStatus } from '../src/lib/one-click-status.js';
import { PROGRAMS, programById } from '../src/lib/programs.js';

import {
  PAGES, REDIRECTS, USER_TAB, activate, alarmSettings, fake, injections, leavesTo, local, movesOn, notifications, partialOn, readAll,
  reset, send, session, slowPages, tabs,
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

test("a run's new tab is not read again as a visit, even when its first event comes early", async () => {
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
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
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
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
    await chrome.tabs.onRemoved.listeners[0](home.id);
    await send({ type: 'saveSettings', settings: { autoCapture: false } });
  }
});

test('Bilt read in a background tab waits only for what Bilt shows there', async () => {
  await readAll();
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
  const walletReads = () => injections.filter(({ url }) => url === BILT.walletUrl);
  const foreground = walletReads().at(-1);
  assert.match(foreground.readyText, /redeem your bilt cash/, 'one-click reads Bilt in front and waits for Bilt Cash');
  const long = '2019-06-01T00:00:00.000Z';
  const { records, autoRefresh } = local.dump();
  // A fresh Bilt read (the stored one dropped), so the read has something new to say.
  for (const [key, record] of Object.entries(records)) if (record.program === 'bilt') delete records[key];
  await local.set({ records, autoRefresh: { ...autoRefresh, bilt: { lastAttemptAt: long, lastResult: 'ok' } } });
  await send({ type: 'saveSettings', settings: { autoCapture: true } });
  const home = { id: fake.nextTab++, url: 'https://www.bilt.com/', status: 'complete', active: true };
  tabs.set(home.id, home);
  activate(home.id);
  const before = walletReads().length;
  try {
    await onUpdated(home.id, { status: 'complete' }, { ...home });
    for (let i = 0; i < 200 && walletReads().length === before; i += 1) await new Promise(setImmediate);
    assert.equal(walletReads().length, before + 1, 'a visit refresh read Wallet in a background tab');
    assert.equal(walletReads().at(-1).readyText, undefined, 'no waiting for Bilt Cash there');
    for (let i = 0; i < 100 && !session.dump().lastOneClick?.background; i += 1) await new Promise(setImmediate);
    const shown = session.dump().lastOneClick;
    assert.deepEqual([shown.background, shown.latestProgramId, shown.results[0].programId], [true, 'bilt', 'bilt'],
      "the popup's result box gets the read the user did not start");
    assert.equal(notifications.filter(({ id }) => id.includes('bilt')).length, 0, 'and no notification');
    const status = oneClickStatus(shown, local.dump().settings);
    assert.match(status.text, /^后台/);
  } finally {
    tabs.delete(home.id);
    await chrome.tabs.onRemoved.listeners[0](home.id);
    activate(USER_TAB.id);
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

test('the scheduled refresh waits while no browser window is open', async () => {
  await readAll();
  const onAlarm = chrome.alarms.onAlarm.listeners[0];
  await send({ type: 'saveSettings', settings: { autoRefreshDays: 1 } });
  const long = '2020-01-01T00:00:00.000Z';
  const { records } = local.dump();
  for (const record of Object.values(records)) Object.assign(record, { capturedAt: long, awardsCapturedAt: long });
  await local.set({ records, autoRefresh: {} });
  const before = injections.length;
  fake.windowOpen = false;
  try {
    await onAlarm({ name: 'perk-check' });
    assert.equal(injections.length, before, 'no page was opened or read');
    assert.deepEqual(local.dump().autoRefresh, {}, 'nothing counts as an attempt');
    assert.match((await send({ type: 'debugLog' })).text, /auto\.check trigger=alarm due=false reason=no-window/);
  } finally {
    fake.windowOpen = true;
  }
  await onAlarm({ name: 'perk-check' });
  assert.ok(injections.length > before, 'with a window open the same refresh is due and runs');
});

test('a visit to My Awards reads the page passively and leaves a partly shown list to the daily read', async () => {
  await readAll();
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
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
    await chrome.tabs.onRemoved.listeners[0](mine.id);
    activate(USER_TAB.id);
  }
});

test('signed out at the run, signed in at the visit: the overview visit goes on to read the awards', async () => {
  await readAll();
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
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

    // Read today: another visit reads the page in place only.
    const again = injections.length;
    await chrome.tabs.onRemoved.listeners[0](mine.id);
    await onUpdated(mine.id, { status: 'complete' }, { ...mine });
    await settle(() => injections.length > again);
    for (let i = 0; i < 50; i += 1) await new Promise(setImmediate);
    assert.deepEqual(injections.slice(again).map(({ id }) => id), [mine.id]);
  } finally {
    delete REDIRECTS[HYATT.awardsUrl];
    tabs.delete(mine.id);
    await chrome.tabs.onRemoved.listeners[0](mine.id);
    activate(USER_TAB.id);
    await send({ type: 'saveSettings', settings: { autoCapture: false } });
  }
});

test('two Hyatt accounts: a card whose account is not signed in waits for the switch, and reads only that one', async () => {
  await readAll();
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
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

test("a second profile: its sign-in waits for the switch, the new account is its own, and the popup shows one profile at a time", async () => {
  await readAll();
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
  const settle = async (done = () => false) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const hyatt = programById('hyatt');
  const saved = structuredClone(local.dump());
  const B = Object.values(saved.records).find((r) => r.program === 'hyatt').accountKey; // the fixtures' account: mine
  const A = 'hyatt:4321Z';
  await local.set({ autoRefresh: { ...saved.autoRefresh, hyatt: { ...saved.autoRefresh.hyatt, lastResult: 'ok', signedInAccounts: [B] } } });
  const wait = () => session.dump().loginWaits?.hyatt;
  const hyattPages = [HYATT.awardsUrl, HYATT.activityUrl, HYATT.overviewUrl];
  const original = hyattPages.map((url) => PAGES[url]);
  try {
    // A profile is added and shown: it has no accounts yet, while every stored one stays the first's.
    const added = await send({ type: 'addProfile', name: ' 老婆 ' });
    assert.equal(added.ok, true);
    const wife = added.profile;
    let { dashboard } = added;
    assert.deepEqual(dashboard.profiles.map(({ name }) => name), ['我', '老婆']);
    assert.deepEqual([dashboard.currentProfile, dashboard.accounts.length, dashboard.anySavedAccounts], [wife, 0, true]);
    assert.equal(nextStep({ dashboard }).kind, 'profile-empty');
    assert.ok(Object.values(local.dump().records).every((record) => record.profile === 'me'));
    assert.equal((await send({ type: 'addProfile', name: '老婆' })).dashboard.profiles.at(-1).name, '老婆 2', 'a name is not used twice');
    await send({ type: 'deleteProfile', profile: local.dump().profiles.at(-1).id });
    await send({ type: 'setCurrentProfile', profile: wife });

    // Her Hyatt: the site is signed in as mine, so the wait is for the sign-out first.
    assert.equal((await send({ type: 'startLogin', programId: 'hyatt', profile: wife })).ok, true);
    assert.deepEqual([wait().profile, wait().sawSignedOut], [wife, false]);
    const tab = tabs.get(wait().tabId);
    // "已切换" while mine is still signed in: mine is read and stays mine, and the wait goes on.
    await send({ type: 'loginReadNow', programId: 'hyatt' });
    assert.deepEqual([wait().status, wait().sawSignedOut, wait().readAs], ['waiting', false, B]);
    assert.equal(local.dump().records[B].profile, 'me');

    // Signed out, then in as hers: read, given to her profile, and the wait is over.
    fake.signedIn = async () => false;
    await onUpdated(tab.id, { status: 'complete' }, { ...tab });
    await settle(() => wait()?.sawSignedOut);
    hyattPages.forEach((url, i) => { PAGES[url] = original[i].replaceAll('123456789A', '987654321Z'); });
    fake.signedIn = async () => true;
    await onUpdated(tab.id, { status: 'complete' }, { ...tab });
    await settle(() => !wait());
    assert.equal(wait(), undefined);
    assert.equal(local.dump().records[A].profile, wife);

    // Her view has her account only; mine says whose account the site is signed in as now.
    ({ dashboard } = await send({ type: 'dashboard' }));
    assert.deepEqual(dashboard.accounts.map(({ accountKey }) => accountKey), [A]);
    assert.equal(dashboard.profileStats[wife].accounts, 1);
    const myCards = accountGroupsForDisplay(dashboard.allAccounts.filter(({ profile }) => profile === 'me'));
    assert.equal(dashboard.profileStats.me.accounts, myCards.length, 'as many as the cards the main page shows');
    const mine = dashboard.allAccounts.find(({ accountKey }) => accountKey === B);
    const whose = (other, login) => (other[0].profile !== login[0].profile ? whoseText(dashboard.profiles, other[0].profile) : '');
    assert.equal(accountIssue(hyatt, dashboard.auto.hyatt, [mine], dashboard.allAccounts, memberText, whose).text, '网站当前登录的是老婆的尾号 4321Z');

    // A card read for the wrong profile moves; deleting a profile takes its accounts along, not the last one.
    await send({ type: 'moveAccounts', accountKeys: [A], profile: 'me' });
    assert.equal(local.dump().records[A].profile, 'me');
    await send({ type: 'moveAccounts', accountKeys: [A], profile: wife });
    assert.equal((await send({ type: 'deleteProfile', profile: wife })).ok, true);
    assert.equal(local.dump().records[A], undefined);
    assert.equal(local.dump().currentProfile, 'me');
    assert.deepEqual(await send({ type: 'deleteProfile', profile: 'me' }), { ok: false, error: '至少要留一个 profile。' });
    const { text } = await send({ type: 'debugLog' });
    assert.match(text, /profile\.edit action=switch ok=true previous=1 current=2/);
    assert.match(text, /profile\.edit action=delete ok=true previous=2 current=1 target=2 affected=1 programs=hyatt/);
    assert.match(text, /capture\.save program=hyatt source=login-resume current=2 owner=1 created=0/);
    assert.match(text, /capture\.save program=hyatt source=login-resume current=2 owner=2 created=1/);
    assert.match(text, /login\.wait program=hyatt phase=other-account/);
    assert.doesNotMatch(text, /老婆|4321Z/);
    assert.ok(!text.includes(wife));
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
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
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
    await chrome.notifications.onClicked.listeners[0]('relogin|hyatt');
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

test('scheduled refreshes that keep finding Hyatt signed out pause, and signing in through the notification reads it', async () => {
  await readAll();
  const onAlarm = chrome.alarms.onAlarm.listeners[0];
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
  const settle = async (done = () => false) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const signInPage = 'https://www.hyatt.com/en-US/member/sign-in';
  const hyattStatus = () => local.dump().autoRefresh.hyatt;
  const hyattReads = () => injections.filter(({ url }) => url === HYATT.awardsUrl).length;
  const long = '2019-06-01T00:00:00.000Z';
  const makeDue = async () => {
    const { records, autoRefresh } = local.dump();
    for (const record of Object.values(records)) if (record.program === 'hyatt') Object.assign(record, { capturedAt: long, awardsCapturedAt: long });
    await local.set({ records, autoRefresh: { ...autoRefresh, hyatt: { ...autoRefresh.hyatt, lastAttemptAt: long } } });
  };
  await send({ type: 'saveSettings', settings: { autoRefreshDays: 1 } });
  REDIRECTS[HYATT.awardsUrl] = signInPage;
  try {
    await makeDue();
    let before = notifications.length;
    await onAlarm({ name: 'perk-check' });
    assert.deepEqual([hyattStatus().lastResult, hyattStatus().loginFailures], ['login-needed', 1]);
    // The data made old here also brings a "数据过期" reminder; the sign-in notice is what counts.
    const shown = notifications.slice(before).filter(({ id }) => !id.startsWith('stale|'));
    assert.deepEqual(shown.map(({ id }) => id), ['relogin|hyatt']);
    assert.match(shown[0].message, /登录后会自动读取/);

    await makeDue();
    before = notifications.length;
    await onAlarm({ name: 'perk-check' });
    assert.equal(hyattStatus().loginFailures, 2);
    assert.equal(notifications.length, before, 'the second sign-out in a row is not announced again');

    await makeDue();
    const attempt = hyattStatus().lastAttemptAt;
    await onAlarm({ name: 'perk-check' });
    assert.equal(hyattStatus().lastAttemptAt, attempt, 'paused: no tab is opened for Hyatt');

    // The notification opens Hyatt; nothing is read while the page asks for a sign-in.
    fake.signedIn = async () => false;
    const readsBefore = hyattReads();
    await chrome.notifications.onClicked.listeners[0]('relogin|hyatt');
    await settle();
    const { tabId } = session.dump().loginWaits.hyatt;
    assert.equal(tabs.get(tabId).url, signInPage);
    assert.equal(tabs.get(tabId).active, true);
    await onUpdated(tabId, { status: 'complete' }, { ...tabs.get(tabId) });
    await settle();
    assert.equal(session.dump().loginWaits.hyatt.status, 'waiting');

    // Signed in, the site sends the tab back to My Awards: AwardOwl reads Hyatt itself.
    delete REDIRECTS[HYATT.awardsUrl];
    fake.signedIn = async () => true;
    before = notifications.length;
    const tab = await chrome.tabs.update(tabId, { url: HYATT.awardsUrl });
    await onUpdated(tabId, { status: 'complete' }, tab);
    await settle(() => !session.dump().loginWaits);
    assert.equal(session.dump().loginWaits, undefined, 'the wait is over');
    assert.ok(hyattReads() > readsBefore);
    assert.deepEqual([hyattStatus().lastResult, hyattStatus().loginFailures], ['ok', 0], 'and scheduled refreshes go on');
    assert.equal(session.dump().lastOneClick.resumedLogin, HYATT.name);
    assert.equal(oneClickStatus(session.dump().lastOneClick, local.dump().settings).text, `${HYATT.name} 登录后已完成抓取`);
    assert.deepEqual(notifications.slice(before), [], 'the popup shows the result; no notification');

    // Closing the tab opened for signing in ends that wait.
    await chrome.notifications.onClicked.listeners[0]('relogin|marriott');
    await settle(() => session.dump().loginWaits?.marriott);
    const marriottTab = session.dump().loginWaits.marriott.tabId;
    tabs.delete(marriottTab);
    await chrome.tabs.onRemoved.listeners[0](marriottTab);
    await settle(() => !session.dump().loginWaits);
    assert.equal(session.dump().loginWaits, undefined);
  } finally {
    delete REDIRECTS[HYATT.awardsUrl];
    fake.signedIn = async () => true;
    await send({ type: 'cancelLogins' });
    for (const tab of [...tabs.values()]) if (tab.id !== USER_TAB.id) tabs.delete(tab.id);
    activate(USER_TAB.id);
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

test("an account whose tier progress is not tracked skips the page read only for it", async () => {
  await readAll();
  const hyatt = () => Object.values(local.dump().records).find((r) => r.program === 'hyatt');
  const overviewReads = () => injections.filter(({ url }) => url === HYATT.overviewUrl).length;
  const key = hyatt().accountKey;
  try {
    assert.equal((await send({ type: 'setProgressTracking', accountKey: key, on: false })).ok, true);
    assert.equal(hyatt().progressOff, true);
    const before = overviewReads();
    const res = await send({ type: 'oneClick', programIds: ['hyatt'] });
    assert.deepEqual(res.results[0].steps.map(({ page }) => page), ['awards', 'activity'], 'Account Overview is not opened');
    assert.equal(overviewReads(), before);
    assert.equal(hyatt().progressOff, true, 'and the choice survives the read');
  } finally {
    await send({ type: 'setProgressTracking', accountKey: key, on: true });
  }
  assert.equal(hyatt().progressOff, undefined);
  const res = await send({ type: 'oneClick', programIds: ['hyatt'] });
  assert.deepEqual(res.results[0].steps.map(({ page }) => page), ['awards', 'activity', 'overview']);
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
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
  const settle = async (done = () => false) => {
    for (let i = 0; i < 100 && !done(); i += 1) await new Promise(setImmediate);
  };
  let answer;
  fake.signedIn = () => new Promise((resolve) => { answer = resolve; });
  try {
    await chrome.notifications.onClicked.listeners[0]('relogin|ihg');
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
