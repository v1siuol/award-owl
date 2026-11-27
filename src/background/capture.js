// Reading account pages: a single tab in place, or a program's pages in a tab the run opens.
// The decisions about what a read means live in lib/capture-policy.js.

import { trackCapture } from '../lib/capture-changes.js';
import {
  awardsApplied, capturedRecord, isSignInUrl, leftForSignIn, listsAwards, recordFound, offPageStep, runChanges, runResult, stepTiming, syncDisabled, timeoutStep,
  withOpenTabBalance,
} from '../lib/capture-policy.js';
import { CHASE, chaseCardKeys, chaseHomeCardKey, markMissingChaseCards } from '../lib/chase.js';
import { todayISO } from '../lib/dates.js';
import { stepSummary } from '../lib/dialog-block.js';
import { PROGRAMS, canSyncProgram, programFor } from '../lib/programs.js';
import { pageWanted, wantedFollow } from '../lib/sections.js';
import { signedInKeys } from '../lib/signed-in.js';
import { applyCapture } from '../lib/store.js';
import { urlOf } from '../lib/url.js';
import { isSignedIn, pageOutline, pageState, readPage, readProgress } from '../page/read-page.js';
import { notifyCaptureTimeout, notifyDialogBlock, runChecksUnlocked } from './notify.js';
import { OUTLINE_CHARS, flushLog, keepPageOutline, logEvent } from './debug.js';
import { dashboardData, endLoginWait, exclusive, loadSettings, loadState, updateAuto } from './state.js';
import {
  CaptureTimeout, checkCaptureDeadline, closeInactiveTab, isRefreshTab, normalWindowId, trackRefreshTab, waitForTabLoad,
  waitPastWaypoint, withCaptureTimeout,
} from './tabs.js';
import { orText, t } from '../lib/i18n.js';

const pageOf = (url) => {
  const page = urlOf(url);
  return page ? page.origin + page.pathname : null;
};

// Where a tab went from `expectedPage`, once it has finished loading (or after a few seconds):
// { url }, or null when it is still on that page.
async function whereTabWent(tabId, expectedPage, deadline) {
  const until = Math.min(deadline, Date.now() + 5000);
  for (;;) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return null;
    const url = tab.pendingUrl || tab.url;
    const left = pageOf(url) !== expectedPage;
    if (tab.status === 'complete' || Date.now() >= until) return left ? { url } : null;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

// Resolves with the address the tab goes to once it leaves `expectedPage` (Chrome tells of a new
// address as the tab starts on it); stop() when no longer needed.
function watchTabLeave(tabId, expectedPage) {
  let listener;
  const left = new Promise((resolve) => {
    listener = (id, change, tab) => {
      const url = change?.url ?? tab?.pendingUrl;
      if (id === tabId && url && pageOf(url) !== expectedPage) resolve(url);
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
  return { left, stop: () => chrome.tabs.onUpdated.removeListener(listener) };
}

/**
 * Reads a program tab and saves what it finds.
 * source: 'auto-visit' (user opened an account page),
 * 'one-click' (a tab opened by readAccountPages; a visit's follow-up read uses 'auto-visit' there too).
 * onPhase('reading' | 'saving') reports progress for the diagnostics.
 * passive: the user's own tab (a visit): nothing is clicked or scrolled; a result with `partial`
 * kept the stored award list because the page showed only part of it.
 */
async function capture(tabId, source, deadline, options = {}) {
  const reached = {}; // captureOnce: the program and address of the page it read, once it read one
  const result = await captureOnce(tabId, source, deadline, options, reached);
  // The page's structure, for every page a read reached (debug log), with time to spare. What was
  // kept (outline: { visible, chars }) goes on the read's own log line.
  if (reached.program && !OUTLINE_SKIPPED.has(result.reason) && deadline - Date.now() > OUTLINE_MS + 1000) {
    const pageId = options.pageId ?? reached.program.pages.find(({ matches }) => matches(reached.url))?.page ?? reached.program.pages[0].page;
    const outline = await keepOutline(reached.program, pageId, result, source, tabId);
    if (outline) return { ...result, outline };
  }
  return result;
}

// pageId: which of the program's pages this is, for the debug log (else the first that matches).
async function captureOnce(tabId, source, deadline,
  { readOnly = false, passive = false, expectedMember = null, overviewMember = null, overviewTier = null, onPhase = () => {},
    overview = null, expectedProgram = null, matchesPage = null, canSave = null, another = false, followCard = null, followOpen = false,
    cardHome = false } = {},
  reached = {}) {
  const tab = await chrome.tabs.get(tabId);
  checkCaptureDeadline(deadline);
  if (matchesPage && !matchesPage(tab.url)) return { ok: false, reason: 'left-page', landedUrl: tab.url };
  const program = programFor(tab.url);
  if (expectedProgram && program?.id !== expectedProgram) return { ok: false, reason: 'not-account-page' };
  if (!program) {
    return { ok: false, reason: 'not-supported', error: t('当前标签页不是 {sites}。', { sites: orText(PROGRAMS.map((p) => p.site)) }) };
  }
  const settings = await loadSettings();
  checkCaptureDeadline(deadline);
  if (!canSyncProgram(settings, program.id)) return syncDisabled(program);

  // A page the user is looking at is already loaded; a page we just opened may still be rendering.
  const options = { readyMs: 20000, expand: true, maxClicks: 8, ...program.readOptions(tab.url, settings) };
  if (program.anchors) options.anchors = [...(options.anchors || []), ...program.anchors];
  if (readOnly) Object.assign(options, { readOnly: true, expand: false, open: [] });
  // The user's own tab: read what is shown, click and scroll nothing.
  if (passive) Object.assign(options, { passive: true, expand: false, open: [] });
  // A follow-up page (programs.js followUp) is read for one card: nothing is opened on it, unless
  // the program says its follow-up pages open what they do when read by themselves (followUp.open),
  // or the page picked says so for itself (followOpen: a Chase card's benefits).
  if (followCard && !program.followUp?.open && !followOpen) Object.assign(options, { open: [] });
  // The page checked above. The tab can move on before or during the read (it may be the user's
  // own tab), and readPage then stops instead of clicking on whatever page is there.
  const page = new URL(tab.url);
  options.expectedPage = page.origin + page.pathname;
  let read;
  onPhase('reading');
  // A page can send the tab on while it is read, and Chrome may then never answer the injection
  // (IHG, signed out: its account page loads, then moves itself to the sign-in page): the read
  // stops when the tab leaves, as when readPage answers nothing.
  const watch = watchTabLeave(tabId, options.expectedPage);
  try {
    const injected = chrome.scripting.executeScript({ target: { tabId }, func: readPage, args: [{ ...options, deadline }] });
    injected.catch(() => {});
    const answer = await Promise.race([injected.then(([injection]) => ({ read: injection?.result })), watch.left.then(() => ({ left: true }))]);
    read = answer.read;
    if (!answer.left) Object.assign(reached, { program, url: tab.url });
  } catch (err) {
    checkCaptureDeadline(deadline);
    return { ok: false, reason: 'inject-failed', error: t('读不到页面内容（{error}）。刷新页面后重新点开插件再试。', { error: err.message }) };
  } finally {
    watch.stop();
  }
  checkCaptureDeadline(deadline);
  // No answer at all: readPage stops once the tab leaves the page it reads (a page navigating away
  // answers nothing either). Hyatt, signed out, sends an account page that has already loaded on
  // to its sign-in page. A run treats that like landing elsewhere (offPageStep); `landedUrl` is
  // where the tab went (undefined: a host AwardOwl may not see).
  if (read == null) {
    const left = await whereTabWent(tabId, options.expectedPage, deadline);
    checkCaptureDeadline(deadline);
    if (left) return { ok: false, reason: 'left-page', error: t('读取时页面跳到了别的页面。'), landedUrl: left.url };
  }
  if (!read?.html && !read?.textMatches) return { ok: false, reason: 'empty', error: t('页面还没加载出内容，稍等再试。') };

  const parsed = program.parse({ ...read, capturedAt: new Date().toISOString(), today: todayISO(), overviewMember, overviewTier,
    overviewRecord: overview?.record ?? null, settings,
    ...(followCard && { followCard }), ...(cardHome && { cardHome }) });
  const results = (parsed.records ? parsed.records.map((record) => ({ ...parsed, record })) : [parsed])
    .map((item) => capturedRecord({ program, read, parsed: item, source, readOnly, expectedMember }));
  const failure = results.find((result) => !result.ok);
  if (failure) return failure;
  const [outcome] = results;

  onPhase('saving');
  return exclusive(async () => {
    const state = await loadState();
    if (canSave && !(await canSave())) return { ok: false, reason: 'cancelled' };
    checkCaptureDeadline(deadline);
    if (!canSyncProgram(state.settings, program.id)) return syncDisabled(program);
    let { records, series } = state;
    // A read without the member number can't tell several stored accounts of the site apart: saving
    // it would write one person's data over another's (Bilt shows its number on one page only).
    // Signed in to add another account (another), it can't tell that one from the stored one either.
    const stored = Object.values(records).filter((r) => r.program === program.id && (another || r.account?.memberSuffix));
    if (stored.length > (another ? 0 : 1) && results.some(({ record }) => !record.account?.memberSuffix)) {
      return { ok: false, reason: 'member-unknown',
        error: another ? t('没读到 {name} 的会员号，分不清是不是另一个账户，这次没有保存。', { name: program.name })
          : t('没读到 {name} 的会员号，分不清是哪个账户，这次没有保存。', { name: program.name }) };
    }
    const saves = [];
    // Chase cards of another sign-in with the same ending keep their own records (chaseCardKeys).
    let incoming = program.id === CHASE.id ? chaseCardKeys(records, results.map(({ record }) => record)) : results.map(({ record }) => record);
    // A card's home read in place (chase.js parseCardHome) updates a card already stored, and only one.
    if (parsed.cardHome) {
      const key = chaseHomeCardKey(records, incoming[0].account.memberSuffix, state.auto[CHASE.id]?.signedInAccounts);
      if (!key) return { ok: false, reason: 'card-unknown', error: t('这张卡还不在已存的卡片里，或分不清是哪个 Chase 账号的：先读一次 Chase 账户列表。') };
      incoming = [{ ...incoming[0], accountKey: key, account: { ...incoming[0].account, memberSuffix: records[key].account.memberSuffix } }];
    }
    for (const record of incoming) {
      const applied = applyCapture(records, series, record, overview, { another });
      ({ records, series } = applied);
      saves.push(applied.saved);
    }
    // A Chase list read is the whole list: a card of this sign-in it no longer shows is marked.
    if (program.id === CHASE.id && incoming.length && !parsed.cardOnly) {
      records = markMissingChaseCards(state.records, records, saves.map(({ after }) => after.accountKey), incoming[0].capturedAt);
    }
    checkCaptureDeadline(deadline);
    // A read that worked means the user is signed in: a "需要重新登录" left by an earlier run no
    // longer holds, however this read came about (a visit, Chase's sign-in, an open tab). A run that
    // is going writes its own status when it ends.
    const status = state.auto[program.id];
    const signedInAgain = status?.lastResult === 'login-needed';
    // signedInAt: the signed-out attempt before it no longer counts as today's refresh on visit.
    // signedInAccounts: who the site is signed in as now (lib/signed-in.js).
    const now = new Date().toISOString();
    const accounts = signedInKeys(saves.map(({ after }) => after));
    const patch = {
      ...(signedInAgain && { lastResult: 'ok', lastSuccessAt: now, signedInAt: now }),
      ...(accounts.length && { signedInAccounts: accounts }),
    };
    const autoRefresh = Object.keys(patch).length && { ...state.auto, [program.id]: { ...status, ...patch } };
    await chrome.storage.local.set({ records, series, ...(autoRefresh && { autoRefresh }) });
    // Signed in elsewhere and read some other way (a visit, one-click): the wait for it is over.
    if (source !== 'login-resume' && await endLoginWait(program.id, accounts)) {
      logEvent('login.wait', { program: program.id, phase: 'ended', reason: 'read' });
    }
    if (listsAwards(program, read.url)) {
      logEvent('awards.apply', awardsApplied({ program, source, outcome, incoming: parsed.record?.awards?.length ?? 0, saved: saves[0] }));
    }
    await runChecksUnlocked();
    // follow: what a run reads next in its own tab (programs.js followUp).
    // saved: the records as this read left them, earlier reads' fields included.
    // A card's page for parts it turned off is left out (lib/sections.js).
    const saved = saves.map(({ after }) => after);
    const follow = wantedFollow(program, program.followUp?.pick({ read, parsed, saved, today: todayISO() }) ?? null, saved);
    return { ...outcome, saves, dashboard: await dashboardData(), ...(follow && { follow }) };
  });
}

// The accounts a read added: saved with no record before (trackCapture's updates).
const createdKeys = (updates) => [...updates].filter(([, { before }]) => !before).map(([key]) => key);

export async function captureCurrentPage(tabId, source, options) {
  try {
    const { saves, ...result } = await withCaptureTimeout((deadline) => capture(tabId, source, deadline, options));
    if (!saves) return result;
    const updates = new Map();
    for (const saved of saves) trackCapture(updates, saved);
    // accounts: whose data this was, for a wait that expects one account or another one.
    return { ...result, accounts: signedInKeys(saves.map(({ after }) => after)), created: createdKeys(updates),
      changes: runChanges(updates, todayISO(), result.dashboard.settings).changes };
  } catch (err) {
    if (!(err instanceof CaptureTimeout)) throw err;
    return { ok: false, reason: 'timeout', error: err.message };
  }
}

// Reuse an account tab the user already has open when the program supports it.
async function captureOpenAccount(program, refreshTabId, source, deadline, { readOnly = false, expectedMember = null, another = false } = {}) {
  const tabs = await chrome.tabs.query({ url: program.origins, status: 'complete' });
  tabs.sort((a, b) => Number(b.active) - Number(a.active));
  for (const tab of tabs) {
    if (tab.id === refreshTabId || isRefreshTab(tab.id) || !program.isAccountPage(tab.url)) continue;
    try {
      const result = await capture(tab.id, source, deadline, { readOnly, expectedMember, expectedProgram: program.id, another });
      if (result.ok) return result;
      if (result.reason === 'not-selected') return null;
    } catch (err) {
      if (err instanceof CaptureTimeout) throw err;
    }
  }
  return null;
}

// --- Reading a program's account pages in a tab the run opens ------------------------------
// Used by the popup's one-click button, the scheduled refresh, and refresh-on-visit.

// Asks the page where readPage stopped. The tab may still be loading, so inject right away,
// and give up quickly: the run is already over time.
const probeRead = (tabId) => Promise.race([
  chrome.scripting.executeScript({ target: { tabId }, injectImmediately: true, func: readProgress }).then(([r]) => r?.result ?? null),
  new Promise((resolve) => setTimeout(() => resolve(null), 1500)),
]).catch(() => null);

// Where a run stood when its time ran out: the phase, how long it had been in it, the tab's
// loading state and, while reading, readPage's own stage.
async function timeoutDiagnostics(tabId, phase, phaseMs) {
  const diag = { phase, phaseMs };
  if (tabId == null) return diag;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  diag.tabStatus = tab?.status ?? null;
  if (phase === 'reading') diag.read = await probeRead(tabId);
  return diag;
}

// One debug log line per step of a run (a timeout step gets its own kind of line).
function logSteps(program, steps, seen) {
  for (const step of steps) {
    if (step.reason === 'timeout') {
      const { phase, phaseMs, tabStatus, read } = step.diagnostics || {};
      logEvent('timeout', { program: program.id, page: step.page, phase, phaseMs, tab: tabStatus, stage: read?.stage,
        dataSeen: read ? read.dataAt != null : undefined, signedOut: read?.signedOut, checks: read?.checks ?? undefined, ...seen.get(step) });
      continue;
    }
    logEvent('page', { program: program.id, page: step.page, ok: step.ok, reason: step.reason, landed: step.landed, ...step.timing,
      blocked: step.blocked, warnings: step.warnings?.length, ...seen.get(step) });
  }
}

// The time a run keeps for going back to the page it found (a followUp's `back`): one page load.
const FOLLOW_BACK_MS = 15 * 1000;


// A read whose page structure is not kept: the tab went elsewhere (offPageStep), the program is
// off, or the save was called off, so the page says nothing about the read.
const OUTLINE_SKIPPED = new Set(['left-page', 'not-selected', 'cancelled', 'member-unknown', 'card-unknown', 'inject-failed', 'not-account-page']);
const OUTLINE_MS = 3000;
// How long a page the tab was sent to has to show someone signed in (offPage).
const SIGNED_OUT_PROBE_MS = 4000;

// Keeps the structure of a page a read reached (debug.js keepPageOutline), right after the read
// and before a run's tab closes: what the page showed then, in front or behind, read or not. At
// most OUTLINE_MS, so a stuck page does not hold the read up. result: { ok, reason }.
async function keepOutline(program, page, { ok, reason }, source, tabId) {
  const inject = (func, args = []) => chrome.scripting.executeScript({ target: { tabId }, func, args }).then(([r]) => r?.result ?? null, () => null);
  const [outline, state] = await Promise.race([
    Promise.all([inject(pageOutline, [OUTLINE_CHARS]), inject(pageState)]),
    new Promise((resolve) => setTimeout(() => resolve([null, null]), OUTLINE_MS)),
  ]);
  if (typeof outline !== 'string') return null;
  const visibility = state?.visibility ?? null;
  const worked = Boolean(ok);
  await keepPageOutline({ program: program.id, page, ok: worked, ...(!worked && { reason }), source, visibility,
    readyState: state?.readyState ?? null, outline }).catch(() => {});
  return { visible: visibility == null ? undefined : visibility === 'visible', chars: outline.length };
}

// What a kept structure adds to its read's log line (page, visit, timeout): whether the tab was on
// screen, and how long the structure is.
export const outlineFields = (outline) => (outline ? { visible: outline.visible, outlineChars: outline.chars } : {});

// Where a tab that left its page went, for the debug log, which keeps only the path: a sign-in page
// or another page of the site. Nothing for another site or a host AwardOwl may not see.
const landedPathOf = (step, url) => (step.landed === 'same-site' || step.landed === 'sign-in' ? url : undefined);

async function readAccountPagesOnce(program, source, onPage, another, followOnly = null, foreground = false) {
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const steps = [];
  const seen = new WeakMap(); // step -> what the page held and how the read went, for the debug log
  const updates = new Map();
  let previous;
  let tabId = null;
  let accountRecord;
  let accountSaved; // the stored account the first page read, with the user's choices for it
  let memberRead;
  let currentPage = 'error';
  let timedOut = false;
  logEvent('run.start', { program: program.id, source, foreground });
  let returnTo = null;
  let handedBack = false; // a read in front switched the user back to their own tab
  let phase = null;
  let phaseAt = 0;
  const enter = (name) => {
    phase = name;
    phaseAt = Date.now();
  };
  const recordStep = (res, timing) => {
    for (const saved of res.saves || []) trackCapture(updates, saved);
    const step = { ...stepSummary(currentPage, res), timing: stepTiming(timing, res.diagnostics) };
    seen.set(step, {
      ...(res.record && { balance: res.record.points?.balance != null, awards: res.record.awards?.length, found: recordFound(res.record) }),
      checks: res.diagnostics?.checks, anchors: res.diagnostics?.anchors, follow: res.follow?.pages.length, ...outlineFields(res.outline),
    });
    steps.push(step);
  };
  try {
    // A program's pages and data updates share one deadline.
    await withCaptureTimeout(async (deadline) => {
      // Opens the run's own tab at `url` (in front for a program read in front), or sends the tab
      // there, and waits for the page to load: where it landed, and how long the load took.
      // allowReturn: see waitForTabLoad; via: see page.via in programs.js.
      const load = async (url, { allowReturn = false, via = null } = {}) => {
        enter('opening');
        let fromUrl = null;
        if (tabId == null) {
          let id;
          if (foreground) {
            const [current] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
            returnTo = current?.id ?? null;
            ({ id } = await chrome.tabs.create({ url, active: true, ...(current && { windowId: current.windowId }) }));
          } else {
            const windowId = await normalWindowId();
            if (windowId == null) throw new Error(t('没有打开的 Chrome 窗口，无法打开后台标签页。'));
            ({ id } = await chrome.tabs.create({ url, active: false, windowId }));
          }
          // Tab creation can finish after the timeout handler has run.
          if (Date.now() >= deadline) {
            await closeInactiveTab(id);
            throw new CaptureTimeout();
          }
          tabId = id;
          await trackRefreshTab(tabId, true);
        } else {
          fromUrl = (await chrome.tabs.get(tabId)).url;
          checkCaptureDeadline(deadline);
          await chrome.tabs.update(tabId, { url });
        }
        enter('loading');
        const loadStarted = phaseAt;
        let loaded = await waitForTabLoad(tabId, deadline, fromUrl, allowReturn, leftForSignIn);
        // On its way to the page (page.via): judged where the site takes it next, not here.
        if (via?.(loaded.pendingUrl || loaded.url || '')) loaded = await waitPastWaypoint(tabId, deadline, via);
        return { landed: loaded.pendingUrl || loaded.url || '', loadMs: Date.now() - loadStarted };
      };
      // A tab that did not end up on the page: the step, and whether the run stops there.
      // Sent elsewhere on the site, not to a sign-in address: whether the page there shows someone
      // signed in (program.signedIn). Unknown counts as signed in. A page that shows itself signed
      // out (signedIn.signedOut) says so at once, without the rest of the wait.
      const signedOutAt = async (landedUrl) => {
        if (!landedUrl || isSignInUrl(landedUrl) || !program.isSiteUrl?.(landedUrl) || !program.signedIn) return false;
        const { selector, text, attribute, signedOut } = program.signedIn;
        const probe = await chrome.scripting.executeScript({ target: { tabId }, func: isSignedIn,
          args: [selector, SIGNED_OUT_PROBE_MS, text ?? null, attribute ?? null, signedOut ?? null] }).then(([r]) => r?.result, () => null);
        return probe === false;
      };
      const offPage = async (page, landedUrl) => {
        const { step, stop } = offPageStep(page, program, landedUrl, { signedOut: await signedOutAt(landedUrl) });
        seen.set(step, { landedPath: landedPathOf(step, landedUrl) });
        steps.push(step);
        return stop;
      };
      let first = null; // the first page's read, which may pick more pages (program.followUp)
      for (const [index, page] of (followOnly ? [] : program.pages).entries()) {
        const { label, url, matches, requiresOverviewMember, shouldVisit } = page;
        currentPage = page.page;
        const settings = await loadSettings();
        checkCaptureDeadline(deadline);
        if (!canSyncProgram(settings, program.id)) {
          steps.push(stepSummary(page.page, syncDisabled(program)));
          break;
        }
        if (shouldVisit && !shouldVisit(accountRecord)) continue;
        // A page read only for parts of the card the account turned off (lib/sections.js).
        if (!pageWanted(accountSaved, page.parts)) continue;
        const overview = requiresOverviewMember ? memberRead : null;
        const overviewMember = overview?.record.account?.memberSuffix;
        if (requiresOverviewMember && !overviewMember) {
          steps.push({ page: page.page, ok: false, reason: 'missing-member', error: t('未核对到 {name} 会员号。', { name: program.name }) });
          continue;
        }
        onPage?.(label);
        if (tabId == null) {
          previous = await updateAuto(program.id, { lastAttemptAt: startedAt, lastResult: 'running' }, deadline);
          checkCaptureDeadline(deadline);
          if (program.preferOpenTab && source === 'one-click') {
            enter('open-tab');
            const res = await captureOpenAccount(program, null, source, deadline, { another });
            checkCaptureDeadline(deadline);
            if (res) {
              recordStep(res, { loadMs: 0, readMs: Date.now() - phaseAt });
              first = res;
              break;
            }
          }
        }
        const overviewTier = requiresOverviewMember ? accountRecord?.account?.tier : null;
        const { landed, loadMs } = await load(url, { allowReturn: Boolean(page.returnsToAccount), via: page.via });
        const readStarted = Date.now();
        const res = matches(landed)
          ? await capture(tabId, source, deadline, { overview, overviewMember, overviewTier,
            onPhase: enter, expectedProgram: program.id, matchesPage: matches, another, pageId: page.page })
          : { reason: 'left-page', landedUrl: landed };
        const timing = { loadMs, readMs: Date.now() - readStarted };
        checkCaptureDeadline(deadline);
        if (res.reason === 'left-page') {
          if (await offPage(page, res.landedUrl)) break;
          continue;
        }
        if (index === 0) {
          first = res;
          accountRecord = res.record;
          accountSaved = res.saves?.[0]?.after ?? null;
        }
        if (res.saves?.length === 1 && (index === 0 || (overviewMember && res.record.account.memberSuffix.length > overviewMember.length))) {
          memberRead = { record: res.record, saved: res.saves[0] };
        }
        recordStep(res, timing);
        if (steps.length === 1 && !res.ok) break; // the first page carries the account header; no point going on
      }
      // Pages picked from what the first one showed (program.followUp: Chase's Freedom Flex / Freedom homes),
      // read in the run's own tab; then `back`, so the site is left as the user had it.
      const follow = followOnly ?? (steps[0]?.ok ? first?.follow : null);
      if (follow) {
        for (const { url, card, page: pageId, open } of follow.pages) {
          // A page picked may be of another kind than followUp.page (followUp.more: Chase's benefits).
          const page = pageId ? program.followUp.more.find((more) => more.page === pageId)
            : { page: program.followUp.page, label: program.followUp.label };
          if (currentPage !== page.page) onPage?.(page.label);
          currentPage = page.page;
          const { landed, loadMs } = await load(url, { via: program.followUp.via });
          const readStarted = Date.now();
          const { matches = program.isAccountPage, via } = program.followUp;
          const readCard = () => capture(tabId, source, deadline, { onPhase: enter, expectedProgram: program.id,
            matchesPage: matches, another, followCard: card, followOpen: Boolean(open), pageId: page.page });
          let res = matches(landed)
            ? await readCard()
            : { reason: 'left-page', landedUrl: landed };
          // Capital One can replace the document during the first read. Resume once on the
          // committed rewards page, retaining the card check and the original run deadline.
          if (via && matches(landed) && res.reason === 'left-page' && (matches(res.landedUrl) || via(res.landedUrl))) {
            const tab = await waitPastWaypoint(tabId, deadline, via);
            res = !tab.pendingUrl && matches(tab.url) ? await readCard() : { reason: 'left-page', landedUrl: tab.url };
          }
          checkCaptureDeadline(deadline);
          if (res.reason === 'left-page') {
            await offPage(page, res.landedUrl);
            break;
          }
          recordStep(res, { loadMs, readMs: Date.now() - readStarted });
        }
        // Only with time to spare: a run that read everything should not end as a timeout.
        if (follow.back && deadline - Date.now() > FOLLOW_BACK_MS) await load(follow.back);
      }
      if (program.openTabBalance && steps[0]?.reason !== 'not-selected' && accountRecord?.points?.balance == null) {
        enter('open-tab');
        const backup = await captureOpenAccount(program, tabId, source, deadline,
          { readOnly: true, expectedMember: accountRecord?.account?.memberSuffix, another });
        checkCaptureDeadline(deadline);
        if (backup) {
          for (const saved of backup.saves) trackCapture(updates, saved);
          steps.splice(0, steps.length, ...withOpenTabBalance(steps, currentPage, backup, program));
        }
      }
    });
  } catch (err) {
    timedOut = err instanceof CaptureTimeout;
    if (timedOut) {
      // Taken before any await: the run's own code keeps going until it next checks the deadline.
      const stoppedIn = phase;
      const phaseMs = phase ? Date.now() - phaseAt : null;
      const step = timeoutStep(currentPage, await timeoutDiagnostics(tabId, stoppedIn, phaseMs));
      steps.push(step);
      if (tabId != null) seen.set(step, outlineFields(await keepOutline(program, currentPage, { ok: false, reason: 'timeout' }, source, tabId)));
    } else {
      steps.push({ page: 'error', ok: false, reason: 'failed', error: err?.message || String(err) });
      logEvent('error', { where: 'run', program: program.id, message: err?.message || String(err) });
    }
  } finally {
    if (tabId != null) {
      // Give the user their tab back, unless they have moved on from ours themselves.
      const handBack = foreground && returnTo != null
        ? chrome.tabs.get(tabId).then(async (tab) => {
          if (!tab.active) return;
          await chrome.tabs.update(returnTo, { active: true });
          handedBack = true;
        }).catch(() => {})
        : Promise.resolve();
      const cleanup = handBack.then(() => closeInactiveTab(tabId)).then(() => trackRefreshTab(tabId, false));
      if (timedOut) cleanup.catch(() => {});
      else await cleanup;
    }
  }

  logSteps(program, steps, seen);
  // The run's one closing line: how it ended, the accounts it saved (and how many were new), how
  // many changes it found, and how many awards came and went.
  const end = (result, changes, awards = {}) => {
    logEvent('run.end', { program: program.id, result, ms: Date.now() - startedMs, changes: changes.length,
      saved: updates.size, created: createdKeys(updates).length, ...awards });
    flushLog().catch(() => {});
  };
  if (steps[0]?.reason === 'not-selected' && !previous) {
    end('not-selected', []);
    return { result: 'not-selected', steps, changes: [] };
  }
  const { result, blocker } = runResult(steps, timedOut);
  const timeout = steps.find(({ reason }) => reason === 'timeout');
  // A follow-up of a read made elsewhere: that read set the status (a failed extra page must not
  // turn it into a sign-in prompt), and nothing here is worth a notification of its own.
  const updateStatus = followOnly ? Promise.resolve() : updateAuto(program.id, {
    lastAttemptAt: startedAt,
    lastResult: result,
    ...(result === 'login-needed' && { signedInAccounts: [] }),
    lastBlockedPage: blocker?.page ?? null,
    lastTimeout: timeout ? { page: timeout.page, diagnostics: timeout.diagnostics } : null,
    ...(steps[0]?.ok && { lastSuccessAt: new Date().toISOString() }),
  }, Infinity, { ifPresent: previous !== undefined });
  // Report the timeout even if a storage operation from the capture is still settling.
  if (timedOut) updateStatus.catch(() => {});
  else await updateStatus;
  const settings = await loadSettings();
  if (source !== 'one-click' && !followOnly && canSyncProgram(settings, program.id)) {
    if (timedOut) notifyCaptureTimeout(program);
    if (blocker && previous?.lastBlockedPage !== blocker.page) notifyDialogBlock(program, blocker);
  }
  const { changes, added, removed } = runChanges(updates, todayISO(), settings);
  end(result, changes, program.tracksAwards !== false && updates.size ? { added, removed } : {});
  // accounts: the keys this run saved, so a caller waiting for one account (or another one) can tell
  // if it got it; created: those new to AwardOwl.
  // handedBack: switching to the read's tab closed the popup, and the user is back on their tab.
  return { result, steps, changes, accounts: [...updates.keys()], created: createdKeys(updates), handedBack };
}

// Some sites load account data only in a visible tab. For a run the user asked for (one-click, a
// card's refresh, the read right after a sign-in) such a program is read in a foreground tab, and the
// user's tab is brought back after. A program that needs it for one page only (page.foreground:
// Delta's certificates) is read in front while a stored account of it still wants that page (its
// parts not all turned off, lib/sections.js), or none is stored yet.
async function readsInFront(program, source) {
  if (source !== 'one-click' && source !== 'login-resume') return false;
  if (program.foregroundRead) return true;
  const pages = program.pages.filter((page) => page.foreground);
  if (!pages.length) return false;
  const accounts = Object.values((await loadState()).records || {}).filter((record) => record.program === program.id);
  return !accounts.length || pages.some((page) => accounts.some((record) => pageWanted(record, page.parts)));
}

// Foreground reads take turns, whichever run they belong to: each one brings the user's tab back
// before the next switches away from it. A read's time limit starts when its turn comes.
let foregroundTurn = Promise.resolve();
function inFrontTurn(read) {
  const turn = foregroundTurn.then(read, read);
  foregroundTurn = turn.catch(() => {});
  return turn;
}

// Reads in background tabs share BACKGROUND_SLOTS, whichever run they belong to: a refresh of every
// site would otherwise load them all at once, each a whole airline or hotel site, and the browser
// would slow down for its length. The others wait their turn, which starts their time limit (as
// for reads in front).
export const BACKGROUND_SLOTS = 3;
let backgroundReads = 0;
const backgroundQueue = [];
function inBackgroundTurn(read) {
  return new Promise((resolve, reject) => {
    const start = () => {
      backgroundReads += 1;
      read().then(resolve, reject).finally(() => {
        backgroundReads -= 1;
        backgroundQueue.shift()?.();
      });
    };
    if (backgroundReads < BACKGROUND_SLOTS) start();
    else backgroundQueue.push(start);
  });
}

// One run per program at a time: the button, the schedule and visits share an in-flight run.
const runs = new Map();
export const isRunning = (programId) => runs.has(programId);

// another: the user signed in to add another account (login-wait.js), so a read without a member
// number is not saved (capture). follow: read only these follow-up pages (a capture's `follow`, see
// programs.js followUp), for a read made elsewhere (Chase's sign-in tab): the program's status is
// that read's, and stays as it is.
export function readAccountPages(program, source, onPage, { another = false, follow = null } = {}) {
  const existing = runs.get(program.id);
  if (existing) {
    logEvent('run.join', { program: program.id, source, running: existing.source });
    if (onPage) {
      existing.onPage = onPage;
      if (existing.label) onPage(existing.label);
    }
    return existing.promise;
  }
  const run = { source, onPage, label: null, promise: null };
  runs.set(program.id, run);
  const read = (foreground) => () => readAccountPagesOnce(program, source, (label) => {
    run.label = label;
    run.onPage?.(label);
  }, another, follow, foreground);
  run.promise = readsInFront(program, source)
    .then((foreground) => (foreground ? inFrontTurn(read(true)) : inBackgroundTurn(read(false))))
    .finally(() => runs.delete(program.id));
  return run.promise;
}
