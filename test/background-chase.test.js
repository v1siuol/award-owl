// The service worker end to end for Chase: its card list, sign-in wait, Freedom quarterly pages
// and several sign-ins, against a fake chrome.* (test-support/fake-chrome.js). Each test starts from a
// fresh install with every site selected (reset) and reads what it needs first.

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { chaseBenefitsUrl } from '../src/lib/chase-benefits.js';
import { CHASE } from '../src/lib/chase.js';
import { accountIssue, siteIssue } from '../src/lib/next-step.js';
import { oneClickStatus } from '../src/lib/one-click-status.js';
import { PROGRAMS, programById } from '../src/lib/programs.js';

import {
  PAGES, REDIRECTS, USER_TAB, activate, alarmSettings, fake, fixture, injections, linksOn, local, metersOn, notifications,
  openedOn, panelsOn, readAll, reset, send, session, tabEvent, tabRemoved, tabs
} from '../test-support/fake-chrome.js';

beforeEach(() => reset());

test('Chase reuses an open rewards tab and keeps each selected card separate', async () => {
  await readAll();
  const url = `${CHASE.overviewUrl}?card=second`;
  const tab = { id: fake.nextTab++, url, status: 'complete', active: false };
  tabs.set(tab.id, tab);
  PAGES[url] = fixture('chase-overview').replaceAll('2468', '0075').replaceAll('36,842', '0');
  panelsOn.set(url, ['Freedom Flex (...0075), 0 pts', 'Freedom Unlimited (...6004), 1,234 pts']);
  REDIRECTS[CHASE.selectorUrl] = 'https://secure01ea.chase.com/web/auth/';
  try {
    const res = await send({ type: 'oneClick' });
    assert.equal(res.results.find((r) => r.programId === 'chase').result, 'ok');
    const { records } = local.dump();
    assert.equal(records['chase:2468'].points.balance, 36_842);
    assert.equal(records['chase:0075'].points.balance, 0);
    assert.equal(records['chase:6004'].points.balance, 1_234, 'one-click reads the chooser on an already open home tab');
    assert.deepEqual(tabs.get(tab.id), tab);
  } finally {
    tabs.delete(tab.id);
    delete PAGES[url];
    panelsOn.delete(url);
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
    await send({ type: 'deleteAccounts', accountKeys: ['chase:0075'] });
    await send({ type: 'deleteAccounts', accountKeys: ['chase:6004'] });
  }
});

test('Chase resumes on the account selector and saves every card with visit refresh off', async () => {
  await readAll();
  const loginUrl = 'https://secure01ea.chase.com/web/auth/';
  const rewardsUrl = `${CHASE.selectorUrl}?from=login`;
  const onUpdated = tabEvent;
  const onAlarm = chrome.alarms.onAlarm.listeners[0];
  await send({ type: 'saveSettings', settings: { autoCapture: false } });
  REDIRECTS[CHASE.selectorUrl] = loginUrl;
  const initial = await send({ type: 'oneClick' });
  const chase = initial.results.find((r) => r.programId === CHASE.id);
  assert.equal(chase.result, 'login-needed');
  assert.equal(chase.action.type, 'login');
  assert.match(chase.action.detail, /ultimaterewardspoints\.chase\.com/);
  assert.equal(initial.dashboard.settings.autoCapture, false);

  const beforeReads = injections.length;
  assert.equal((await send({ type: 'startLogin', programId: CHASE.id })).ok, true);
  await new Promise(setImmediate);
  const { tabId } = session.dump().loginWaits?.chase;
  assert.equal(tabs.get(tabId).active, true);
  assert.equal(tabs.get(tabId).url, loginUrl);
  assert.equal((await send({ type: 'startLogin', programId: CHASE.id })).ok, true);
  assert.equal(session.dump().loginWaits?.chase.tabId, tabId, 'reopening uses the same tab');
  await new Promise(setImmediate);
  const other = await chrome.tabs.create({ url: rewardsUrl });
  try {
    assert.equal(injections.length, beforeReads, 'the login page was not read');
    PAGES[rewardsUrl] = fixture('chase-account-selector');
    await onUpdated(other.id, { status: 'complete' }, other);
    assert.equal(injections.length, beforeReads, 'a different tab does not consume the continuation');

    PAGES[rewardsUrl] = '<main><h1>Choose a card</h1></main>';
    const updated = await chrome.tabs.update(tabId, { url: rewardsUrl });
    await onUpdated(tabId, { status: 'complete' }, updated);
    assert.equal(session.dump().loginWaits?.chase.status, 'waiting');
    assert.equal(local.dump().records['chase:0075'], undefined);

    // The card list loads in the same document. No card is selected or confirmed.
    PAGES[rewardsUrl] = fixture('chase-account-selector');
    await onAlarm({ name: 'login-wait' });
    assert.equal(local.dump().records['chase:2468'].captureSource, 'login-resume');
    assert.equal(local.dump().records['chase:0075'].points.balance, 1_250);
    assert.equal(local.dump().records['chase:6004'].points.balance, 0);
    assert.deepEqual(injections.slice(beforeReads).map(({ id, expectedPage }) => [id, expectedPage]), [[tabId, CHASE.selectorUrl], [tabId, CHASE.selectorUrl]]);
    assert.equal(local.dump().autoRefresh.chase.lastResult, 'ok');
    assert.equal(session.dump().loginWaits?.chase, undefined);
    assert.equal(alarmSettings.has('login-wait'), false);
    assert.equal(tabs.get(tabId).active, true);
    const resumed = session.dump().lastOneClick.results.find((r) => r.programId === 'chase');
    assert.equal(resumed.ok, true);
    assert.deepEqual(resumed.changes, ['Freedom Flex 尾号 0075 读到积分余额 1,250', 'Freedom Unlimited 尾号 6004 读到积分余额 0'],
      'each line names its card');
    assert.equal(session.dump().lastOneClick.results.length, PROGRAMS.length);
    assert.ok(!notifications.some((item) => item.id === 'chase-captured'), 'the popup shows the result; no notification');
  } finally {
    await send({ type: 'cancelLogins' });
    await send({ type: 'deleteAccounts', accountKeys: ['chase:0075'] });
    await send({ type: 'deleteAccounts', accountKeys: ['chase:6004'] });
    tabs.delete(other.id);
    tabs.delete(tabId);
    activate(USER_TAB.id);
    delete PAGES[rewardsUrl];
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
  }
});

test('Chase login resume displays no changes or a single balance change in the popup', async () => {
  const url = `${CHASE.selectorUrl}?from=login-summary`;
  const list = fixture('chase-account-selector');
  PAGES[url] = list;
  await chrome.tabs.create({ url, active: true });
  const read = () => send({ type: 'startLogin', programId: CHASE.id, currentPage: true });
  const details = () => oneClickStatus(session.dump().lastOneClick).details;

  assert.equal((await read()).ok, true);
  await send({ type: 'clearDebugLog' });
  assert.equal((await read()).ok, true);
  assert.deepEqual(details(), [{ name: CHASE.name, text: '本次无变化' }]);
  assert.match((await send({ type: 'debugLog' })).text, / login\.wait program=chase phase=ended reason=read changes=0$/m);

  PAGES[url] = list.replace('36,842 pts', '37,342 pts');
  assert.equal((await read()).ok, true);
  assert.deepEqual(details(), [{ name: CHASE.name, text: 'Sapphire Preferred 尾号 2468 积分 +500（36,842 → 37,342）' }]);
  assert.match((await send({ type: 'debugLog' })).text, / login\.wait program=chase phase=ended reason=read changes=1$/m);
});

test("after a Chase sign-in, a Freedom Flex's progress is read in a tab of its own; the sign-in tab stays", async () => {
  const flexHome = `${CHASE.overviewUrl}?AI=100000001`;
  delete REDIRECTS[CHASE.selectorUrl];
  linksOn.set(CHASE.selectorUrl, [{ label: 'Choose Freedom Flex (...0075)', href: flexHome },
    { label: 'Choose Sapphire Preferred (...2468)', href: `${CHASE.overviewUrl}?AI=100000002` }]);
  PAGES[flexHome] = fixture('chase-overview').replace('Chase Sapphire Preferred® (...2468)', 'Chase Freedom Flex® (...0075)')
    .replaceAll('36,842', '1,350');
  panelsOn.set(flexHome, ['Sapphire Preferred (...2468), 36,842 pts', 'Freedom Flex (...0075), 1,250 pts', 'Freedom Unlimited (...6004), 0 pts']);
  metersOn.set(flexHome, { matches: ['$40.00/$75.00'], percent: null });
  // Signed in again, on the card list ("Choose card"), with no card chosen.
  const tab = await chrome.tabs.create({ url: CHASE.selectorUrl, active: true });
  try {
    await send({ type: 'clearDebugLog' });
    assert.equal((await send({ type: 'startLogin', programId: CHASE.id })).ok, true);
    // The wait ends once the read, follow-up included, is done.
    for (let i = 0; i < 400 && session.dump().loginWaits?.chase; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    const progress = local.dump().records['chase:0075'].chaseQuarterlyProgress;
    assert.deepEqual([progress?.unit, progress?.value], ['cash', 40]);
    assert.deepEqual([tabs.get(tab.id).url, tabs.get(tab.id).active], [CHASE.selectorUrl, true], 'the sign-in tab is left as it was');
    assert.deepEqual([...tabs.keys()], [USER_TAB.id, tab.id], 'its tab is closed, and the sign-in tab is in front again');
    assert.equal(local.dump().autoRefresh.chase.lastResult, 'ok');
    const log = (await send({ type: 'debugLog' })).text;
    assert.match(log, / page program=chase page=overview ok=true .*source=login-resume follow=2\b/);
    assert.match(log, / page program=chase page=benefits ok=true /, 'and the Sapphire Preferred\'s hotel credit');
    assert.match(log, / run\.start program=chase source=login-resume foreground=true\n/, 'in front: Chase renders its card list slowly or never in the background');
    assert.match(log, / page program=chase page=quarterly ok=true /);
    const { details } = oneClickStatus(session.dump().lastOneClick);
    assert.deepEqual(details[0].items.slice(3), ['Freedom Flex 尾号 0075 积分 +100（1,250 → 1,350）',
      'Freedom Flex 尾号 0075 2026 Q4 季度 5% 返现 $40.00 / $75.00',
      'Sapphire Preferred 尾号 2468 新增 Chase Travel 酒店额度 $60.00（2027-07-28 重置）'], 'the quarter and the hotel credit are said too');
    assert.match(log, / login\.wait program=chase phase=ended reason=read changes=6$/m, 'the resume count includes the card list, quarterly page and hotel credit');
  } finally {
    await send({ type: 'cancelLogins' });
    await send({ type: 'deleteAccounts', accountKeys: ['chase:0075'] });
    await send({ type: 'deleteAccounts', accountKeys: ['chase:6004'] });
    tabs.delete(tab.id);
    activate(USER_TAB.id);
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
    for (const map of [linksOn, metersOn]) map.clear();
    panelsOn.delete(flexHome);
    delete PAGES[flexHome];
  }
});

test('Chase reads the full chooser from an open home page without opening another tab', async () => {
  const tab = await chrome.tabs.create({ url: CHASE.overviewUrl, active: true });
  try {
    assert.equal((await send({ type: 'startLogin', programId: CHASE.id })).ok, true);
    await new Promise(setImmediate);
    assert.equal(local.dump().records['chase:2468'].captureSource, 'login-resume');
    assert.equal(session.dump().loginWaits?.chase, undefined);
    assert.deepEqual([...tabs.keys()], [USER_TAB.id, tab.id]);
  } finally {
    tabs.delete(tab.id);
    activate(USER_TAB.id);
  }
});

test('Chase refuses to save the home balance alone or any part of an incomplete list', async () => {
  const url = `${CHASE.overviewUrl}?partial`;
  const own = await chrome.tabs.create({ url, active: true });
  PAGES[url] = fixture('chase-overview').replaceAll('36,842', '1,234');
  const previous = await local.get(['records', 'series']);
  try {
    const current = await send({ type: 'startLogin', programId: CHASE.id, currentPage: true });
    assert.equal(current.ok, false);
    assert.match(current.error, /没能读全 Chase 卡片/);
    assert.deepEqual(await local.get(['records', 'series']), previous);
    panelsOn.set(CHASE.overviewUrl, ['Sapphire Preferred (...2468), 1,234 pts', 'Freedom Flex (...0075), loading']);
    const refresh = await send({ type: 'oneClick', programIds: [CHASE.id] });
    const [result] = refresh.results;
    assert.equal(result.ok, false);
    assert.equal(result.steps[0].reason, 'card-list-incomplete');
    assert.equal(result.action.url, CHASE.selectorUrl);
    assert.deepEqual(await local.get(['records', 'series']), previous);
  } finally {
    panelsOn.set(CHASE.overviewUrl, ['Sapphire Preferred (...2468), 36,842 pts']);
    delete PAGES[url];
    await send({ type: 'cancelLogins' });
    await chrome.tabs.remove(own.id);
    activate(USER_TAB.id);
  }
});

test("Chase reads a Freedom Flex's quarterly progress on its own home, then chooses the selected card again", async () => {
  const flexHome = `${CHASE.overviewUrl}?AI=100000001`;
  const sapphireHome = `${CHASE.overviewUrl}?AI=100000002`;
  const cardLinks = [
    { label: 'Choose Sapphire Preferred (...2468)', href: sapphireHome },
    { label: 'Choose Freedom Flex (...0075)', href: flexHome },
    { label: 'Choose Freedom Unlimited (...6004)', href: `${CHASE.overviewUrl}?AI=100000003` },
  ];
  const chooser = ['Sapphire Preferred (...2468), 36,842 pts', 'Freedom Flex (...0075), 1,250 pts', 'Freedom Unlimited (...6004), 0 pts'];
  PAGES[flexHome] = fixture('chase-overview').replace('Chase Sapphire Preferred® (...2468)', 'Chase Freedom Flex® (...0075)')
    .replace('36,842', '1,250');
  panelsOn.set(flexHome, chooser);
  metersOn.set(flexHome, { matches: ['$12.34/$75.00'], percent: null });
  const { update } = chrome.tabs;
  let visited = [];
  chrome.tabs.update = async (id, props) => {
    if (props.url) visited.push(props.url);
    return update(id, props);
  };
  const run = async () => {
    visited = [];
    await send({ type: 'clearDebugLog' });
    const res = await send({ type: 'oneClick', programIds: ['chase'] });
    return { result: res.results[0], log: (await send({ type: 'debugLog' })).text, progress: local.dump().records['chase:0075']?.chaseQuarterlyProgress };
  };
  try {
    // No card chosen yet: the selector page lists them; Flex's home is read and stays chosen.
    delete REDIRECTS[CHASE.selectorUrl];
    linksOn.set(CHASE.selectorUrl, cardLinks);
    const fresh = await run();
    assert.equal(fresh.result.result, 'ok');
    assert.deepEqual(fresh.result.steps.map((step) => [step.page, step.ok]), [['overview', true], ['quarterly', true], ['benefits', true]]);
    // The Sapphire Preferred's benefits on chase.com, by its list link's account index, its hotel credit clicked open.
    assert.deepEqual(visited, [flexHome, chaseBenefitsUrl('100000002')]);
    assert.equal(openedOn.get(chaseBenefitsUrl('100000002')), 1, 'the credit tile is clicked open');
    const credit = local.dump().records['chase:2468'].credits.chaseHotelCredit;
    assert.deepEqual([credit.earned, credit.max, credit.renewsAt, credit.entries.map(({ amount }) => amount)], [40, 100, '2027-07-28', [60]]);
    assert.deepEqual([fresh.progress.unit, fresh.progress.value], ['cash', 12.34]);
    // Flex's home is read for Flex alone (the chooser is not opened there): the other cards are not
    // taken for gone, and the three stay one group.
    const chase = Object.values(local.dump().records).filter((r) => r.program === CHASE.id);
    assert.deepEqual(chase.map((r) => r.chaseMissingSince ?? null), [null, null, null]);
    assert.equal(local.dump().records['chase:0075'].chaseCardName, 'Freedom Flex', 'the Flex home read, with no name, keeps the list\'s');
    assert.equal(new Set(chase.map((r) => r.groupAt)).size, 1);
    assert.equal(openedOn.get(flexHome), 0, 'nothing opened on the Flex home');
    assert.match(fresh.log, / page program=chase page=quarterly ok=true /);
    assert.match(fresh.log, / page program=chase page=benefits ok=true /);
    assert.match(fresh.log, / page program=chase page=overview ok=true .*follow=2\b/, 'the log says the list read picked two pages to read next');
    assert.doesNotMatch(fresh.log, /AI=|10000000[12]/, 'the card links and account indexes stay out of the log');

    // Sapphire chosen: home shows Sapphire; Flex's home is read, then Sapphire's chosen again.
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
    panelsOn.set(CHASE.overviewUrl, chooser);
    linksOn.set(CHASE.overviewUrl, cardLinks);
    const chosen = await run();
    assert.equal(chosen.result.result, 'ok');
    assert.deepEqual(visited, [flexHome, sapphireHome]);
    assert.equal(injections.some(({ url }) => url === sapphireHome), false, 'going back reads nothing');
    assert.deepEqual([...tabs.values()], [USER_TAB], 'and the tab is closed');

    // Flex is the chosen card and shows its tracker: nothing more to open.
    REDIRECTS[CHASE.selectorUrl] = flexHome;
    await run();
    assert.deepEqual(visited, []);
  } finally {
    chrome.tabs.update = update;
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
    panelsOn.set(CHASE.overviewUrl, ['Sapphire Preferred (...2468), 36,842 pts']);
    for (const map of [linksOn, metersOn]) map.clear();
    panelsOn.delete(flexHome);
    delete PAGES[flexHome];
    await send({ type: 'deleteAccounts', accountKeys: ['chase:0075'] });
    await send({ type: 'deleteAccounts', accountKeys: ['chase:6004'] });
  }
});

test('Chase reads every quarterly card on its own home: a Freedom Flex and an original Freedom', async () => {
  const flexHome = `${CHASE.overviewUrl}?AI=100000001`;
  const freedomHome = `${CHASE.overviewUrl}?AI=100000003`;
  const listPage = PAGES[CHASE.selectorUrl];
  // The third card is an original Freedom instead of a Freedom Unlimited.
  PAGES[CHASE.selectorUrl] = listPage.replaceAll('Freedom Unlimited (...6004)', 'Freedom (...6004)');
  delete REDIRECTS[CHASE.selectorUrl];
  linksOn.set(CHASE.selectorUrl, [
    { label: 'Choose Sapphire Preferred (...2468)', href: `${CHASE.overviewUrl}?AI=100000002` },
    { label: 'Choose Freedom Flex (...0075)', href: flexHome },
    { label: 'Choose Freedom (...6004)', href: freedomHome },
  ]);
  const homeOf = (name, ending, balance) => fixture('chase-overview').replace('Chase Sapphire Preferred® (...2468)', `Chase ${name}® (...${ending})`)
    .replace('36,842', balance);
  PAGES[flexHome] = homeOf('Freedom Flex', '0075', '1,250');
  PAGES[freedomHome] = homeOf('Freedom', '6004', '0');
  metersOn.set(flexHome, { matches: ['$12.34/$75.00'], percent: null });
  metersOn.set(freedomHome, { matches: ['$600/$1,500'], percent: null });
  const { update } = chrome.tabs;
  const visited = [];
  chrome.tabs.update = async (id, props) => {
    if (props.url) visited.push(props.url);
    return update(id, props);
  };
  try {
    const res = await send({ type: 'oneClick', programIds: ['chase'] });
    const [result] = res.results;
    assert.equal(result.result, 'ok');
    assert.deepEqual(result.steps.map((step) => [step.page, step.ok]),
      [['overview', true], ['quarterly', true], ['quarterly', true], ['benefits', true]]);
    assert.deepEqual(visited, [flexHome, freedomHome, chaseBenefitsUrl('100000002')],
      'each home once, then the Sapphire\'s benefits; on the selector page no card was chosen, so none to go back to');
    const { records } = local.dump();
    assert.deepEqual(['chase:0075', 'chase:6004', 'chase:2468'].map((key) => [records[key].chaseCardName, records[key].chaseQuarterlyCard,
      records[key].chaseQuarterlyProgress?.unit ?? null, records[key].chaseQuarterlyProgress?.value ?? null]), [
      ['Freedom Flex', true, 'cash', 12.34], ['Freedom', true, 'spend', 600], ['Sapphire Preferred', false, null, null],
    ]);

    // Chase stays on the Flex when the Freedom's home is opened: that one is not read, the Flex's still is.
    visited.length = 0;
    PAGES[freedomHome] = PAGES[flexHome];
    const partial = (await send({ type: 'oneClick', programIds: ['chase'] })).results[0];
    assert.equal(partial.result, 'partial');
    assert.deepEqual(partial.steps.map((step) => [step.page, step.ok, step.reason ?? null]),
      [['overview', true, null], ['quarterly', true, null], ['quarterly', false, 'wrong-card']]);
    assert.equal(local.dump().records['chase:6004'].chaseQuarterlyProgress.value, 600, 'the Freedom keeps its last progress');
  } finally {
    chrome.tabs.update = update;
    PAGES[CHASE.selectorUrl] = listPage;
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
    for (const map of [linksOn, metersOn]) map.clear();
    delete PAGES[flexHome];
    delete PAGES[freedomHome];
    for (const key of ['chase:0075', 'chase:6004']) await send({ type: 'deleteAccounts', accountKeys: [key] });
  }
});

test('Chase one-click reads the account selector without choosing a card', async () => {
  delete REDIRECTS[CHASE.selectorUrl];
  try {
    const res = await send({ type: 'oneClick' });
    assert.deepEqual(res.dashboard.accounts.filter((r) => r.program === CHASE.id).map((r) => r.points.balance), [1_250, 36_842, 0]);
    assert.deepEqual([...tabs.values()], [USER_TAB]);
  } finally {
    await send({ type: 'deleteAccounts', accountKeys: ['chase:0075'] });
    await send({ type: 'deleteAccounts', accountKeys: ['chase:6004'] });
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
  }
});

test('Chase rejects an unrelated tab and stops the pending read when its tab closes', async () => {
  assert.equal((await send({ type: 'startLogin', programId: CHASE.id, currentPage: true })).ok, false);
  REDIRECTS[CHASE.selectorUrl] = 'https://secure01ea.chase.com/web/auth/';
  assert.equal((await send({ type: 'startLogin', programId: CHASE.id })).ok, true);
  await new Promise(setImmediate);
  const { tabId } = session.dump().loginWaits?.chase;
  tabs.delete(tabId);
  await tabRemoved(tabId);
  assert.equal(session.dump().loginWaits?.chase, undefined);
  assert.equal(alarmSettings.has('login-wait'), false);
  activate(USER_TAB.id);
  REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
});

test('Chase says which of its two conditions is missing, and taking the permission back ends a pending login', async () => {
  REDIRECTS[CHASE.selectorUrl] = 'https://secure01ea.chase.com/web/auth/';
  try {
    assert.equal((await send({ type: 'startLogin', programId: CHASE.id })).ok, true);
    await new Promise(setImmediate);
    assert.equal(session.dump().loginWaits?.chase.status, 'waiting');
    fake.hostGranted = false;
    await chrome.permissions.onRemoved.listeners[0]({ origins: [...CHASE.origins] });
    await new Promise(setImmediate);
    assert.equal(session.dump().loginWaits?.chase, undefined, 'the pending login ended at once');
    assert.equal(alarmSettings.has('login-wait'), false);
    assert.deepEqual(await send({ type: 'startLogin', programId: CHASE.id }), { ok: false, error: '请授予读取 ultimaterewardspoints.chase.com 的权限。' });

    fake.hostGranted = true;
    await send({ type: 'setSyncProgram', programId: CHASE.id, enabled: false });
    assert.deepEqual(await send({ type: 'startLogin', programId: CHASE.id }), { ok: false, error: `请先在「设置 › 网站」开启 ${CHASE.name}。` });
  } finally {
    fake.hostGranted = true;
    await send({ type: 'setSyncProgram', programId: CHASE.id, enabled: true });
    for (const tab of [...tabs.values()]) if (tab.id !== USER_TAB.id) tabs.delete(tab.id);
    activate(USER_TAB.id);
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
  }
});

test('granting the permission starts the Chase login the popup armed, even after the popup closed', async () => {
  const onAdded = chrome.permissions.onAdded.listeners[0];
  const granted = async () => {
    onAdded({ origins: [...CHASE.origins] });
    for (let i = 0; i < 10; i += 1) await new Promise(setImmediate);
  };
  REDIRECTS[CHASE.selectorUrl] = 'https://secure01ea.chase.com/web/auth/';
  try {
    await granted();
    assert.equal(session.dump().loginWaits?.chase, undefined, 'nothing armed, nothing starts');

    assert.equal((await send({ type: 'armLogin', programId: CHASE.id })).ok, true);
    await granted();
    assert.equal(session.dump().loginWaits?.chase.status, 'waiting');
    assert.equal(session.dump().loginArmedAt, undefined, 'the arm is used once');
    await send({ type: 'cancelLogins' });

    // "从当前积分页读取" with no Chase page in front: the user hears why through a notification.
    activate(USER_TAB.id);
    assert.equal((await send({ type: 'armLogin', programId: CHASE.id, currentPage: true })).ok, true);
    const before = notifications.length;
    await granted();
    assert.equal(session.dump().loginWaits?.chase, undefined);
    assert.deepEqual(notifications.slice(before).map(({ id, message }) => [id, message]),
      [['login-failed|chase', '请先切到 Chase Ultimate Rewards 的账户列表或积分首页。']]);

    await send({ type: 'armLogin', programId: CHASE.id });
    assert.equal((await send({ type: 'disarm' })).ok, true);
    await granted();
    assert.equal(session.dump().loginWaits?.chase, undefined, 'a refused prompt disarms it');

    await session.set({ loginArmedAt: { at: Date.now() - 3 * 60 * 1000, programId: CHASE.id, currentPage: false } });
    await granted();
    assert.equal(session.dump().loginWaits?.chase, undefined, 'an arm older than two minutes has run out');
  } finally {
    await send({ type: 'cancelLogins' });
    for (const tab of [...tabs.values()]) if (tab.id !== USER_TAB.id) tabs.delete(tab.id);
    activate(USER_TAB.id);
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
  }
});

test('two Chase sign-ins: a shared card ending stays apart, and a group card waits for its own sign-in', async () => {
  const onUpdated = tabEvent;
  const settle = async (done = () => false) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const chase = programById('chase');
  const saved = structuredClone({ records: local.dump().records, autoRefresh: local.dump().autoRefresh });
  const loginUrl = 'https://secure01ea.chase.com/web/auth/';
  const page = `${CHASE.selectorUrl}?two=1`;
  const firstList = fixture('chase-account-selector'); // 2468, 0075, 6004
  const secondList = firstList.replaceAll('2468', '7777').replaceAll('6004', '8888').replaceAll('1,250', '9,999'); // 7777, 0075, 8888
  const records = () => local.dump().records;
  const wait = () => session.dump().loginWaits?.chase;
  const issue = async (keys) => {
    const { dashboard } = await send({ type: 'dashboard' });
    return accountIssue(chase, dashboard.auto.chase, dashboard.accounts.filter((acc) => keys.includes(acc.accountKey)), dashboard.accounts);
  };
  const mine = { id: fake.nextTab++, url: page, status: 'complete', active: true };
  tabs.set(mine.id, mine);
  activate(mine.id);
  try {
    // The first sign-in, read on its page.
    PAGES[page] = firstList;
    assert.equal((await send({ type: 'startLogin', programId: CHASE.id, currentPage: true })).ok, true);
    const first = ['chase:2468', 'chase:0075', 'chase:6004'];
    assert.ok(first.every((key) => records()[key]));
    const balance0075 = records()['chase:0075'].points.balance;

    // The second sign-in also has a card ending in 0075: it gets a record of its own. A sign-in's
    // cards are grouped by when its list was saved, so the second read must not share the first's
    // millisecond (in use, two sign-ins are never read that close together).
    await new Promise((resolve) => setTimeout(resolve, 2));
    PAGES[page] = secondList;
    assert.equal((await send({ type: 'startLogin', programId: CHASE.id, currentPage: true })).ok, true);
    const second = ['chase:7777', 'chase:0075-2', 'chase:8888'];
    assert.ok(second.every((key) => records()[key]), 'the second sign-in has three cards');
    assert.equal(records()['chase:0075'].points.balance, balance0075, "the first sign-in's 0075 is untouched");
    assert.equal(records()['chase:0075-2'].points.balance, 9_999);
    assert.deepEqual(local.dump().autoRefresh.chase.signedInAccounts.sort(), [...second].sort());

    const firstIssue = await issue(first);
    const expect = firstIssue.action.expect;
    assert.deepEqual([firstIssue.result, firstIssue.action.type, first.includes(expect)], ['other-account', 'login', true]);
    assert.equal(await issue(second), null);

    // The first group's card: Chase is signed in as the second, so its page is not read yet.
    const before = injections.length;
    assert.equal((await send({ type: 'startLogin', programId: CHASE.id, expect })).ok, true);
    assert.deepEqual([wait().expect, wait().sawSignedOut], [expect, false]);
    const tabId = wait().tabId;
    await onUpdated(tabId, { status: 'complete' }, await chrome.tabs.update(tabId, { url: page }));
    await settle();
    assert.equal(injections.length, before, 'still the second sign-in: no read');

    // Signed out (the tab goes to Chase's sign-in), then in as the first: read, and the wait is over.
    await onUpdated(tabId, { url: loginUrl }, await chrome.tabs.update(tabId, { url: loginUrl }));
    await settle(() => wait()?.sawSignedOut);
    assert.equal(wait().sawSignedOut, true);
    PAGES[page] = firstList.replaceAll('1,250', '1,300');
    await onUpdated(tabId, { status: 'complete' }, await chrome.tabs.update(tabId, { url: page }));
    await settle(() => !wait());
    assert.equal(wait(), undefined);
    assert.equal(records()['chase:0075'].points.balance, 1_300, "the first sign-in's card was read");
    assert.equal(records()['chase:0075-2'].points.balance, 9_999, "and the second's card with that ending kept its own");
    assert.equal((await issue(second)).result, 'other-account');
  } finally {
    delete PAGES[page];
    await send({ type: 'cancelLogins' });
    for (const [id, tab] of tabs) if (tab.url === page || tab.url === loginUrl) tabs.delete(id);
    await local.set(saved);
    activate(USER_TAB.id);
  }
});

test('another Chase sign-in: the one signed in has to leave first, and the new sign-in\'s cards are added beside it', async () => {
  const onUpdated = tabEvent;
  const settle = async (done = () => false) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const saved = structuredClone({ records: local.dump().records, autoRefresh: local.dump().autoRefresh });
  const loginUrl = 'https://secure01ea.chase.com/web/auth/';
  const page = `${CHASE.selectorUrl}?another=1`;
  const firstList = fixture('chase-account-selector'); // 2468, 0075, 6004
  const otherList = firstList.replaceAll('2468', '1111').replaceAll('0075', '2222').replaceAll('6004', '3333');
  const records = () => local.dump().records;
  const wait = () => session.dump().loginWaits?.chase;
  const mine = { id: fake.nextTab++, url: page, status: 'complete', active: true };
  tabs.set(mine.id, mine);
  activate(mine.id);
  try {
    PAGES[page] = firstList;
    assert.equal((await send({ type: 'startLogin', programId: CHASE.id, currentPage: true })).ok, true);
    const first = ['chase:2468', 'chase:0075', 'chase:6004'];
    assert.deepEqual(local.dump().autoRefresh.chase.signedInAccounts.sort(), [...first].sort());

    // 登录另一个: Chase is signed in as the first, so the wait is for its sign-out.
    assert.equal((await send({ type: 'startLogin', programId: CHASE.id, another: true })).ok, true);
    assert.deepEqual([wait().another, wait().from.sort(), wait().sawSignedOut], [true, [...first].sort(), false]);
    // "读取当前页" while the first is still in: read (and kept), and the wait goes on.
    const again = await send({ type: 'startLogin', programId: CHASE.id, currentPage: true });
    assert.equal(again.ok, false);
    assert.match(again.error, /读到的还是原来登录的 Chase 账号（尾号 \d{4} 等），已更新它的卡片/);
    assert.deepEqual([wait().another, wait().sawSignedOut], [true, false]);

    // Signed out, then in as another sign-in: its cards are added, and the first's stay as they were.
    await new Promise((resolve) => setTimeout(resolve, 2)); // a sign-in's cards are grouped by when its list was saved
    await onUpdated(mine.id, { url: loginUrl }, await chrome.tabs.update(mine.id, { url: loginUrl }));
    await settle(() => wait()?.sawSignedOut);
    PAGES[page] = otherList;
    await onUpdated(mine.id, { status: 'complete' }, await chrome.tabs.update(mine.id, { url: page }));
    await settle(() => !wait());
    assert.equal(wait(), undefined);
    const other = ['chase:1111', 'chase:2222', 'chase:3333'];
    assert.ok(other.every((key) => records()[key]), 'the new sign-in has three cards');
    assert.ok(first.every((key) => records()[key] && !records()[key].chaseMissingSince), "the first sign-in's cards are untouched");
    assert.notEqual(records()['chase:1111'].groupAt, records()['chase:2468'].groupAt);
    const { details } = oneClickStatus(session.dump().lastOneClick);
    assert.equal(details[0].items[0], '已添加 Chase 账号（尾号 1111 等 3 张卡）');
  } finally {
    delete PAGES[page];
    await send({ type: 'cancelLogins' });
    for (const [id, tab] of tabs) if (tab.url === page || tab.url === loginUrl) tabs.delete(id);
    await local.set(saved);
    activate(USER_TAB.id);
  }
});

test("a visit to a Chase card's home reads that card in the user's tab, and never opens a background tab", async () => {
  delete REDIRECTS[CHASE.selectorUrl]; // the run reads the card list itself: 2468, 0075, 6004
  await readAll();
  assert.ok(['chase:2468', 'chase:0075', 'chase:6004'].every((key) => local.dump().records[key]));
  const settle = async (done) => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise(setImmediate);
  };
  const records = () => local.dump().records;
  // Read long ago: a visit would be due for a refresh, were Chase read in a background tab on visits.
  const long = '2026-01-01T00:00:00.000Z';
  const stored = local.dump().records;
  for (const record of Object.values(stored)) if (record.program === CHASE.id) Object.assign(record, { capturedAt: long, pointsCapturedAt: long });
  await local.set({ records: stored, autoRefresh: { ...local.dump().autoRefresh, chase: { lastAttemptAt: long, lastResult: 'ok',
    signedInAccounts: ['chase:2468', 'chase:0075', 'chase:6004'] } } });
  const before = structuredClone(records());
  const { create } = chrome.tabs;
  const opened = [];
  chrome.tabs.create = async (options) => {
    opened.push(options.url);
    return create(options);
  };
  const home = (id, ending, name, balance) => {
    const url = `${CHASE.overviewUrl}?AI=${id}`;
    PAGES[url] = `<main><section><h1>${name} (...${ending})</h1><div><strong>${balance}</strong> <span>Available points</span></div></section></main>`;
    const tab = { id: fake.nextTab++, url, status: 'complete', active: true };
    tabs.set(tab.id, tab);
    activate(tab.id);
    return tab;
  };
  const visit = async (tab) => {
    const from = injections.length;
    await tabEvent(tab.id, { status: 'complete' }, { ...tab });
    await settle(() => injections.length > from);
    for (let i = 0; i < 50; i += 1) await new Promise(setImmediate);
    return injections.slice(from);
  };
  try {
    // Freedom Flex's home, with its tracker: its balance and quarter, read in place.
    const flex = home(1, '0075', 'Freedom Flex', '1,400');
    metersOn.set(flex.url, { matches: ['$12.34 earned'] });
    const reads = await visit(flex);
    assert.deepEqual(reads.map(({ id, passive }) => [id, passive]), [[flex.id, true]], "the user's tab, nothing clicked");
    assert.equal(openedOn.get(flex.url), 0, 'the Choose account panel stays shut');
    assert.equal(records()['chase:0075'].points.balance, 1_400);
    assert.equal(records()['chase:0075'].chaseQuarterlyProgress.value, 12.34);
    assert.equal(records()['chase:0075'].groupAt, before['chase:0075'].groupAt, 'it stays in its group');
    for (const key of ['chase:2468', 'chase:6004']) {
      assert.deepEqual(records()[key], before[key], `${key} is untouched, and not taken for gone`);
    }

    // A card not stored yet: nothing saved; the list will add it.
    const unknown = home(2, '9999', 'Freedom Unlimited', '500');
    await visit(unknown);
    assert.equal(records()['chase:9999'], undefined);
    assert.deepEqual(Object.keys(records()).filter((key) => key.startsWith('chase:')).sort(), Object.keys(before).filter((key) => key.startsWith('chase:')).sort());
    assert.deepEqual(opened, [], 'no tab was opened for any of it');
    assert.match((await send({ type: 'debugLog' })).text, / visit program=chase ok=false reason=card-unknown/);
  } finally {
    chrome.tabs.create = create;
    activate(USER_TAB.id);
  }
});

test('a card gone from the Chase list is marked when the list is saved, and back on it loses the mark', async () => {
  const saved = structuredClone({ records: local.dump().records, autoRefresh: local.dump().autoRefresh });
  const page = `${CHASE.selectorUrl}?gone=1`;
  const full = fixture('chase-account-selector'); // 2468, 0075, 6004
  const closed = full.replace(/<label>(?:(?!<\/label>).)*6004(?:(?!<\/label>).)*<\/label>/, '');
  const records = () => local.dump().records;
  const mine = { id: fake.nextTab++, url: page, status: 'complete', active: true };
  tabs.set(mine.id, mine);
  activate(mine.id);
  try {
    PAGES[page] = full;
    assert.equal((await send({ type: 'startLogin', programId: CHASE.id, currentPage: true })).ok, true);
    assert.equal(records()['chase:6004'].chaseMissingSince, undefined);
    PAGES[page] = closed;
    assert.equal((await send({ type: 'startLogin', programId: CHASE.id, currentPage: true })).ok, true);
    const gone = records()['chase:6004'];
    assert.equal(gone.chaseMissingSince, records()['chase:2468'].capturedAt);
    assert.equal(gone.groupAt, records()['chase:2468'].groupAt, 'it stays with its sign-in');
    const { dashboard } = await send({ type: 'dashboard' });
    assert.equal(dashboard.accounts.find(({ accountKey }) => accountKey === 'chase:6004').stale, false);
    PAGES[page] = full;
    assert.equal((await send({ type: 'startLogin', programId: CHASE.id, currentPage: true })).ok, true);
    assert.equal(records()['chase:6004'].chaseMissingSince, undefined);
  } finally {
    delete PAGES[page];
    await send({ type: 'cancelLogins' });
    tabs.delete(mine.id);
    await local.set(saved);
    activate(USER_TAB.id);
  }
});

test('reading the Chase page in front answers with why nothing was read, and logs what it saw', async () => {
  const page = `${CHASE.overviewUrl}?no-list`;
  const mine = { id: fake.nextTab++, url: page, status: 'complete', active: true };
  tabs.set(mine.id, mine);
  activate(mine.id);
  PAGES[page] = '<main><h1>Ultimate Rewards</h1><p>Book travel</p></main>';
  try {
    const res = await send({ type: 'startLogin', programId: CHASE.id, currentPage: true });
    assert.equal(res.ok, false);
    assert.match(res.error, /Chase 积分页面还没显示可用积分/);
    assert.match(res.error, /复制调试日志发给开发者/);
    const { text } = await send({ type: 'debugLog' });
    assert.match(text, / page program=chase page=overview ok=false reason=balance-unavailable .*source=login-resume/);
    assert.match(text, / run\.start program=chase source=read-now\n.* run\.end program=chase result=balance-unavailable ms=\d+/s);
    // "我已登录" on the wait's line is the same read of the page in front.
    const again = await send({ type: 'loginReadNow', programId: CHASE.id });
    assert.deepEqual([again.ok, again.error], [res.ok, res.error]);
    assert.equal(session.dump().loginWaits.chase.tabId, mine.id, 'the wait goes on, on the page in front');
  } finally {
    delete PAGES[page];
    await send({ type: 'cancelLogins' });
    tabs.delete(mine.id);
    activate(USER_TAB.id);
  }
});

test('a visit that reads Chase signed in clears the earlier "需要重新登录"', async () => {
  const onUpdated = tabEvent;
  const { autoRefresh } = local.dump();
  await local.set({ autoRefresh: { ...autoRefresh, chase: { lastAttemptAt: '2026-11-21T13:41:03.000Z', lastResult: 'login-needed' } } });
  await send({ type: 'saveSettings', settings: { autoCapture: true } });
  const mine = { id: fake.nextTab++, url: CHASE.selectorUrl, status: 'complete', active: true };
  tabs.set(mine.id, mine);
  activate(mine.id);
  try {
    const chaseIssue = async () => siteIssue(programById('chase'), (await send({ type: 'dashboard' })).dashboard.auto.chase);
    assert.equal((await chaseIssue()).action.type, 'login');
    await onUpdated(mine.id, { status: 'complete' }, { ...mine });
    for (let i = 0; i < 50 && local.dump().autoRefresh.chase.lastResult !== 'ok'; i += 1) await new Promise(setImmediate);
    assert.equal(local.dump().autoRefresh.chase.lastResult, 'ok');
    assert.equal(await chaseIssue(), null, 'the card no longer asks to sign in');
  } finally {
    await send({ type: 'saveSettings', settings: { autoCapture: false } });
    tabs.delete(mine.id);
    await tabRemoved(mine.id);
    activate(USER_TAB.id);
  }
});

test('the half-minute check stops re-reading a Chase page that keeps showing no balance', async () => {
  const onAlarm = chrome.alarms.onAlarm.listeners[0];
  const page = 'https://ultimaterewardspoints.chase.com/account-selector?empty';
  const mine = { id: fake.nextTab++, url: page, status: 'complete', active: true };
  tabs.set(mine.id, mine);
  activate(mine.id);
  PAGES[page] = '<main><h1>Welcome!</h1></main>';
  const reads = () => injections.filter(({ id }) => id === mine.id).length;
  try {
    assert.equal((await send({ type: 'startLogin', programId: CHASE.id, currentPage: true })).ok, false);
    for (let i = 0; i < 4; i += 1) await onAlarm({ name: 'login-wait' });
    assert.equal(reads(), 3, 'the read on request and two checks; then the checks stop');
    assert.equal(session.dump().loginWaits?.chase.misses, 3);
    await tabEvent(mine.id, { status: 'complete' }, { ...mine });
    assert.equal(reads(), 4, 'a page load still reads it');

    await send({ type: 'cancelLogins' });
    await onAlarm({ name: 'login-wait' });
    await tabEvent(mine.id, { status: 'complete' }, { ...mine });
    assert.equal(reads(), 4, 'after 取消等待 nothing reads it for the wait');
  } finally {
    delete PAGES[page];
    await send({ type: 'cancelLogins' });
    tabs.delete(mine.id);
    activate(USER_TAB.id);
  }
});

test("a Chase card's own pages are opened only for the parts it still shows: a Freedom's home, a Sapphire's benefits", async () => {
  const flexHome = `${CHASE.overviewUrl}?AI=100000001`;
  const freedomHome = `${CHASE.overviewUrl}?AI=100000003`;
  const listPage = PAGES[CHASE.selectorUrl];
  PAGES[CHASE.selectorUrl] = listPage.replaceAll('Freedom Unlimited (...6004)', 'Freedom (...6004)');
  delete REDIRECTS[CHASE.selectorUrl];
  linksOn.set(CHASE.selectorUrl, [
    { label: 'Choose Sapphire Preferred (...2468)', href: `${CHASE.overviewUrl}?AI=100000002` },
    { label: 'Choose Freedom Flex (...0075)', href: flexHome },
    { label: 'Choose Freedom (...6004)', href: freedomHome },
  ]);
  const homeOf = (name, ending, balance) => fixture('chase-overview').replace('Chase Sapphire Preferred® (...2468)', `Chase ${name}® (...${ending})`)
    .replace('36,842', balance);
  PAGES[flexHome] = homeOf('Freedom Flex', '0075', '1,250');
  PAGES[freedomHome] = homeOf('Freedom', '6004', '0');
  metersOn.set(flexHome, { matches: ['$12.34/$75.00'], percent: null });
  metersOn.set(freedomHome, { matches: ['$600/$1,500'], percent: null });
  const { update } = chrome.tabs;
  const visited = [];
  chrome.tabs.update = async (id, props) => {
    if (props.url) visited.push(props.url);
    return update(id, props);
  };
  // The hotel credit not read yet, so its page is due; the quarters as read before.
  const dueAgain = async () => {
    const { records } = local.dump();
    delete records['chase:2468'].credits?.chaseHotelCredit;
    for (const key of ['chase:0075', 'chase:6004']) delete records[key].chaseQuarterlyProgress;
    await chrome.storage.local.set({ records });
  };
  const run = async () => {
    visited.length = 0;
    return (await send({ type: 'oneClick', programIds: ['chase'] })).results[0].steps.map((step) => step.page);
  };
  const turn = (key, section, shown) => send({ type: 'setSectionShown', accountKey: key, section, shown });
  try {
    assert.deepEqual(await run(), ['overview', 'quarterly', 'quarterly', 'benefits']);
    await dueAgain();
    await turn('chase:6004', 'quarterly', false);
    await turn('chase:2468', 'chaseHotelCredit', false);
    assert.deepEqual(await run(), ['overview', 'quarterly'], "the Freedom's home and the Sapphire's benefits are not opened");
    assert.deepEqual(visited, [flexHome]);
    await dueAgain();
    await turn('chase:0075', 'quarterly', false);
    assert.deepEqual(await run(), ['overview'], 'nothing of their own left to read');
    assert.deepEqual(visited, []);
    await dueAgain();
    await turn('chase:2468', 'chaseHotelCredit', true);
    assert.deepEqual(await run(), ['overview', 'benefits'], 'back on: read again');
  } finally {
    chrome.tabs.update = update;
    PAGES[CHASE.selectorUrl] = listPage;
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
    for (const map of [linksOn, metersOn]) map.clear();
    delete PAGES[flexHome];
    delete PAGES[freedomHome];
    await send({ type: 'deleteAccounts', accountKeys: ['chase:0075', 'chase:6004'] });
    await turn('chase:2468', 'chaseHotelCredit', true);
  }
});
