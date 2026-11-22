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
import { oneClickStatus } from '../src/lib/one-click-status.js';
import { PROGRAMS } from '../src/lib/programs.js';
import { htmlToLines } from '../src/lib/text.js';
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
  [BILT.walletUrl]: fixture('bilt-wallet'),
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
const activate = (id) => { for (const tab of tabs.values()) tab.active = tab.id === id; };
const blockedOn = new Map(); // url -> fields readPage reports as covered by a site dialog
const panelsOn = new Map(); // url -> the text of the account selector's individual card labels
const partialOn = new Set(); // urls whose award list a passive read sees only in part ("Show more")
const notifications = [];
const cleared = new Set();
let notificationLevel = 'granted';
const local = area();
const session = area();
const onMessage = event();
const alarmSettings = new Map();
const injections = [];
let windowOpen = true;
let hostGranted = true;
let signedIn = async () => true; // what the sign-in probe finds in a tab

globalThis.chrome = {
  runtime: {
    id: 'award-owl',
    getURL: (path) => `chrome-extension://award-owl/${path}`,
    getPlatformInfo: async () => ({ os: 'mac' }),
    getManifest: () => ({ version: '0.2.0' }),
    getContexts: async () => [],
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
      const tab = { id: nextTab++, url: REDIRECTS[url] || url, status: 'complete', active: false };
      tabs.set(tab.id, tab);
      if (active) activate(tab.id);
      return { ...tab };
    },
    update: async (id, { url, active }) => {
      const tab = tabs.get(id);
      if (url) tab.url = REDIRECTS[url] || url;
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
      if (func.name === 'isSignedIn') return [{ result: await signedIn(target.tabId) }];
      if (func.name !== 'readPage') return [{ result: true }];
      injections.push({ id: target.tabId, url, expectedPage: args[0].expectedPage, passive: args[0].passive, expand: args[0].expand });
      const blocked = blockedOn.get(url);
      const html = PAGES[url] || '';
      const snapshot = args[0].snapshotReadyText
        ? { textMatches: htmlToLines(html).join('\n').match(new RegExp(args[0].ready.text, 'gi')) || [] }
        : { html };
      const panel = args[0].open?.find(({ snapshot }) => snapshot)?.snapshot;
      const entries = panelsOn.get(url);
      if (panel && entries) snapshot.sectionMatches = {
        [panel.id]: entries.flatMap((line) => line.match(new RegExp(panel.text, 'gi')) || []),
      };
      return [{ result: { ...snapshot, url, title: 'Account', ready: !blocked, opened: [], expandClicks: 0,
        lazyLoaded: false, waitedMs: 1, ...(blocked && { blocked }), ...(args[0].pointsBalance && { pointsBalance: null }),
        ...(args[0].passive && partialOn.has(url) && { partial: [args[0].expandField] }) } }];
    },
  },
  windows: { getLastFocused: async () => (windowOpen ? { id: 1, type: 'normal' } : Promise.reject(new Error('No last-focused window'))) },
  permissions: { contains: async () => hostGranted, onAdded: event(), onRemoved: event() },
  notifications: {
    create: async (id, options) => { notifications.push({ id, ...options }); cleared.delete(id); return id; },
    clear: async (id) => { cleared.add(id); return true; },
    getAll: async () => Object.fromEntries(notifications.filter(({ id }) => !cleared.has(id)).map(({ id }) => [id, true])),
    getPermissionLevel: async () => notificationLevel,
    onClicked: event(),
  },
  action: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {} },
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
    assert.deepEqual(resumed.changes, ['··0075 读到积分余额 1,250', '··6004 读到积分余额 0']);
    assert.equal(session.dump().lastOneClick.results.length, PROGRAMS.length);
    assert.ok(notifications.some((item) => item.id === 'chase-captured'));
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

test('Chase reads a card that is already showing without opening another tab', async () => {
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
      [['login-failed-chase', '请先切到 Chase Ultimate Rewards 的账户列表或积分首页。']]);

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
    add(r.account?.memberLast4);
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

  // Log lines carry today's timestamp, so dates are only a leak when they are not today.
  const stamps = new Set(text.match(/\d{4}-\d{2}-\d{2}(?= \d{2}:)/g));
  const values = personalValues(local.dump().records);
  assert.ok(values.size > 30, 'the check has member numbers, balances, awards and dates to look for');
  const leaks = [...values].filter((value) => !stamps.has(value) && text.includes(value));
  assert.deepEqual(leaks, []);
  assert.doesNotMatch(text, /https?:|www\./);
});

test('Hilton diagnostics distinguish keeping old awards from clearing them', async () => {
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
    assert.deepEqual(pending.hilton, { result: 'ok', layout: 'inline', changes: 0, extra: 1 });
    assert.equal(incomplete.dashboard.accounts.find((r) => r.program === 'hilton').awards.length, 3);

    const used = `<section data-testid="rewards-used"><div data-testid="award-card-used">Free Night Reward</div></section>`;
    PAGES[HILTON.overviewUrl] = fixture('hilton-overview-no-rewards').replace('</main>', `${used}</main>`);
    const cleared = await send({ type: 'oneClick' });
    const status = oneClickStatus(cleared);
    assert.equal(cleared.dashboard.accounts.find((r) => r.program === 'hilton').awards.length, 0);
    assert.equal(status.hilton.layout, 'list');
    assert.equal(status.details.find((detail) => detail.text === HILTON.name).items.filter((line) => line.startsWith('移除')).length, 3);

    await send({ type: 'popupDiagnostic', event: 'awards.view', fields: { cards: 1, stored: 0, shown: 0 } });
    await send({ type: 'popupDiagnostic', event: 'awards.status', fields: { ...status.hilton, accountKey: 'hilton:4321', expiresAt: future } });
    assert.equal((await send({ type: 'popupDiagnostic', event: 'run.end', fields: {} })).ok, false);
    const { text } = await send({ type: 'debugLog' });
    assert.match(text, / awards\.apply program=hilton source=one-click action=keep reason=incomplete incoming=0 before=3 after=3\n/);
    assert.match(text, / awards\.apply program=hilton source=one-click action=replace reason=confirmed-empty incoming=0 before=3 after=0\n/);
    assert.match(text, / awards\.diff program=hilton source=one-click added=0 removed=3 changes=\d+\n/);
    assert.match(text, / awards\.view program=hilton cards=1 stored=0 shown=0\n/);
    assert.match(text, / awards\.status program=hilton result=ok layout=list changes=\d+ extra=0$/);
    assert.doesNotMatch(text, new RegExp(`hilton:4321|${future}|Hilton Free Night Reward`));
  } finally {
    PAGES[HILTON.overviewUrl] = original;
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
    assert.deepEqual(reads[0], { id: mine.id, url: HYATT.awardsUrl, expectedPage: HYATT.awardsUrl, passive: true, expand: false },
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
    assert.deepEqual(notifications.slice(before).map(({ id }) => id), ['login-read-hyatt']);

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
