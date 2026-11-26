// A fake chrome.* for the service worker, shared by the background tests: tabs open on the saved
// fixture pages, "readPage" hands back their text, and storage is a plain object. Importing this
// file installs it and loads the worker (src/background.js) once per test file; reset() puts the
// fake browser, storage and the worker's waits back to a fresh install with every site selected,
// so each test sets up what it needs and does not lean on the tests before it.

import { readFileSync } from 'node:fs';

import { AEROPLAN } from '../src/lib/aeroplan.js';
import { ALASKA } from '../src/lib/alaska.js';
import { amex } from '../src/lib/amex.js';
import { AMERICAN } from '../src/lib/american.js';
import { BILT } from '../src/lib/bilt.js';
import { boa, boaRewardsUrl } from '../src/lib/boa.js';
import { CATHAY } from '../src/lib/cathay.js';
import { chaseBenefitsUrl } from '../src/lib/chase-benefits.js';
import { CHASE } from '../src/lib/chase.js';
import { DELTA } from '../src/lib/delta.js';
import { DISCOVER, discoverRewardsUrl } from '../src/lib/discover.js';
import { HILTON } from '../src/lib/hilton.js';
import { HYATT } from '../src/lib/hyatt.js';
import { IHG } from '../src/lib/ihg.js';
import { JAL } from '../src/lib/jal.js';
import { MARRIOTT } from '../src/lib/marriott.js';
import { PROGRAMS } from '../src/lib/programs.js';
import { htmlElements, htmlToLines } from '../src/lib/text.js';
import { UNITED } from '../src/lib/united.js';

// What the fake browser does that a test may change: reset() puts these back.
const FAKE_DEFAULTS = {
  nextTab: 2,
  notificationLevel: 'granted',
  windowOpen: true,
  windowFocused: true, // whether Chrome is the app in front
  popupOpen: false, // the toolbar popup; switching tabs closes it, as in Chrome
  hostGranted: true,
  signedIn: async () => true, // what the sign-in probe finds in a tab
  probes: 0, // sign-in probes run
};
export const fake = { ...FAKE_DEFAULTS };

export const fixture = (name) => readFileSync(new URL(`../test/fixtures/${name}.html`, import.meta.url), 'utf8');
// The Discover card in the summary fixture: its tile's id, the one in its rewards page's address.
export const DISCOVER_CARD = 'AbC+dEf/123=';
// The BoA card in the overview fixture: its links' adx, and the Rewards page its link leads to.
export const BOA_CARD = 'test-card-4321';
export const boaRewardsPage = (adx) => `https://secure.bankofamerica.com/customer/myrewards/points/landing.go?request_locale=en-us&adx=${adx}&source=adc&returnSiteIndicator=`;
export const boaCardLink = (adx, ending = '4321') => ({ label: `Customized Cash Rewards Visa Signature - ${ending}`,
  href: `https://secure.bankofamerica.com/myaccounts/brain/redirect.go?source=overview&target=acctDetails&request_locale=en-us&adx=${adx}` });
export const PAGES = {
  [amex.openUrl]: fixture('amex-benefits'),
  [boa.openUrl]: fixture('boa-overview'),
  [boaRewardsPage(BOA_CARD)]: fixture('boa-rewards'),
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
  [AEROPLAN.overviewUrl]: fixture('aeroplan-overview'),
  [AEROPLAN.activityUrl]: fixture('aeroplan-activity'),
  [AEROPLAN.eUpgradesUrl]: fixture('aeroplan-eupgrades'),
  [CATHAY.summaryUrl]: fixture('cathay-summary'),
  [JAL.statementUrl]: fixture('jal-statement'),
  [JAL.mileageUrl]: fixture('jal-mileage'),
  [BILT.profileUrl]: fixture('bilt-profile'),
  [BILT.walletUrl]: fixture('bilt-wallet'),
  [BILT.statusUrl]: fixture('bilt-status'),
  [BILT.activityUrl]: fixture('bilt-activity'),
  [CHASE.selectorUrl]: fixture('chase-account-selector'),
  [CHASE.overviewUrl]: fixture('chase-overview'),
  // A Sapphire Preferred's benefits, opened by its list link's account index, its hotel credit clicked open.
  [chaseBenefitsUrl('100000002')]: fixture('chase-benefits'),
  [DISCOVER.overviewUrl]: fixture('discover-overview'),
  [discoverRewardsUrl(DISCOVER_CARD)]: fixture('discover-quarterly'),
};
// Chase can land on the active card's home page when a card has already been selected. A BoA card's
// Rewards link goes through redirect.go to its Rewards page.
export const REDIRECTS = { [CHASE.selectorUrl]: CHASE.overviewUrl, [boaRewardsUrl(BOA_CARD)]: boaRewardsPage(BOA_CARD) };

const event = () => {
  const listeners = [];
  return {
    addListener: (fn) => { if (!listeners.includes(fn)) listeners.push(fn); },
    removeListener: (fn) => { if (listeners.includes(fn)) listeners.splice(listeners.indexOf(fn), 1); },
    hasListener: (fn) => listeners.includes(fn),
    listeners,
  };
};
const clone = (value) => (value === undefined ? undefined : structuredClone(value));
// chrome.storage.onChanged, told of every change before the write resolves, as listeners in the
// worker hear of their own writes.
const storageChanged = event();
const area = (name) => {
  let data = {};
  const changed = (keys, next) => {
    const changes = Object.fromEntries(keys.map((k) => [k, { oldValue: clone(data[k]), newValue: clone(next[k]) }]));
    data = next;
    if (keys.length) for (const fn of [...storageChanged.listeners]) fn(changes, name);
  };
  return {
    dump: () => data,
    get: async (keys) => {
      if (keys == null) return clone(data);
      return Object.fromEntries([].concat(keys).filter((k) => k in data).map((k) => [k, clone(data[k])]));
    },
    set: async (items) => changed(Object.keys(items), { ...data, ...clone(items) }),
    remove: async (keys) => {
      const next = { ...data };
      for (const k of [].concat(keys)) delete next[k];
      changed([].concat(keys).filter((k) => k in data), next);
    },
    clear: async () => changed(Object.keys(data), {}),
  };
};

// The user's own tab, which foreground reads must hand back.
export const USER_TAB = { id: 1, url: 'https://example.com/', status: 'complete', active: true };
export const tabs = new Map([[USER_TAB.id, { ...USER_TAB }]]);
export const activate = (id) => {
  for (const tab of tabs.values()) tab.active = tab.id === id;
  fake.popupOpen = false;
};
export const blockedOn = new Map(); // url -> fields readPage reports as covered by a site dialog
export const panelsOn = new Map([[CHASE.overviewUrl, ['Sapphire Preferred (...2468), 36,842 pts']]]);
export const partialOn = new Set(); // urls whose award list a passive read sees only in part ("Show more")
export const leavesTo = new Map(); // url -> where the page sends the tab while it is read (readPage then answers nothing)
export const hangsTo = new Map(); // url -> where the page sends the tab while it is read, Chrome never answering the read
export const movesOn = new Map(); // url -> where the page moves the tab by itself a moment after loading (Bilt's settings)
// url -> the links readPage's snapshotLinks finds there (Chase's cards, BoA's overview)
export const linksOn = new Map([[boa.openUrl, [boaCardLink(BOA_CARD), boaCardLink(BOA_CARD)]]]);
export const metersOn = new Map(); // url -> what readPage's snapshotMeter finds there (Chase's quarterly tracker)
export const openedOn = new Map(); // url -> how many panels the last read there was asked to open
// A tab that has just loaded `tab.url`: a page in movesOn changes its address a moment later.
const arrived = (tab) => {
  const from = tab.url;
  if (movesOn.has(from)) setTimeout(() => { if (tab.url === from) tab.url = movesOn.get(from); }, 300);
};
export const notifications = [];
export const cleared = new Set();
export const local = area('local');
export const session = area('session');
// Content scripts the worker registered (chrome.scripting.registerContentScripts), by id. Like
// Chrome's, they outlive reset(): only the worker changes them.
export const contentScripts = new Map();
// A match pattern ("https://*.hyatt.com/*") as a regular expression.
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function matchPattern(pattern) {
  const [, scheme, host, path] = pattern.match(/^(\w+):\/\/([^/]+)(\/.*)$/);
  const hostRe = host.startsWith('*.') ? `(?:[^/]+\\.)?${escapeRe(host.slice(2))}` : escapeRe(host);
  return new RegExp(`^${scheme}://${hostRe}${escapeRe(path).replace(/\\\*/g, '.*')}$`);
}
const onMessage = event();
export const alarmSettings = new Map();
export const injections = [];
export const slowPages = new Set(); // urls that never finish loading

globalThis.chrome = {
  runtime: {
    id: 'award-owl',
    getURL: (path) => `chrome-extension://award-owl/${path}`,
    getPlatformInfo: async () => ({ os: 'mac' }),
    getManifest: () => ({ version: '0.2.0' }),
    getContexts: async () => (fake.popupOpen ? [{ contextType: 'POPUP' }] : []),
    onMessage,
    onInstalled: event(),
    onStartup: event(),
  },
  storage: { local, session, onChanged: storageChanged },
  tabs: {
    get: async (id) => {
      if (!tabs.has(id)) throw new Error(`No tab ${id}`);
      return { ...tabs.get(id) };
    },
    create: async ({ url, active = false }) => {
      const landed = REDIRECTS[url] || url;
      const tab = { id: fake.nextTab++, url: landed, status: slowPages.has(landed) ? 'loading' : 'complete', active: false };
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
    query: async ({ active, url } = {}) => {
      const patterns = url == null ? null : [url].flat().map(matchPattern);
      return [...tabs.values()].filter((tab) => (active == null || tab.active === active) &&
        (!patterns || patterns.some((pattern) => pattern.test(tab.url || '')))).map((tab) => ({ ...tab }));
    },
    remove: async (id) => { tabs.delete(id); },
    onUpdated: event(),
    onRemoved: event(),
  },
  scripting: {
    registerContentScripts: async (scripts) => {
      for (const script of scripts) {
        if (contentScripts.has(script.id)) throw new Error(`Duplicate script ID '${script.id}'`);
        contentScripts.set(script.id, clone(script));
      }
    },
    updateContentScripts: async (scripts) => {
      for (const script of scripts) contentScripts.set(script.id, { ...contentScripts.get(script.id), ...clone(script) });
    },
    unregisterContentScripts: async ({ ids } = {}) => { for (const id of ids ?? [...contentScripts.keys()]) contentScripts.delete(id); },
    getRegisteredContentScripts: async ({ ids } = {}) => [...contentScripts.values()].filter(({ id }) => !ids || ids.includes(id)).map(clone),
    executeScript: async ({ target, func, args }) => {
      const { url } = tabs.get(target.tabId);
      if (func.name === 'isSignedIn') {
        fake.probes += 1;
        return [{ result: await fake.signedIn(target.tabId) }];
      }
      // As the page builds it: the address's origin and path, long digit runs as #, no query.
      if (func.name === 'pageOutline') {
        const { origin, pathname } = new URL(url);
        return [{ result: `${origin}${pathname.replace(/\d{3,}/g, '#')}\n<main>` }];
      }
      if (func.name === 'pageState') return [{ result: { visibility: tabs.get(target.tabId).active ? 'visible' : 'hidden', readyState: 'complete' } }];
      if (func.name !== 'readPage') return [{ result: true }];
      if (leavesTo.has(url)) {
        Object.assign(tabs.get(target.tabId), { url: leavesTo.get(url), status: 'complete' });
        return [{ result: null }];
      }
      if (hangsTo.has(url)) {
        const tab = tabs.get(target.tabId);
        setTimeout(() => {
          Object.assign(tab, { url: hangsTo.get(url), status: 'complete' });
          tabEvent(target.tabId, { status: 'loading', url: tab.url }, { ...tab });
        }, 10);
        return new Promise(() => {});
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
  windows: { update: async (id) => ({ id, focused: true }), getLastFocused: async () => (fake.windowOpen ? { id: 1, type: 'normal', focused: fake.windowFocused } : Promise.reject(new Error('No last-focused window'))) },
  permissions: { contains: async () => fake.hostGranted, onAdded: event(), onRemoved: event() },
  notifications: {
    create: async (id, options) => { notifications.push({ id, ...options }); cleared.delete(id); return id; },
    clear: async (id) => { cleared.add(id); return true; },
    getAll: async () => Object.fromEntries(notifications.filter(({ id }) => !cleared.has(id)).map(({ id }) => [id, true])),
    getPermissionLevel: async () => fake.notificationLevel,
    onClicked: event(),
  },
  action: {
    setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {},
    openPopup: async () => {
      if (!fake.windowFocused) throw new Error('Could not find an active browser window.');
      fake.popupOpen = true;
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

export const send = (msg, sender = { id: 'award-owl' }) => new Promise((resolve) => {
  const handled = onMessage.listeners[0](msg, sender, resolve);
  if (!handled) resolve(undefined);
});

// Whether a script the worker registered runs on `url` (with the site's permission granted).
export const scriptOn = (url) => fake.hostGranted && [...contentScripts.values()]
  .some(({ matches }) => matches.some((pattern) => matchPattern(pattern).test(url || '')));

// What Chrome does when a tab loads a page (status complete) or changes its address (url): tells the
// worker's tab listeners, if it has any now, and runs the visit script where it is registered,
// which tells the worker in turn (src/page/visit.js).
export async function tabEvent(tabId, info, tab) {
  for (const fn of [...chrome.tabs.onUpdated.listeners]) await fn(tabId, info, tab);
  if ((info.status === 'complete' || info.url) && scriptOn(tab.url)) {
    await send({ type: 'pageVisit' }, { id: 'award-owl', tab: { ...tab, id: tabId }, frameId: 0 });
  }
}

// A tab closed: the worker's tab listeners hear of it, if it has any now.
export async function tabRemoved(tabId) {
  tabs.delete(tabId);
  for (const fn of [...chrome.tabs.onRemoved.listeners]) await fn(tabId);
}

// The fake browser as a test left it, back to how it starts: the same pages, only the user's tab
// open, no dialogs, links (but BoA's overview card) or trackers on any page, nothing notified.
const START_PAGES = { ...PAGES };
const START_REDIRECTS = { ...REDIRECTS };
const START_PANELS = [...panelsOn].map(([url, rows]) => [url, [...rows]]);
const START_LINKS = [...linksOn].map(([url, links]) => [url, links.map((link) => ({ ...link }))]);
const refill = (target, from) => {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, from);
};

// A fresh install with `programs` selected (every site by default) and an empty debug log. The
// worker's own waits (a sign-in, Chase's) end with the "清空所有数据" request, as for the user.
// The tab ids go on counting: the worker remembers tabs by id.
export async function reset({ programs = PROGRAMS.map(({ id }) => id) } = {}) {
  await send({ type: 'clearAll' });
  refill(PAGES, START_PAGES);
  refill(REDIRECTS, START_REDIRECTS);
  const { nextTab } = fake;
  Object.assign(fake, FAKE_DEFAULTS, { nextTab });
  tabs.clear();
  tabs.set(USER_TAB.id, { ...USER_TAB });
  for (const collection of [blockedOn, partialOn, leavesTo, hangsTo, movesOn, linksOn, metersOn, openedOn, slowPages, cleared, alarmSettings]) {
    collection.clear();
  }
  panelsOn.clear();
  for (const [url, rows] of START_PANELS) panelsOn.set(url, [...rows]);
  for (const [url, links] of START_LINKS) linksOn.set(url, links.map((link) => ({ ...link })));
  notifications.length = 0;
  injections.length = 0;
  await local.clear();
  await session.clear();
  for (const id of programs) await send({ type: 'setSyncProgram', programId: id, enabled: true });
  await send({ type: 'clearDebugLog' });
}

// Every selected site read once (one click), so each has its saved account: what most tests start from.
export const readAll = () => send({ type: 'oneClick' });
