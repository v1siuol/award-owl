// The service worker end to end, against a fake chrome.*: tabs open on the saved fixture pages,
// "readPage" hands back their HTML, and storage is a plain object. Covers the wiring between
// the background modules; what each page means is tested in the parser and policy tests.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { ALASKA } from '../src/lib/alaska.js';
import { AMERICAN } from '../src/lib/american.js';
import { BILT } from '../src/lib/bilt.js';
import { CHASE, CHASE_LOGIN_KEY } from '../src/lib/chase.js';
import { addMonths, todayISO } from '../src/lib/dates.js';
import { DELTA } from '../src/lib/delta.js';
import { HILTON } from '../src/lib/hilton.js';
import { HYATT } from '../src/lib/hyatt.js';
import { IHG } from '../src/lib/ihg.js';
import { MARRIOTT } from '../src/lib/marriott.js';
import { memberText } from '../src/lib/mask.js';
import { accountIssue, nextStep, siteIssue } from '../src/lib/next-step.js';
import { whoseText } from '../src/lib/profiles.js';
import { accountGroupsForDisplay } from '../src/lib/store.js';
import { oneClickStatus } from '../src/lib/one-click-status.js';
import { PROGRAMS, programById } from '../src/lib/programs.js';
import { htmlElements, htmlToLines } from '../src/lib/text.js';
import { UNITED } from '../src/lib/united.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const PAGES = {
  [HYATT.awardsUrl]: fixture('hyatt-awards'),
  [HYATT.activityUrl]: fixture('hyatt-activity'),
  [HYATT.overviewUrl]: fixture('hyatt-overview'),
  [MARRIOTT.overviewUrl]: fixture('marriott-overview'),
  [HILTON.overviewUrl]: fixture('hilton-overview'),
  [IHG.overviewUrl]: fixture('ihg-overview'),
  [IHG.freeNightsUrl]: fixture('ihg-wallet-empty'),
  [IHG.progressUrl]: fixture('ihg-earnings-summary'),
  [UNITED.overviewUrl]: fixture('united-overview').replace('</main>', `${fixture('united-benefits')}</main>`),
  [UNITED.travelBankUrl]: fixture('united-travel-bank'),
  [DELTA.overviewUrl]: fixture('delta-overview'),
  [DELTA.certificatesUrl]: fixture('delta-certificates'),
  [AMERICAN.overviewUrl]: fixture('american-overview'),
  [AMERICAN.travelCreditsUrl]: fixture('american-travel-credits'),
  [ALASKA.overviewUrl]: fixture('alaska-overview'),
  [ALASKA.walletUrl]: fixture('alaska-wallet'),
  [BILT.profileUrl]: fixture('bilt-profile'),
  [BILT.walletUrl]: fixture('bilt-wallet'),
  [BILT.statusUrl]: fixture('bilt-status'),
  [BILT.activityUrl]: fixture('bilt-activity'),
  [CHASE.selectorUrl]: fixture('chase-account-selector'),
  [CHASE.overviewUrl]: fixture('chase-overview'),
};
// Chase can land on the active card's home page when a card has already been selected.
const REDIRECTS = { [CHASE.selectorUrl]: CHASE.overviewUrl };

const event = () => {
  const listeners = [];
  return { addListener: (fn) => listeners.push(fn), listeners };
};
const clone = (value) => (value === undefined ? undefined : structuredClone(value));
const area = () => {
  let data = {};
  return {
    dump: () => data,
    get: async (keys) => {
      if (keys == null) return clone(data);
      return Object.fromEntries([].concat(keys).filter((k) => k in data).map((k) => [k, clone(data[k])]));
    },
    set: async (items) => { data = { ...data, ...clone(items) }; },
    remove: async (keys) => { for (const k of [].concat(keys)) delete data[k]; },
    clear: async () => { data = {}; },
  };
};

// The user's own tab, which foreground reads must hand back.
const USER_TAB = { id: 1, url: 'https://example.com/', status: 'complete', active: true };
const tabs = new Map([[USER_TAB.id, { ...USER_TAB }]]);
let nextTab = 2;
const activate = (id) => {
  for (const tab of tabs.values()) tab.active = tab.id === id;
  popupOpen = false;
};
const blockedOn = new Map(); // url -> fields readPage reports as covered by a site dialog
const panelsOn = new Map([[CHASE.overviewUrl, ['Sapphire Preferred (...2468), 36,842 pts']]]);
const partialOn = new Set(); // urls whose award list a passive read sees only in part ("Show more")
const leavesTo = new Map(); // url -> where the page sends the tab while it is read (readPage then answers nothing)
const movesOn = new Map(); // url -> where the page moves the tab by itself a moment after loading (Bilt's settings)
const linksOn = new Map(); // url -> the links readPage's snapshotLinks finds there (Chase's cards)
const metersOn = new Map(); // url -> what readPage's snapshotMeter finds there (Chase's quarterly tracker)
const openedOn = new Map(); // url -> how many panels the last read there was asked to open
// A tab that has just loaded `tab.url`: a page in movesOn changes its address a moment later.
const arrived = (tab) => {
  const from = tab.url;
  if (movesOn.has(from)) setTimeout(() => { if (tab.url === from) tab.url = movesOn.get(from); }, 300);
};
const notifications = [];
const cleared = new Set();
let notificationLevel = 'granted';
const local = area();
const session = area();
const onMessage = event();
const alarmSettings = new Map();
const injections = [];
let windowOpen = true;
let windowFocused = true; // whether Chrome is the app in front
let popupOpen = false; // the toolbar popup; switching tabs closes it, as in Chrome
let hostGranted = true;
let signedIn = async () => true; // what the sign-in probe finds in a tab
let probes = 0; // sign-in probes run
const slowPages = new Set(); // urls that never finish loading

globalThis.chrome = {
  runtime: {
    id: 'award-owl',
    getURL: (path) => `chrome-extension://award-owl/${path}`,
    getPlatformInfo: async () => ({ os: 'mac' }),
    getManifest: () => ({ version: '0.2.0' }),
    getContexts: async () => (popupOpen ? [{ contextType: 'POPUP' }] : []),
    onMessage,
    onInstalled: event(),
    onStartup: event(),
  },
  storage: { local, session },
  tabs: {
    get: async (id) => {
      if (!tabs.has(id)) throw new Error(`No tab ${id}`);
      return { ...tabs.get(id) };
    },
    create: async ({ url, active = false }) => {
      const landed = REDIRECTS[url] || url;
      const tab = { id: nextTab++, url: landed, status: slowPages.has(landed) ? 'loading' : 'complete', active: false };
      tabs.set(tab.id, tab);
      arrived(tab);
      if (active) activate(tab.id);
      return { ...tab };
    },
    update: async (id, { url, active }) => {
      const tab = tabs.get(id);
      if (url) {
        tab.url = REDIRECTS[url] || url;
        tab.status = slowPages.has(tab.url) ? 'loading' : 'complete';
        arrived(tab);
      }
      if (active) activate(id);
      return { ...tab };
    },
    query: async ({ active } = {}) => [...tabs.values()].filter((tab) => active == null || tab.active === active).map((tab) => ({ ...tab })),
    remove: async (id) => { tabs.delete(id); },
    onUpdated: event(),
    onRemoved: event(),
  },
  scripting: {
    executeScript: async ({ target, func, args }) => {
      const { url } = tabs.get(target.tabId);
      if (func.name === 'isSignedIn') {
        probes += 1;
        return [{ result: await signedIn(target.tabId) }];
      }
      if (func.name === 'pageOutline') return [{ result: `${url}\n<main>` }];
      if (func.name !== 'readPage') return [{ result: true }];
      if (leavesTo.has(url)) {
        Object.assign(tabs.get(target.tabId), { url: leavesTo.get(url), status: 'complete' });
        return [{ result: null }];
      }
      openedOn.set(url, args[0].open?.length ?? 0);
      injections.push({ id: target.tabId, url, expectedPage: args[0].expectedPage, passive: args[0].passive, expand: args[0].expand,
        anchors: args[0].anchors?.map(({ id }) => id), readyText: args[0].ready?.text });
      const blocked = blockedOn.get(url);
      const html = PAGES[url] || '';
      const snapshot = args[0].snapshotReadyText
        ? { textMatches: htmlToLines(html).join('\n').match(new RegExp(args[0].ready.text, 'gi')) || [] }
        : { html };
      const selector = args[0].snapshotList;
      const list = selector || args[0].open?.find(({ snapshot }) => snapshot)?.snapshot;
      const entries = selector
        ? [...htmlElements(html, /^<label\b/i)].map(({ contents }) => htmlToLines(contents).join(' '))
        : panelsOn.get(url);
      if (list && entries) snapshot.sectionMatches = {
        [list.id]: entries.map((line) => line.match(new RegExp(list.text, 'i'))?.[0] ?? null),
      };
      return [{ result: { ...snapshot, url, title: 'Account', ready: !blocked, opened: [], expandClicks: 0,
        lazyLoaded: false, waitedMs: 1, ...(blocked && { blocked }), ...(args[0].pointsBalance && { pointsBalance: null }),
        ...(args[0].snapshotLinks && { links: linksOn.get(url) || [] }),
        ...(args[0].snapshotMeter && metersOn.has(url) && { meter: metersOn.get(url) }),
        ...(args[0].passive && partialOn.has(url) && { partial: [args[0].expandField] }) } }];
    },
  },
  windows: { update: async (id) => ({ id, focused: true }), getLastFocused: async () => (windowOpen ? { id: 1, type: 'normal', focused: windowFocused } : Promise.reject(new Error('No last-focused window'))) },
  permissions: { contains: async () => hostGranted, onAdded: event(), onRemoved: event() },
  notifications: {
    create: async (id, options) => { notifications.push({ id, ...options }); cleared.delete(id); return id; },
    clear: async (id) => { cleared.add(id); return true; },
    getAll: async () => Object.fromEntries(notifications.filter(({ id }) => !cleared.has(id)).map(({ id }) => [id, true])),
    getPermissionLevel: async () => notificationLevel,
    onClicked: event(),
  },
  action: {
    setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {},
    openPopup: async () => {
      if (!windowFocused) throw new Error('Could not find an active browser window.');
      popupOpen = true;
    },
  },
  alarms: {
    get: async (name) => alarmSettings.get(name),
    create: async (name, settings) => alarmSettings.set(name, settings),
    clear: async (name) => alarmSettings.delete(name),
    onAlarm: event(),
  },
  downloads: { download: async () => {} },
};

await import('../src/background.js');

const send = (msg) => new Promise((resolve) => {
  const handled = onMessage.listeners[0](msg, { id: 'award-owl' }, resolve);
  if (!handled) resolve(undefined);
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

test('a legacy four-digit record stays readable beside a new five-digit capture', async () => {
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
    await send({ type: 'deleteAccount', accountKey: legacyKey });
  }
});

test('a refresh upgrades its own four-digit overview when a detail page reveals five', async () => {
  const shortKey = 'delta:5678';
  const fullKey = 'delta:45678';
  const overview = PAGES[DELTA.overviewUrl];
  const certificates = PAGES[DELTA.certificatesUrl];
  await send({ type: 'deleteAccount', accountKey: fullKey });
  try {
    PAGES[DELTA.certificatesUrl] = certificates.replace('<span>MILES AVAILABLE</span><span>28,640</span>', '');
    PAGES[DELTA.overviewUrl] = overview.replace('7312345678', 'XXXX5678');
    const first = await send({ type: 'oneClick', programIds: [DELTA.id] });
    assert.equal(first.results[0].result, 'ok');
    assert.equal(local.dump().records[shortKey], undefined);
    assert.equal(local.dump().records[fullKey].points.balance, 28_640);
    assert.ok(local.dump().records[fullKey].awards.length > 0);
    assert.equal(local.dump().history.some((entry) => entry.accountKey === shortKey), false);

    PAGES[DELTA.overviewUrl] = PAGES[DELTA.overviewUrl].replace('28,640', '28,740');
    const repeat = await send({ type: 'oneClick', programIds: [DELTA.id] });
    assert.match(repeat.results[0].changes.join('\n'), /里程 \+100（28,640 → 28,740）/);
    assert.equal(local.dump().records[shortKey], undefined);
    assert.equal(local.dump().records[fullKey].points.balance, 28_740);
  } finally {
    PAGES[DELTA.overviewUrl] = overview;
    PAGES[DELTA.certificatesUrl] = certificates;
  }
});

test('reads in front take turns across runs: a card refresh and the read after a sign-in', async () => {
  const { create, remove } = chrome.tabs;
  const front = new Set(); // read tabs opened in front, still open
  let most = 0;
  const probe = signedIn;
  signedIn = async () => false; // the Bilt sign-in tab waits until "我已登录"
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
    signedIn = probe;
    await send({ type: 'cancelLogins' });
    for (const id of [...tabs.keys()]) if (id !== USER_TAB.id) tabs.delete(id);
    activate(USER_TAB.id);
  }
});

test('a permission the user took back is remembered until it is granted again', async () => {
  const revoked = async () => (await send({ type: 'dashboard' })).dashboard.revokedPrograms;
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise(setImmediate); };
  hostGranted = false;
  try {
    chrome.permissions.onRemoved.listeners[0]({ origins: [...CHASE.origins] });
    await settle();
    assert.deepEqual(await revoked(), ['chase'], 'the popup will not ask for it on its own');
    hostGranted = true;
    assert.deepEqual(await revoked(), [], 'granted again (in Chrome, say) is no longer revoked');
    hostGranted = false;
    chrome.permissions.onAdded.listeners[0]({ origins: [...CHASE.origins] });
    await settle();
    assert.deepEqual(await revoked(), [], 'and the grant takes it off the list');
  } finally {
    hostGranted = true;
  }
});

test('a disabled program disappears from the popup and returns with its saved data when enabled', async () => {
  const before = local.dump();
  const hidden = await send({ type: 'setSyncProgram', programId: 'chase', enabled: false });
  assert.equal(hidden.ok, true);
  assert.equal(hidden.dashboard.accounts.some((account) => account.program === 'chase'), false);
  assert.deepEqual(local.dump().records, before.records);
  assert.deepEqual(local.dump().history, before.history);

  const restored = await send({ type: 'setSyncProgram', programId: 'chase', enabled: true });
  assert.equal(restored.dashboard.accounts.find((account) => account.program === 'chase').points.balance, 36_842);
  assert.deepEqual(local.dump().records, before.records);
});

test('Chase reuses an open rewards tab and keeps each selected card separate', async () => {
  const url = `${CHASE.overviewUrl}?card=second`;
  const tab = { id: nextTab++, url, status: 'complete', active: false };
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
    await send({ type: 'deleteAccount', accountKey: 'chase:0075' });
    await send({ type: 'deleteAccount', accountKey: 'chase:6004' });
  }
});

test('Chase resumes on the account selector and saves every card with visit refresh off', async () => {
  const loginUrl = 'https://secure01ea.chase.com/web/auth/';
  const rewardsUrl = `${CHASE.selectorUrl}?from=login`;
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
  const onAlarm = chrome.alarms.onAlarm.listeners[0];
  await send({ type: 'saveSettings', settings: { autoCapture: false } });
  REDIRECTS[CHASE.selectorUrl] = loginUrl;
  const initial = await send({ type: 'oneClick' });
  const chase = initial.results.find((r) => r.programId === CHASE.id);
  assert.equal(chase.result, 'login-needed');
  assert.equal(chase.action.type, 'chase-login');
  assert.match(chase.action.detail, /ultimaterewardspoints\.chase\.com/);
  assert.equal(initial.dashboard.settings.autoCapture, false);

  const beforeReads = injections.length;
  assert.equal((await send({ type: 'startChaseLogin' })).ok, true);
  await new Promise(setImmediate);
  const { tabId } = session.dump()[CHASE_LOGIN_KEY];
  assert.equal(tabs.get(tabId).active, true);
  assert.equal(tabs.get(tabId).url, loginUrl);
  assert.equal((await send({ type: 'startChaseLogin' })).ok, true);
  assert.equal(session.dump()[CHASE_LOGIN_KEY].tabId, tabId, 'reopening uses the same tab');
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
    assert.equal(session.dump()[CHASE_LOGIN_KEY].status, 'waiting');
    assert.equal(local.dump().records['chase:0075'], undefined);

    // The card list loads in the same document. No card is selected or confirmed.
    PAGES[rewardsUrl] = fixture('chase-account-selector');
    await onAlarm({ name: 'chase-login' });
    assert.equal(local.dump().records['chase:2468'].captureSource, 'login-resume');
    assert.equal(local.dump().records['chase:0075'].points.balance, 1_250);
    assert.equal(local.dump().records['chase:6004'].points.balance, 0);
    assert.deepEqual(injections.slice(beforeReads).map(({ id, expectedPage }) => [id, expectedPage]), [[tabId, CHASE.selectorUrl], [tabId, CHASE.selectorUrl]]);
    assert.equal(local.dump().autoRefresh.chase.lastResult, 'ok');
    assert.equal(session.dump()[CHASE_LOGIN_KEY], null);
    assert.equal(alarmSettings.has('chase-login'), false);
    assert.equal(tabs.get(tabId).active, true);
    const resumed = session.dump().lastOneClick.results.find((r) => r.programId === 'chase');
    assert.equal(resumed.ok, true);
    assert.deepEqual(resumed.changes, ['尾号 0075 读到积分余额 1,250', '尾号 6004 读到积分余额 0']);
    assert.equal(session.dump().lastOneClick.results.length, PROGRAMS.length);
    assert.ok(!notifications.some((item) => item.id === 'chase-captured'), 'the popup shows the result; no notification');
  } finally {
    await send({ type: 'cancelChaseLogin' });
    await send({ type: 'deleteAccount', accountKey: 'chase:0075' });
    await send({ type: 'deleteAccount', accountKey: 'chase:6004' });
    tabs.delete(other.id);
    tabs.delete(tabId);
    activate(USER_TAB.id);
    delete PAGES[rewardsUrl];
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
  }
});

test("after a Chase sign-in, a Freedom Flex's progress is read in a tab of its own; the sign-in tab stays", async () => {
  const flexHome = `${CHASE.overviewUrl}?AI=100000001`;
  delete REDIRECTS[CHASE.selectorUrl];
  linksOn.set(CHASE.selectorUrl, [{ label: 'Choose Freedom Flex (...0075)', href: flexHome },
    { label: 'Choose Sapphire Preferred (...2468)', href: `${CHASE.overviewUrl}?AI=100000002` }]);
  PAGES[flexHome] = fixture('chase-overview').replace('Chase Sapphire Preferred® (...2468)', 'Chase Freedom Flex® (...0075)')
    .replace('36,842', '1,250');
  panelsOn.set(flexHome, ['Sapphire Preferred (...2468), 36,842 pts', 'Freedom Flex (...0075), 1,250 pts', 'Freedom Unlimited (...6004), 0 pts']);
  metersOn.set(flexHome, { matches: ['$40.00/$75.00'], percent: null });
  // Signed in again, on the card list ("Choose card"), with no card chosen.
  const tab = await chrome.tabs.create({ url: CHASE.selectorUrl, active: true });
  try {
    await send({ type: 'clearDebugLog' });
    assert.equal((await send({ type: 'startChaseLogin' })).ok, true);
    // The wait ends (null) once the read, follow-up included, is done.
    for (let i = 0; i < 400 && session.dump()[CHASE_LOGIN_KEY] !== null; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    const progress = local.dump().records['chase:0075'].chaseQuarterlyProgress;
    assert.deepEqual([progress?.unit, progress?.value], ['cash', 40]);
    assert.deepEqual([tabs.get(tab.id).url, tabs.get(tab.id).active], [CHASE.selectorUrl, true], 'the sign-in tab is left as it was');
    assert.deepEqual([...tabs.keys()], [USER_TAB.id, tab.id], 'its tab is closed, and the sign-in tab is in front again');
    assert.equal(local.dump().autoRefresh.chase.lastResult, 'ok');
    const log = (await send({ type: 'debugLog' })).text;
    assert.match(log, / page program=chase page=overview ok=true .*source=login-resume follow=1\n/);
    assert.match(log, / run\.start program=chase source=login-resume foreground=true\n/, 'in front: Chase shows its card links slowly in the background');
    assert.match(log, / page program=chase page=flex ok=true /);
  } finally {
    await send({ type: 'cancelChaseLogin' });
    await send({ type: 'deleteAccount', accountKey: 'chase:0075' });
    await send({ type: 'deleteAccount', accountKey: 'chase:6004' });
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
    assert.equal((await send({ type: 'startChaseLogin' })).ok, true);
    await new Promise(setImmediate);
    assert.equal(local.dump().records['chase:2468'].captureSource, 'login-resume');
    assert.equal(session.dump()[CHASE_LOGIN_KEY], null);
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
  const previous = await local.get(['records', 'history']);
  try {
    const current = await send({ type: 'startChaseLogin', currentPage: true });
    assert.equal(current.ok, false);
    assert.match(current.error, /没能读全 Chase 卡片/);
    assert.deepEqual(await local.get(['records', 'history']), previous);
    panelsOn.set(CHASE.overviewUrl, ['Sapphire Preferred (...2468), 1,234 pts', 'Freedom Flex (...0075), loading']);
    const refresh = await send({ type: 'oneClick', programIds: [CHASE.id] });
    const [result] = refresh.results;
    assert.equal(result.ok, false);
    assert.equal(result.steps[0].reason, 'card-list-incomplete');
    assert.equal(result.action.url, CHASE.selectorUrl);
    assert.deepEqual(await local.get(['records', 'history']), previous);
  } finally {
    panelsOn.set(CHASE.overviewUrl, ['Sapphire Preferred (...2468), 36,842 pts']);
    delete PAGES[url];
    await send({ type: 'cancelChaseLogin' });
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
    assert.deepEqual(fresh.result.steps.map((step) => [step.page, step.ok]), [['overview', true], ['flex', true]]);
    assert.deepEqual(visited, [flexHome]);
    assert.deepEqual([fresh.progress.unit, fresh.progress.value], ['cash', 12.34]);
    // Flex's home is read for Flex alone (the chooser is not opened there): the other cards are not
    // taken for gone, and the three stay one group.
    const chase = Object.values(local.dump().records).filter((r) => r.program === CHASE.id);
    assert.deepEqual(chase.map((r) => r.chaseMissingSince ?? null), [null, null, null]);
    assert.equal(new Set(chase.map((r) => r.chaseGroupAt)).size, 1);
    assert.equal(openedOn.get(flexHome), 0, 'nothing opened on the Flex home');
    assert.match(fresh.log, / page program=chase page=flex ok=true /);
    assert.match(fresh.log, / page program=chase page=overview ok=true .*follow=1\n/, 'the log says the list read picked one page to read next');
    assert.doesNotMatch(fresh.log, /AI=|100000001/, 'the card links stay out of the log');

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
    await send({ type: 'deleteAccount', accountKey: 'chase:0075' });
    await send({ type: 'deleteAccount', accountKey: 'chase:6004' });
  }
});

test('Chase one-click reads the account selector without choosing a card', async () => {
  delete REDIRECTS[CHASE.selectorUrl];
  try {
    const res = await send({ type: 'oneClick' });
    assert.deepEqual(res.dashboard.accounts.filter((r) => r.program === CHASE.id).map((r) => r.points.balance), [1_250, 36_842, 0]);
    assert.deepEqual([...tabs.values()], [USER_TAB]);
  } finally {
    await send({ type: 'deleteAccount', accountKey: 'chase:0075' });
    await send({ type: 'deleteAccount', accountKey: 'chase:6004' });
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
  }
});

test('Chase rejects an unrelated tab and stops the pending read when its tab closes', async () => {
  assert.equal((await send({ type: 'startChaseLogin', currentPage: true })).ok, false);
  REDIRECTS[CHASE.selectorUrl] = 'https://secure01ea.chase.com/web/auth/';
  assert.equal((await send({ type: 'startChaseLogin' })).ok, true);
  await new Promise(setImmediate);
  const { tabId } = session.dump()[CHASE_LOGIN_KEY];
  tabs.delete(tabId);
  await chrome.tabs.onRemoved.listeners[0](tabId);
  assert.equal(session.dump()[CHASE_LOGIN_KEY], undefined);
  assert.equal(alarmSettings.has('chase-login'), false);
  activate(USER_TAB.id);
  REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
});

test('Chase says which of its two conditions is missing, and taking the permission back ends a pending login', async () => {
  REDIRECTS[CHASE.selectorUrl] = 'https://secure01ea.chase.com/web/auth/';
  try {
    assert.equal((await send({ type: 'startChaseLogin' })).ok, true);
    await new Promise(setImmediate);
    assert.equal(session.dump()[CHASE_LOGIN_KEY].status, 'waiting');
    hostGranted = false;
    await chrome.permissions.onRemoved.listeners[0]({ origins: [...CHASE.origins] });
    await new Promise(setImmediate);
    assert.equal(session.dump()[CHASE_LOGIN_KEY], undefined, 'the pending login ended at once');
    assert.equal(alarmSettings.has('chase-login'), false);
    assert.deepEqual(await send({ type: 'startChaseLogin' }), { ok: false, error: '请授予读取 ultimaterewardspoints.chase.com 的权限。' });

    hostGranted = true;
    await send({ type: 'setSyncProgram', programId: CHASE.id, enabled: false });
    assert.deepEqual(await send({ type: 'startChaseLogin' }), { ok: false, error: `请先在「设置 › 网站」开启 ${CHASE.name}。` });
  } finally {
    hostGranted = true;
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
    assert.equal(session.dump()[CHASE_LOGIN_KEY], undefined, 'nothing armed, nothing starts');

    assert.equal((await send({ type: 'armLogin', programId: CHASE.id })).ok, true);
    await granted();
    assert.equal(session.dump()[CHASE_LOGIN_KEY].status, 'waiting');
    assert.equal(session.dump().loginArmedAt, undefined, 'the arm is used once');
    await send({ type: 'cancelChaseLogin' });

    // "从当前积分页读取" with no Chase page in front: the user hears why through a notification.
    activate(USER_TAB.id);
    assert.equal((await send({ type: 'armLogin', programId: CHASE.id, currentPage: true })).ok, true);
    const before = notifications.length;
    await granted();
    assert.equal(session.dump()[CHASE_LOGIN_KEY], undefined);
    assert.deepEqual(notifications.slice(before).map(({ id, message }) => [id, message]),
      [['login-failed|chase', '请先切到 Chase Ultimate Rewards 的账户列表或积分首页。']]);

    await send({ type: 'armLogin', programId: CHASE.id });
    assert.equal((await send({ type: 'disarm' })).ok, true);
    await granted();
    assert.equal(session.dump()[CHASE_LOGIN_KEY], undefined, 'a refused prompt disarms it');

    await session.set({ loginArmedAt: { at: Date.now() - 3 * 60 * 1000, programId: CHASE.id, currentPage: false } });
    await granted();
    assert.equal(session.dump()[CHASE_LOGIN_KEY], undefined, 'an arm older than two minutes has run out');
  } finally {
    await send({ type: 'cancelChaseLogin' });
    for (const tab of [...tabs.values()]) if (tab.id !== USER_TAB.id) tabs.delete(tab.id);
    activate(USER_TAB.id);
    REDIRECTS[CHASE.selectorUrl] = CHASE.overviewUrl;
  }
});

test('a site dialog over the award list keeps the stored awards and reports the page', async () => {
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
  assert.doesNotMatch(text, / awards\.apply program=(?:united|bilt|chase) /, 'programs without an award list log none');

  // Log lines carry today's timestamp, so dates are only a leak when they are not today.
  const stamps = new Set(text.match(/\d{4}-\d{2}-\d{2}(?= \d{2}:)/g));
  const values = personalValues(local.dump().records);
  assert.ok(values.size > 30, 'the check has member numbers, balances, awards and dates to look for');
  const leaks = [...values].filter((value) => !stamps.has(value) && text.includes(value));
  assert.deepEqual(leaks, []);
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

    await send({ type: 'popupDiagnostic', event: 'awards.view', fields: { program: 'hilton', cards: 1, stored: 0, shown: 0 } });
    await send({ type: 'popupDiagnostic', event: 'awards.status', fields: { ...status.awards.hilton, program: 'hilton', accountKey: 'hilton:54321', expiresAt: future } });
    assert.equal((await send({ type: 'popupDiagnostic', event: 'run.end', fields: {} })).ok, false);
    await send({ type: 'popupDiagnostic', event: 'hint', fields: { kind: 'stale', programs: ['hyatt'], reason: 'no-awards', text: 'World of Hyatt 还没读到券' } });
    const { text } = await send({ type: 'debugLog' });
    assert.match(text, / awards\.apply program=hilton source=one-click action=keep reason=incomplete incoming=0 before=3 after=3\n/);
    assert.match(text, / awards\.apply program=hilton source=one-click action=replace reason=confirmed-empty incoming=0 before=3 after=0\n/);
    assert.match(text, / awards\.diff program=hilton source=one-click added=0 removed=3 changes=\d+\n/);
    assert.match(text, / awards\.view program=hilton cards=1 stored=0 shown=0\n/);
    assert.match(text, / awards\.status program=hilton result=ok layout=list changes=\d+ extra=0\n/);
    assert.match(text, / hint kind=stale programs=hyatt reason=no-awards$/, 'the hint\'s text stays out');
    assert.doesNotMatch(text, new RegExp(`hilton:54321|${future}|Hilton Free Night Reward|还没读到券`));
  } finally {
    PAGES[HILTON.overviewUrl] = original;
  }
});

test('the page outline comes from the supported site the user is looking at', async () => {
  activate(USER_TAB.id);
  const other = await send({ type: 'pageOutline' });
  assert.match(other.error, /不是插件读取的网站/);
  assert.ok(other.pages.some(({ label, url }) => label === 'World of Hyatt · My Awards' && url === HYATT.awardsUrl), 'it lists the pages to open');

  const tab = { id: nextTab++, url: HYATT.awardsUrl, status: 'complete', active: false };
  tabs.set(tab.id, tab);
  activate(tab.id);
  try {
    const res = await send({ type: 'pageOutline' });
    assert.deepEqual([res.ok, res.program, res.note], [true, 'hyatt', undefined]);
    assert.match(res.text, /^AwardOwl 页面结构（不含文字内容） · hyatt · 版本 0\.2\.0\n/);

    // Another Hyatt page: the outline, and which pages the reads use.
    tab.url = 'https://www.hyatt.com/loyalty/en-US';
    const loyalty = await send({ type: 'pageOutline' });
    assert.equal(loyalty.ok, true);
    assert.match(loyalty.note, /这一页不是插件读取的页面/);
    assert.deepEqual(loyalty.pages.map(({ label }) => label), ['World of Hyatt · My Awards', 'World of Hyatt · Account Activity', 'World of Hyatt · Account Overview']);

    // Chase: any page of its rewards site gives an outline; its sign-in host asks to sign in first.
    tab.url = 'https://ultimaterewardspoints.chase.com/travel';
    const chase = await send({ type: 'pageOutline' });
    assert.deepEqual([chase.ok, chase.program], [true, 'chase']);
    assert.deepEqual(chase.pages.map(({ url }) => url), [CHASE.selectorUrl]);
    tab.url = 'https://secure01ea.chase.com/web/auth/';
    assert.match((await send({ type: 'pageOutline' })).error, /先登录/);

    // Without the permission Chrome hides the tab's address: say so, and which permissions to grant.
    tab.url = undefined;
    hostGranted = false;
    const hidden = await send({ type: 'pageOutline' });
    assert.match(hidden.error, /还没有读取这些网站的权限/);
    assert.ok(hidden.grant.includes('hyatt'));
  } finally {
    hostGranted = true;
    tabs.delete(tab.id);
    activate(USER_TAB.id);
  }
});

test('a settings change keeps the other settings, even when sent from an older copy', async () => {
  await send({ type: 'saveSettings', settings: { autoRefreshDays: 7 } });
  const { settings } = await send({ type: 'saveSettings', settings: { autoCapture: true } });
  assert.equal(settings.autoRefreshDays, 7, 'the switch did not undo the interval saved just before');
  assert.equal(settings.autoCapture, true);
  const next = await send({ type: 'saveSettings', settings: { autoRefreshDays: 0, syncPrograms: [] } });
  assert.equal(next.settings.autoCapture, true);
  assert.equal(next.settings.syncPrograms.length, PROGRAMS.length, 'only the four refresh and reminder settings are taken');

  await send({ type: 'setSyncProgram', programId: 'bilt', enabled: false });
  await send({ type: 'setSyncProgram', programId: 'bilt', enabled: true });
  chrome.permissions.onRemoved.listeners[0]({ origins: [...CHASE.origins] });
  const { text } = await send({ type: 'debugLog' });
  assert.match(text, / settings autoRefreshDays=7\n/);
  assert.match(text, / settings autoCapture=true\n/);
  assert.match(text, / settings disabled=bilt\n.* settings enabled=bilt\n/s);
  assert.match(text, / permission revoked=chase/);
  assert.match(text, / · 系统通知：开\n/);
});

test('全选 / 全不选 sets every site in one save', async () => {
  const none = await send({ type: 'setSyncPrograms', programIds: [] });
  assert.deepEqual(none.dashboard.settings.syncPrograms, []);
  assert.deepEqual(none.dashboard.accounts, [], 'every site is hidden; the records stay');
  assert.ok(Object.keys(local.dump().records).length > 0);
  const all = await send({ type: 'setSyncPrograms', programIds: [...PROGRAMS.map((p) => p.id), 'unknown'] });
  assert.deepEqual(all.dashboard.settings.syncPrograms, PROGRAMS.map((p) => p.id));
  const { text } = await send({ type: 'debugLog' });
  assert.match(text, / settings disabled=hyatt,marriott,.*,chase\n.* settings enabled=hyatt,marriott,.*,chase/s);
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

test('with notifications off nothing pops up, and turning them back on brings no burst of old reminders', async () => {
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
  notificationLevel = 'denied';
  try {
    assert.equal((await send({ type: 'testNotification' })).level, 'denied');
    assert.equal(notifications.filter(isTest).length, 2);
    const { text } = await send({ type: 'debugLog' });
    assert.match(text, /notify kind=notify-test shown=true\n/);
  } finally {
    notificationLevel = 'granted';
  }
});

test('a visit refresh waits for the sign-in, and runs as soon as the user has signed in', async () => {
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
  const home = { id: nextTab++, url: 'https://www.marriott.com/default.mi', status: 'complete', active: false };
  tabs.set(home.id, home);
  const before = marriottReads();
  try {
    signedIn = async () => false;
    await onUpdated(home.id, { status: 'complete' }, { ...home });
    await settle();
    assert.equal(marriottReads(), before, 'signed out: nothing is read');
    assert.equal(local.dump().autoRefresh.marriott.lastAttemptAt, long, 'and nothing counts as an attempt');

    // The user signs in while the next check waits for the page; the page then reloads.
    let signIn;
    signedIn = () => new Promise((resolve) => { signIn = () => resolve(false); });
    await onUpdated(home.id, { status: 'complete' }, { ...home });
    await settle(() => signIn);
    await onUpdated(home.id, { status: 'complete' }, { ...home });
    signedIn = async () => true;
    signIn();
    await settle(() => marriottReads() > before);
    assert.equal(marriottReads(), before + 1, 'the page that loaded signed in is read right away');
    assert.notEqual(local.dump().autoRefresh.marriott.lastAttemptAt, long);
  } finally {
    signedIn = async () => true;
    tabs.delete(home.id);
    await chrome.tabs.onRemoved.listeners[0](home.id);
    await send({ type: 'saveSettings', settings: { autoCapture: false } });
  }
});

test('Bilt read in a background tab waits only for what Bilt shows there', async () => {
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
  const home = { id: nextTab++, url: 'https://www.bilt.com/', status: 'complete', active: true };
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

test("Bilt's Personal information may open through its settings address: the run waits for the page", async () => {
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
    popupOpen = true;
    const back = await run();
    assert.deepEqual(back.res.results.map((r) => [r.programId, r.ok]), [['bilt', true]]);
    assert.equal(popupOpen, true, 'the popup is open again, on the tab the user started on');
    assert.equal(tabs.get(USER_TAB.id).active, true);
    assert.match(back.log, / popup\.reopen ok=true$/m);
    assert.doesNotMatch(back.log, / notify kind=one-click/);

    // Chrome is no longer the app in front: a notification, as before.
    popupOpen = true;
    windowFocused = false;
    const away = await run();
    assert.equal(popupOpen, false);
    assert.match(away.log, / popup\.reopen ok=false reason=unfocused$/m);
    assert.match(away.log, / notify kind=one-click /);

    // Not started from the popup (a permission prompt had closed it): nothing to reopen.
    windowFocused = true;
    popupOpen = false;
    const prompted = await run();
    assert.doesNotMatch(prompted.log, /popup\.reopen/);
    assert.match(prompted.log, / notify kind=one-click /);
  } finally {
    windowFocused = true;
    popupOpen = false;
    activate(USER_TAB.id);
  }
});

test('the scheduled refresh waits while no browser window is open', async () => {
  const onAlarm = chrome.alarms.onAlarm.listeners[0];
  await send({ type: 'saveSettings', settings: { autoRefreshDays: 1 } });
  const long = '2020-01-01T00:00:00.000Z';
  const { records } = local.dump();
  for (const record of Object.values(records)) Object.assign(record, { capturedAt: long, awardsCapturedAt: long });
  await local.set({ records, autoRefresh: {} });
  const before = injections.length;
  windowOpen = false;
  try {
    await onAlarm({ name: 'perk-check' });
    assert.equal(injections.length, before, 'no page was opened or read');
    assert.deepEqual(local.dump().autoRefresh, {}, 'nothing counts as an attempt');
    assert.match((await send({ type: 'debugLog' })).text, /auto\.check trigger=alarm due=false reason=no-window/);
  } finally {
    windowOpen = true;
  }
  await onAlarm({ name: 'perk-check' });
  assert.ok(injections.length > before, 'with a window open the same refresh is due and runs');
});

test('a visit to My Awards reads the page passively and leaves a partly shown list to the daily read', async () => {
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
  const mine = { id: nextTab++, url: HYATT.awardsUrl, status: 'complete', active: true };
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
  const mine = { id: nextTab++, url: HYATT.overviewUrl, status: 'complete', active: true };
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
    signedIn = async () => false;
    await onUpdated(tab.id, { status: 'complete' }, { ...tab });
    await settle(() => wait()?.sawSignedOut);
    assert.equal(wait().sawSignedOut, true);
    hyattPages.forEach((url, i) => { PAGES[url] = original[i].replaceAll('123456789A', '987654321Z'); });
    const capturedA = local.dump().records[A].capturedAt;
    signedIn = async () => true;
    await onUpdated(tab.id, { status: 'complete' }, { ...tab });
    await settle(() => !wait());
    assert.equal(wait(), undefined);
    assert.notEqual(local.dump().records[A].capturedAt, capturedA, "A's card was read");
    assert.deepEqual(local.dump().autoRefresh.hyatt.signedInAccounts, [A]);
    assert.equal((await issue(B)).result, 'other-account', "now B's card is the one to switch to");
  } finally {
    signedIn = async () => true;
    hyattPages.forEach((url, i) => { PAGES[url] = original[i]; });
    await send({ type: 'cancelLogins' });
    const { records: now, autoRefresh: status } = local.dump();
    delete now[A];
    await local.set({ records: now, autoRefresh: { ...status, hyatt: { ...status.hyatt, signedInAccounts: [B] } } });
    activate(USER_TAB.id);
  }
});

test("a second profile: its sign-in waits for the switch, the new account is its own, and the popup shows one profile at a time", async () => {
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
    signedIn = async () => false;
    await onUpdated(tab.id, { status: 'complete' }, { ...tab });
    await settle(() => wait()?.sawSignedOut);
    hyattPages.forEach((url, i) => { PAGES[url] = original[i].replaceAll('123456789A', '987654321Z'); });
    signedIn = async () => true;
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
    signedIn = async () => true;
    hyattPages.forEach((url, i) => { PAGES[url] = original[i]; });
    await send({ type: 'cancelLogins' });
    await local.clear();
    await local.set(saved);
    activate(USER_TAB.id);
  }
});

test('two Chase sign-ins: a shared card ending stays apart, and a group card waits for its own sign-in', async () => {
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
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
  const wait = () => session.dump()[CHASE_LOGIN_KEY];
  const issue = async (keys) => {
    const { dashboard } = await send({ type: 'dashboard' });
    return accountIssue(chase, dashboard.auto.chase, dashboard.accounts.filter((acc) => keys.includes(acc.accountKey)), dashboard.accounts);
  };
  const mine = { id: nextTab++, url: page, status: 'complete', active: true };
  tabs.set(mine.id, mine);
  activate(mine.id);
  try {
    // The first sign-in, read on its page.
    PAGES[page] = firstList;
    assert.equal((await send({ type: 'startChaseLogin', currentPage: true })).ok, true);
    const first = ['chase:2468', 'chase:0075', 'chase:6004'];
    assert.ok(first.every((key) => records()[key]));
    const balance0075 = records()['chase:0075'].points.balance;

    // The second sign-in also has a card ending in 0075: it gets a record of its own.
    PAGES[page] = secondList;
    assert.equal((await send({ type: 'startChaseLogin', currentPage: true })).ok, true);
    const second = ['chase:7777', 'chase:0075-2', 'chase:8888'];
    assert.ok(second.every((key) => records()[key]), 'the second sign-in has three cards');
    assert.equal(records()['chase:0075'].points.balance, balance0075, "the first sign-in's 0075 is untouched");
    assert.equal(records()['chase:0075-2'].points.balance, 9_999);
    assert.deepEqual(local.dump().autoRefresh.chase.signedInAccounts.sort(), [...second].sort());

    const firstIssue = await issue(first);
    const expect = firstIssue.action.expect;
    assert.deepEqual([firstIssue.result, firstIssue.action.type, first.includes(expect)], ['other-account', 'chase-login', true]);
    assert.equal(await issue(second), null);

    // The first group's card: Chase is signed in as the second, so its page is not read yet.
    const before = injections.length;
    assert.equal((await send({ type: 'startChaseLogin', expect })).ok, true);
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
    assert.equal(wait(), null);
    assert.equal(records()['chase:0075'].points.balance, 1_300, "the first sign-in's card was read");
    assert.equal(records()['chase:0075-2'].points.balance, 9_999, "and the second's card with that ending kept its own");
    assert.equal((await issue(second)).result, 'other-account');
  } finally {
    delete PAGES[page];
    await send({ type: 'cancelChaseLogin' });
    for (const [id, tab] of tabs) if (tab.url === page || tab.url === loginUrl) tabs.delete(id);
    await local.set(saved);
    activate(USER_TAB.id);
  }
});

test('a card gone from the Chase list is marked when the list is saved, and back on it loses the mark', async () => {
  const saved = structuredClone({ records: local.dump().records, autoRefresh: local.dump().autoRefresh });
  const page = `${CHASE.selectorUrl}?gone=1`;
  const full = fixture('chase-account-selector'); // 2468, 0075, 6004
  const closed = full.replace(/<label>(?:(?!<\/label>).)*6004(?:(?!<\/label>).)*<\/label>/, '');
  const records = () => local.dump().records;
  const mine = { id: nextTab++, url: page, status: 'complete', active: true };
  tabs.set(mine.id, mine);
  activate(mine.id);
  try {
    PAGES[page] = full;
    assert.equal((await send({ type: 'startChaseLogin', currentPage: true })).ok, true);
    assert.equal(records()['chase:6004'].chaseMissingSince, undefined);
    PAGES[page] = closed;
    assert.equal((await send({ type: 'startChaseLogin', currentPage: true })).ok, true);
    const gone = records()['chase:6004'];
    assert.equal(gone.chaseMissingSince, records()['chase:2468'].capturedAt);
    assert.equal(gone.chaseGroupAt, records()['chase:2468'].chaseGroupAt, 'it stays with its sign-in');
    const { dashboard } = await send({ type: 'dashboard' });
    assert.equal(dashboard.accounts.find(({ accountKey }) => accountKey === 'chase:6004').stale, false);
    PAGES[page] = full;
    assert.equal((await send({ type: 'startChaseLogin', currentPage: true })).ok, true);
    assert.equal(records()['chase:6004'].chaseMissingSince, undefined);
  } finally {
    delete PAGES[page];
    await send({ type: 'cancelChaseLogin' });
    tabs.delete(mine.id);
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
    const own = { id: nextTab++, url: CHASE.selectorUrl, status: 'complete', active: true };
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

test('reading the Chase page in front answers with why nothing was read, and logs what it saw', async () => {
  const page = `${CHASE.overviewUrl}?no-list`;
  const mine = { id: nextTab++, url: page, status: 'complete', active: true };
  tabs.set(mine.id, mine);
  activate(mine.id);
  PAGES[page] = '<main><h1>Ultimate Rewards</h1><p>Book travel</p></main>';
  try {
    const res = await send({ type: 'startChaseLogin', currentPage: true });
    assert.equal(res.ok, false);
    assert.match(res.error, /Chase 积分页面还没显示可用积分/);
    assert.match(res.error, /复制调试日志和当前页面结构/);
    const { text } = await send({ type: 'debugLog' });
    assert.match(text, / page program=chase page=overview ok=false reason=balance-unavailable .*source=login-resume/);
    assert.match(text, / run\.start program=chase source=read-now\n.* run\.end program=chase result=balance-unavailable ms=\d+/s);
  } finally {
    delete PAGES[page];
    await send({ type: 'cancelChaseLogin' });
    tabs.delete(mine.id);
    activate(USER_TAB.id);
  }
});

test('a visit that reads Chase signed in clears the earlier "需要重新登录"', async () => {
  const onUpdated = chrome.tabs.onUpdated.listeners[0];
  const { autoRefresh } = local.dump();
  await local.set({ autoRefresh: { ...autoRefresh, chase: { lastAttemptAt: '2026-11-21T13:41:03.000Z', lastResult: 'login-needed' } } });
  await send({ type: 'saveSettings', settings: { autoCapture: true } });
  const mine = { id: nextTab++, url: CHASE.selectorUrl, status: 'complete', active: true };
  tabs.set(mine.id, mine);
  activate(mine.id);
  try {
    const chaseIssue = async () => siteIssue(programById('chase'), (await send({ type: 'dashboard' })).dashboard.auto.chase);
    assert.equal((await chaseIssue()).action.type, 'chase-login');
    await onUpdated(mine.id, { status: 'complete' }, { ...mine });
    for (let i = 0; i < 50 && local.dump().autoRefresh.chase.lastResult !== 'ok'; i += 1) await new Promise(setImmediate);
    assert.equal(local.dump().autoRefresh.chase.lastResult, 'ok');
    assert.equal(await chaseIssue(), null, 'the card no longer asks to sign in');
  } finally {
    await send({ type: 'saveSettings', settings: { autoCapture: false } });
    tabs.delete(mine.id);
    await chrome.tabs.onRemoved.listeners[0](mine.id);
    activate(USER_TAB.id);
  }
});

test('the half-minute check stops re-reading a Chase page that keeps showing no balance', async () => {
  const onAlarm = chrome.alarms.onAlarm.listeners[0];
  const page = 'https://ultimaterewardspoints.chase.com/account-selector?empty';
  const mine = { id: nextTab++, url: page, status: 'complete', active: true };
  tabs.set(mine.id, mine);
  activate(mine.id);
  PAGES[page] = '<main><h1>Welcome!</h1></main>';
  const reads = () => injections.filter(({ id }) => id === mine.id).length;
  try {
    assert.equal((await send({ type: 'startChaseLogin', currentPage: true })).ok, false);
    for (let i = 0; i < 4; i += 1) await onAlarm({ name: 'chase-login' });
    assert.equal(reads(), 3, 'the read on request and two checks; then the checks stop');
    assert.equal(session.dump()[CHASE_LOGIN_KEY].misses, 3);
    await chrome.tabs.onUpdated.listeners[0](mine.id, { status: 'complete' }, { ...mine });
    assert.equal(reads(), 4, 'a page load still reads it');

    await send({ type: 'cancelChaseLogin' });
    await onAlarm({ name: 'chase-login' });
    await chrome.tabs.onUpdated.listeners[0](mine.id, { status: 'complete' }, { ...mine });
    assert.equal(reads(), 4, 'after 取消等待 nothing reads it for the wait');
  } finally {
    delete PAGES[page];
    await send({ type: 'cancelChaseLogin' });
    tabs.delete(mine.id);
    activate(USER_TAB.id);
  }
});

test('scheduled refreshes that keep finding Hyatt signed out pause, and signing in through the notification reads it', async () => {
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
    assert.deepEqual(notifications.slice(before).map(({ id }) => id), ['relogin|hyatt']);
    assert.match(notifications.at(-1).message, /登录后会自动读取/);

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
    signedIn = async () => false;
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
    signedIn = async () => true;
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
    signedIn = async () => true;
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
  signedIn = () => new Promise((resolve) => { answer = resolve; });
  try {
    await chrome.notifications.onClicked.listeners[0]('relogin|ihg');
    await settle(() => session.dump().loginWaits?.ihg);
    const before = probes;
    await onAlarm({ name: 'login-wait' });
    await onAlarm({ name: 'login-wait' });
    await settle();
    assert.equal(probes - before, 1, 'the half-minute checks leave a watched page alone');
    const { tabId } = session.dump().loginWaits.ihg;
    onUpdated(tabId, { status: 'complete' }, { ...tabs.get(tabId) });
    await settle();
    assert.equal(probes - before, 2, 'a new page gets its own probe');
    answer(false);
  } finally {
    signedIn = async () => true;
    answer?.(false);
    await send({ type: 'cancelLogins' });
    for (const tab of [...tabs.values()]) if (tab.id !== USER_TAB.id) tabs.delete(tab.id);
    activate(USER_TAB.id);
  }
});

test('clearing everything empties storage, the debug log and the last result included', async () => {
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
