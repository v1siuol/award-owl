// The service worker end to end, against a fake chrome.*: tabs open on the saved fixture pages,
// "readPage" hands back their HTML, and storage is a plain object. Covers the wiring between
// the background modules; what each page means is tested in the parser and policy tests.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { ALASKA } from '../src/lib/alaska.js';
import { AMERICAN } from '../src/lib/american.js';
import { BILT } from '../src/lib/bilt.js';
import { DELTA } from '../src/lib/delta.js';
import { HILTON } from '../src/lib/hilton.js';
import { HYATT } from '../src/lib/hyatt.js';
import { IHG } from '../src/lib/ihg.js';
import { MARRIOTT } from '../src/lib/marriott.js';
import { PROGRAMS } from '../src/lib/programs.js';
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
};
// Pages a site sends elsewhere (none for these fixtures; offPageStep is tested in capture-policy).
const REDIRECTS = {};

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
const notifications = [];
const local = area();
const session = area();
const onMessage = event();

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
      if (func.name !== 'readPage') return [{ result: true }];
      const blocked = blockedOn.get(url);
      return [{ result: { html: PAGES[url] || '', url, title: 'Account', ready: !blocked, opened: [], expandClicks: 0,
        lazyLoaded: false, waitedMs: 1, ...(blocked && { blocked }), ...(args[0].pointsBalance && { pointsBalance: null }) } }];
    },
  },
  permissions: { contains: async () => true, onAdded: event() },
  notifications: { create: (id, options) => notifications.push({ id, ...options }), clear: () => {}, onClicked: event() },
  action: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {} },
  alarms: { get: async () => null, create: async () => {}, onAlarm: event() },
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

test('switching off every United tracker stops its sync and hides it from reminders', async () => {
  const off = await send({ type: 'setTracker', programId: 'united', trackerId: 'nope', enabled: false });
  assert.equal(off.ok, false);
  const trackers = PROGRAMS.find((p) => p.id === 'united').trackers.items;
  let res;
  for (const { id } of trackers) res = await send({ type: 'setTracker', programId: 'united', trackerId: id, enabled: false });
  assert.deepEqual(res.dashboard.settings.unitedTrackers, []);
  const run = await send({ type: 'oneClick' });
  assert.ok(!run.results.some((r) => r.programId === 'united'));
});

test('clearing everything empties storage, the debug log included', async () => {
  assert.equal((await send({ type: 'clearAll' })).ok, true);
  assert.deepEqual(local.dump(), {});
  assert.equal((await send({ type: 'debugLog' })).count, 0);
});
