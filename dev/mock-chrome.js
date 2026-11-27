// Fake chrome.* APIs so the popup can be opened as a normal web page for UI work.
// It parses the synthetic fixtures with the real parser, so the preview also exercises it.
//   /dev/preview.html                 -> one saved Hyatt capture
//   /dev/preview.html?empty=1         -> nothing saved yet
//   /dev/preview.html?all=1           -> every site captured (the whole main page at once)
//   /dev/preview.html?auto=1          -> auto-capture and 7-day background refresh turned on
//   /dev/preview.html?perm=0          -> the hyatt.com permission is not granted yet
//   &grant=0                          -> ...and the user declines it
//   &revoked=chase                    -> the user took back that site's permission
//   &login=0                          -> one-click finds every site signed out
//   &united=0                         -> one-click finds United signed out
//   /dev/preview.html?paused=1        -> scheduled refresh found Hyatt signed out twice and paused
//   &notify=denied                    -> Chrome blocks AwardOwl's notifications
//   &os=win                           -> the system the notification steps are for (default mac)
//   &chaseread=fail                   -> "读取当前页" on Chase finds no balance
//   &here=1                           -> the popup is over the Chase tab a sign-in waits on
//   /dev/preview.html?unread=1        -> Hyatt read on its overview only (no award page yet)
//   /dev/preview.html?twohyatt=1      -> a second Hyatt account; the site is signed in as the first
//   &twochase=1 (with all=1)          -> a second Chase sign-in (one card shares an ending); Chase is signed in as it
//   &chasegone=1 (with all=1)         -> a Chase card (6004) is no longer on Chase's list
//   &addread=1                        -> 「登录另一个」 reads an account new to AwardOwl after 1.5 s, which is added
//   &lang=en / &lang=zh               -> the saved interface language (default: none, so the browser's)
//   &theme=light / &theme=dark        -> the popup's appearance (as if picked in settings)
//   &masked=1 / &masked=0             -> hide numbers on or off
//   /dev/preview.html?sites=hyatt,united -> only these sites captured (like all=1)
//   &asked=1                          -> the notification question already answered
//   /dev/import-preview.html          -> the backup restore page (takes the same parameters; ?empty=1 restores into nothing)
//   /dev/passport-preview.html        -> the passport; &history=1 makes up a year of history for every account

import { trackCapture } from '../src/lib/capture-changes.js';
import { runChanges } from '../src/lib/capture-policy.js';
import { formatLog } from '../src/lib/debug-log.js';
import { readBackup, restoredState, toBackup } from '../src/lib/backup.js';
import { withoutSpan } from '../src/lib/series.js';
import { loginAction } from '../src/lib/login-wait.js';
import { memberText } from '../src/lib/mask.js';
import { todayISO } from '../src/lib/dates.js';
import { sentences, t } from '../src/lib/i18n.js';
import { AEROPLAN } from '../src/lib/aeroplan.js';
import { ALASKA } from '../src/lib/alaska.js';
import { AMERICAN } from '../src/lib/american.js';
import { BILT } from '../src/lib/bilt.js';
import { CATHAY } from '../src/lib/cathay.js';
import { CHASE } from '../src/lib/chase.js';
import { DELTA } from '../src/lib/delta.js';
import { DISCOVER, discoverRewardsUrl } from '../src/lib/discover.js';
import { amex } from '../src/lib/amex.js';
import { parseHotelCredit } from '../src/lib/chase-benefits.js';
import { HILTON } from '../src/lib/hilton.js';
import { HYATT } from '../src/lib/hyatt.js';
import { IHG } from '../src/lib/ihg.js';
import { JAL } from '../src/lib/jal.js';
import { MARRIOTT } from '../src/lib/marriott.js';
import { ALL_ORIGINS, PROGRAMS, programFor, syncablePrograms } from '../src/lib/programs.js';
import { applyCapture, buildDashboard, normalizeSettings } from '../src/lib/store.js';
import { htmlElements, htmlToLines } from '../src/lib/text.js';
import { UNITED } from '../src/lib/united.js';

const params = new URLSearchParams(location.search);
const manifest = await (await fetch('../manifest.json')).json();
// The popup's own preferences, set before it loads (for screenshots: docs/images).
if (params.get('theme')) localStorage.setItem('theme', params.get('theme'));
if (params.get('masked')) localStorage.setItem('masked', params.get('masked') === '1' ? '1' : '0');
if (params.get('asked') === '1') localStorage.setItem('notifyPromptDone', '1');
const unitedOverview = await (await fetch('../test/fixtures/united-overview.html')).text();
const unitedBenefits = await (await fetch('../test/fixtures/united-benefits.html')).text();
const fixtures = {
  [HYATT.awardsUrl]: await (await fetch('../test/fixtures/hyatt-awards.html')).text(),
  [HYATT.activityUrl]: await (await fetch('../test/fixtures/hyatt-activity.html')).text(),
  [HYATT.overviewUrl]: await (await fetch('../test/fixtures/hyatt-overview.html')).text(),
  [BILT.profileUrl]: await (await fetch('../test/fixtures/bilt-profile.html')).text(),
  [BILT.walletUrl]: await (await fetch('../test/fixtures/bilt-wallet.html')).text(),
  [BILT.activityUrl]: await (await fetch('../test/fixtures/bilt-activity.html')).text(),
  [CHASE.selectorUrl]: await (await fetch('../test/fixtures/chase-account-selector.html')).text(),
  [DISCOVER.overviewUrl]: await (await fetch('../test/fixtures/discover-overview.html')).text(),
  [discoverRewardsUrl('AbC+dEf/123=')]: await (await fetch('../test/fixtures/discover-quarterly.html')).text(),
  // One award dated in the past, like Marriott's panel keeps showing after they expire.
  [MARRIOTT.overviewUrl]: (await (await fetch('../test/fixtures/marriott-overview.html')).text()).replace('Expires: Dec 2, 2026', 'Expires: Jul 4, 2026'),
  [HILTON.overviewUrl]: await (await fetch('../test/fixtures/hilton-overview.html')).text(),
  [IHG.overviewUrl]: await (await fetch('../test/fixtures/ihg-overview.html')).text(),
  [IHG.freeNightsUrl]: await (await fetch('../test/fixtures/ihg-wallet-empty.html')).text(),
  [IHG.progressUrl]: await (await fetch('../test/fixtures/ihg-earnings-summary.html')).text(),
  [UNITED.overviewUrl]: unitedOverview.replace('</main>', `${unitedBenefits}</main>`),
  [UNITED.travelBankUrl]: await (await fetch('../test/fixtures/united-travel-bank.html')).text(),
  [DELTA.certificatesUrl]: await (await fetch('../test/fixtures/delta-certificates.html')).text(),
  [DELTA.overviewUrl]: await (await fetch('../test/fixtures/delta-overview.html')).text(),
  [AMERICAN.overviewUrl]: await (await fetch('../test/fixtures/american-overview.html')).text(),
  [AMERICAN.travelCreditsUrl]: await (await fetch('../test/fixtures/american-travel-credits.html')).text(),
  [ALASKA.overviewUrl]: await (await fetch('../test/fixtures/alaska-overview.html')).text(),
  [ALASKA.walletUrl]: await (await fetch('../test/fixtures/alaska-wallet.html')).text(),
  [AEROPLAN.overviewUrl]: await (await fetch('../test/fixtures/aeroplan-overview.html')).text(),
  [AEROPLAN.activityUrl]: await (await fetch('../test/fixtures/aeroplan-activity.html')).text(),
  [AEROPLAN.eUpgradesUrl]: await (await fetch('../test/fixtures/aeroplan-eupgrades.html')).text(),
  [CATHAY.summaryUrl]: await (await fetch('../test/fixtures/cathay-summary.html')).text(),
  [JAL.statementUrl]: await (await fetch('../test/fixtures/jal-statement.html')).text(),
  [JAL.mileageUrl]: await (await fetch('../test/fixtures/jal-mileage.html')).text(),
  [amex.openUrl]: await (await fetch('../test/fixtures/amex-benefits.html')).text(),
};

let state = { records: {}, series: {}, settings: normalizeSettings() };

function captureFixture(url, capturedAt = new Date().toISOString(), overview) {
  const program = programFor(url);
  const html = fixtures[url] || '';
  const options = program.readOptions(url, state.settings);
  const snapshot = options.snapshotReadyText
    ? { textMatches: htmlToLines(html).join('\n').match(new RegExp(options.ready.text, 'gi')) || [] }
    : { html };
  if (options.snapshotList) {
    const { id, text } = options.snapshotList;
    const pattern = new RegExp(text, 'i');
    snapshot.sectionMatches = { [id]: [...htmlElements(html, /^<label\b/i)]
      .map(({ contents }) => htmlToLines(contents).join(' ').match(pattern)?.[0] ?? null) };
  }
  const parsed = program.parse({ ...snapshot, url, title: 'Account', capturedAt, today: todayISO(),
    overviewMember: overview?.account?.memberSuffix, overviewTier: overview?.account?.tier, settings: state.settings });
  if (!parsed.ok) return parsed;
  const recordsToSave = parsed.records || [parsed.record];
  const saves = recordsToSave.map((record) => {
    const { records, series, saved } = applyCapture(state.records, state.series, record, undefined);
    Object.assign(state, { records, series });
    return saved;
  });
  return { ...parsed, record: recordsToSave[0], saves };
}

if (params.get('empty') !== '1') {
  state.settings = normalizeSettings({ syncPrograms: ['hyatt'] });
  // unread=1: only the overview was read (as on a visit), so the award page never was.
  captureFixture(params.get('unread') === '1' ? HYATT.overviewUrl : HYATT.awardsUrl, new Date(Date.now() - 3 * 86400000).toISOString());
}
const onlySites = params.get('sites')?.split(',');
if (params.get('all') === '1' || onlySites) {
  const programs = onlySites ? PROGRAMS.filter((program) => onlySites.includes(program.id)) : PROGRAMS;
  if (onlySites) state.records = {};
  state.settings = normalizeSettings({ syncPrograms: programs.map((program) => program.id) });
  for (const program of programs) {
    let overview;
    for (const { url, shouldVisit } of program.pages) {
      if (shouldVisit && !shouldVisit(overview)) continue;
      const parsed = captureFixture(url, undefined, overview);
      if (parsed?.ok && !overview) overview = parsed.record;
    }
  }
}

const grantedOrigins = new Set(params.get('perm') === '0' ? [] : ALL_ORIGINS);
const revoked = new Set(params.get('revoked') ? [params.get('revoked')] : []);
for (const program of PROGRAMS.filter((p) => revoked.has(p.id))) for (const origin of program.origins) grantedOrigins.delete(origin);
let auto = params.get('auto') === '1' ? { hyatt: { lastAttemptAt: new Date(Date.now() - 86400000).toISOString(), lastResult: 'ok' } } : {};
if (params.get('auto') === '1') state.settings = normalizeSettings({ ...state.settings, autoCapture: true, syncPrograms: ['hyatt'] });
// signedout=1: the last read of Hyatt found it signed out.
if (params.get('signedout') === '1') {
  auto = { hyatt: { lastAttemptAt: new Date(Date.now() - 3600000).toISOString(), lastResult: 'login-needed' } };
}

// twohyatt=1: a second Hyatt account, while the site is signed in as the first.
if (params.get('twohyatt') === '1') {
  const first = Object.values(state.records).find((r) => r.program === 'hyatt');
  const key = 'hyatt:4321Z';
  state.records[key] = { ...first, accountKey: key, account: { ...first.account, memberSuffix: '4321Z', memberNumber: '98764321Z' }, points: { ...first.points, balance: 8200 } };
  auto = { ...auto, hyatt: { ...auto.hyatt, lastResult: 'ok', signedInAccounts: [first.accountKey] } };
}

if (params.get('twochase') === '1') {
  const cards = Object.values(state.records).filter((r) => r.program === 'chase');
  const group = new Date(Date.now() - 3600000).toISOString();
  const second = cards.map((card, i) => {
    const ending = i === 0 ? card.account.memberSuffix : ['7777', '8888', '9999'][i % 3];
    const key = i === 0 ? `chase:${ending}-2` : `chase:${ending}`;
    return { ...card, accountKey: key, account: { ...card.account, memberSuffix: ending }, chaseGroupAt: group, points: { ...card.points, balance: 4000 + i * 1000 } };
  });
  for (const card of second) state.records[card.accountKey] = card;
  auto = { ...auto, chase: { lastResult: 'ok', signedInAccounts: second.map((card) => card.accountKey) } };
}

if (params.get('chasegone') === '1' && state.records['chase:6004']) {
  const old = new Date(Date.now() - 50 * 86400000).toISOString();
  state.records['chase:6004'] = { ...state.records['chase:6004'], capturedAt: old, chaseMissingSince: new Date(Date.now() - 86400000).toISOString() };
}

// history=1: a year of made-up reads before the real ones, for the passport. Progress counts start
// again with the year; Hyatt's points have a 0 read wrong once, to delete.
if (params.get('history') === '1') {
  const at = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString();
  const thisYear = new Date().getFullYear();
  for (const [key, account] of Object.entries(state.series)) {
    for (const [metric, spans] of Object.entries(account)) {
      const latest = spans.at(-1);
      if (metric === 'tier') {
        account.tier = [{ v: latest.v, from: at(420), to: at(200) }, ...spans];
        continue;
      }
      const made = Array.from({ length: 8 }, (_, i) => {
        const yearly = latest.year != null;
        const share = yearly ? (i < 4 ? 0.5 + i * 0.15 : (i - 3) * 0.2) : 0.3 + i * 0.1;
        return { v: Math.round(latest.v * share * 100) / 100, ...(yearly && { year: i < 4 ? thisYear - 1 : thisYear }),
          from: at(360 - i * 45), to: at(350 - i * 45) };
      });
      if (key.startsWith('hyatt:') && metric === 'points') made.splice(6, 0, { v: 0, from: at(95), to: at(95) });
      account[metric] = [...made, ...spans];
    }
  }
}

// The Sapphire Preferred's hotel credit, as a Chase run reads it on chase.com (chase-benefits.js).
if (params.get('hotel') === '1' && state.records['chase:2468']) {
  const credit = parseHotelCredit(await (await fetch('../test/fixtures/chase-benefits.html')).text(), new Date().toISOString());
  state.records['chase:2468'] = { ...state.records['chase:2468'], credits: { ...state.records['chase:2468'].credits, chaseHotelCredit: credit } };
}

const dashboard = () => ({
  ...buildDashboard(state.records, state.settings, todayISO()),
  auto,
  grantedPrograms: PROGRAMS.filter((program) => program.origins.every((origin) => grantedOrigins.has(origin))).map((program) => program.id),
  revokedPrograms: [...revoked].filter((id) => !PROGRAMS.find((p) => p.id === id).origins.every((origin) => grantedOrigins.has(origin))),
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// What login-wait.js does once the user has signed in to another account: the read adds it (here a
// copy of the program's first account with another member number) and the result box says so.
async function addAnotherAccount(program) {
  const first = Object.values(state.records).find((r) => r.program === program.id);
  if (!first) return;
  const suffix = `${Math.floor(1000 + Math.random() * 9000)}`;
  const key = `${program.id}:${suffix}`;
  const capturedAt = new Date().toISOString();
  state.records[key] = { ...first, accountKey: key, account: { ...first.account, memberSuffix: suffix, memberNumber: undefined }, capturedAt, pointsCapturedAt: capturedAt,
    points: { ...first.points, balance: 1234 } };
  auto = { ...auto, [program.id]: { ...auto[program.id], lastResult: 'ok', signedInAccounts: [key] } };
  const changes = [t('已添加账户 {who}', { who: memberText(suffix) }), t('读到{label}余额 {n}', { label: t('积分'), n: '1,234' })];
  const { [program.id]: _, ...waits } = session.loginWaits || {};
  await sessionSet({ loginWaits: Object.keys(waits).length ? waits : undefined,
    lastOneClick: { ok: true, finishedAt: capturedAt, latestProgramId: program.id, resumedLogin: program.name, resumedProgramId: program.id,
      results: [{ programId: program.id, programName: program.name, ok: true, result: 'ok', steps: [], changes, text: `${program.name}：${changes.join(' · ')}` }] } });
}

function step(page, parsed) {
  const r = parsed.record;
  return {
    page,
    ok: parsed.ok,
    error: parsed.error || null,
    warnings: r?.warnings || [],
  };
}

// Mirrors background.js: one summary line per program.
async function programResult(program, onPage) {
  const base = { programId: program.id, programName: program.name };
  if (params.get('login') === '0' || params.get(program.id) === '0') {
    return {
      ...base, ok: false, skipped: true, result: 'login-needed', steps: [],
      text: t('{name}：没登录，已跳过。登录 {site} 后再点刷新。', { name: program.name, site: program.site }),
      action: loginAction(program, t('登录 {site}', { site: program.site })),
    };
  }
  const updates = new Map();
  const steps = [];
  let overview;
  for (const { page, url, label, shouldVisit } of program.pages) {
    if (shouldVisit && !shouldVisit(overview)) continue;
    await onPage(label);
    const result = captureFixture(url, undefined, overview);
    if (!steps.length) overview = result.record;
    for (const saved of result.saves || []) trackCapture(updates, saved);
    steps.push(step(page, result));
  }
  const { changes } = runChanges(updates, todayISO(), state.settings);
  const text = t('{name}：{text}', { name: program.name, text: changes.join(' · ') || t('本次无变化') });
  return { ...base, ok: true, result: 'ok', steps, text, changes };
}

// chrome.storage.session with change events, enough for the popup's progress display.
const session = {};
const sessionListeners = [];
async function sessionSet(items) {
  const changes = {};
  for (const [k, v] of Object.entries(items)) {
    changes[k] = { oldValue: session[k], newValue: v };
    session[k] = v;
  }
  for (const fn of sessionListeners) fn(changes, 'session');
}

const handlers = {
  dashboard: () => ({ ok: true, dashboard: dashboard() }),
  armOneClick: () => ({ ok: true }),
  armLogin: () => ({ ok: true }),
  disarm: () => ({ ok: true }),
  oneClick: async ({ programIds }) => {
    const programs = syncablePrograms(state.settings).filter((program) => !programIds?.length || programIds.includes(program.id));
    if (!programs.length) return { ok: false, results: [], message: t('请先选择要同步的项目。') };
    const total = programs.length;
    const statuses = new Map(programs.map((program) => [program.id, { text: t('{name}：准备抓取', { name: program.name }) }]));
    const reportProgress = () => {
      const sites = [...statuses.values()];
      return sessionSet({ progress: {
        running: true, total, done: sites.filter((site) => site.done).length,
        details: sites.map((site) => site.text), warn: sites.some((site) => site.warn),
      } });
    };
    const results = await Promise.all(programs.map(async (program) => {
      const result = await programResult(program, async (label) => {
        statuses.set(program.id, { text: t('{name}：正在读 {page}', { name: program.name, page: label }) });
        await reportProgress();
        await sleep(700);
      });
      statuses.set(program.id, { text: result.text, done: true, warn: !result.ok });
      await reportProgress();
      return result;
    }));
    await sessionSet({ progress: { running: false, done: total, total } });
    const now = new Date().toISOString();
    auto = { ...auto, ...Object.fromEntries(results.map((r) => [r.programId, { lastAttemptAt: now, lastResult: r.result }])) };
    const finished = { ok: results.some((r) => r.ok), results, message: results.map((r) => r.text).join('\n'), finishedAt: now };
    await sessionSet({ lastOneClick: finished });
    return { ...finished, dashboard: dashboard() };
  },
  saveSettings: (msg) => {
    state.settings = normalizeSettings({ ...state.settings, ...msg.settings });
    return { ok: true, settings: state.settings };
  },
  setSyncPrograms: ({ programIds }) => {
    state.settings = normalizeSettings({ ...state.settings, syncPrograms: programIds });
    return { ok: true, dashboard: dashboard() };
  },
  setSyncProgram: ({ programId, enabled }) => {
    const ids = new Set(state.settings.syncPrograms);
    if (enabled) ids.add(programId);
    else ids.delete(programId);
    state.settings = normalizeSettings({ ...state.settings, syncPrograms: [...ids] });
    return { ok: true, dashboard: dashboard() };
  },
  // The preview has no worker, so its log only shows the header, two sample lines and two sample
  // page structures, one read and one not (?outlines=0: none kept).
  debugLog: () => {
    const sample = ['<main>', '  <section class="card-section">', '    <mds-list>', '      #shadow-root'].join('\n');
    const outlines = params.get('outlines') === '0' ? {} : {
      'chase:overview': { program: 'chase', page: 'overview', ok: false, reason: 'balance-unavailable', source: 'auto-visit',
        at: Date.now() - 3600000, visibility: 'hidden', readyState: 'complete', outline: sample },
      'delta:overview': { program: 'delta', page: 'overview', ok: true, source: 'one-click', at: Date.now() - 60000, visibility: 'visible',
        readyState: 'complete', outline: sample },
    };
    return { ok: true, count: 2, outlines: Object.keys(outlines).length, text: formatLog([
      { at: Date.now() - 60000, type: 'run.start', program: 'delta', source: 'one-click', foreground: true },
      { at: Date.now() - 5000, type: 'timeout', program: 'delta', page: 'overview', phase: 'loading', phaseMs: 48210, tab: 'loading' },
    ], { version: '0.2.0', chrome: '131', os: 'mac', programs: state.settings.syncPrograms }, outlines) };
  },
  clearDebugLog: () => ({ ok: true }),
  popupDiagnostic: (msg) => {
    console.log('[mock] diagnostic', msg.event, JSON.stringify(msg.fields));
    return { ok: true };
  },
  deleteAccounts: (msg) => {
    for (const key of msg.accountKeys) delete state.records[key];
    return { ok: true };
  },
  setSectionShown: (msg) => {
    const record = state.records[msg.accountKey];
    if (!record) return { ok: false };
    const hidden = new Set(record.hidden || []);
    if (msg.shown === true) hidden.delete(msg.section);
    else hidden.add(msg.section);
    record.hidden = hidden.size ? [...hidden].sort() : undefined;
    return { ok: true };
  },
  // The preview has no Chase tab to wait on: it only checks what the worker checks first.
  // Signing in again: the preview has no site tab, so a wait just shows until it is cancelled.
  startLogin: async ({ programId, currentPage, expect, another }) => {
    const program = PROGRAMS.find((p) => p.id === programId);
    if (!state.settings.syncPrograms.includes(programId)) return { ok: false, error: t('请先在「设置 › 网站」开启 {name}。', { name: program.name }) };
    if (!program.origins.every((origin) => grantedOrigins.has(origin))) return { ok: false, error: t('请授予读取 {site} 的权限。', { site: program.site }) };
    console.log('[mock] sign-in started', programId);
    if (programId !== CHASE.id) {
      const expecting = expect ? { expect, sawSignedOut: false } : another ? { another: true, from: auto[programId]?.signedInAccounts || [], sawSignedOut: false } : {};
      await sessionSet({ loginWaits: { ...session.loginWaits, [programId]: { status: 'waiting', tabId: 99, expiresAt: Date.now() + 600000, ...expecting } } });
      // addread=1: a sign-in to another account reads one new to AwardOwl after a moment.
      if (another && params.get('addread') === '1') setTimeout(() => addAnotherAccount(program), 1500);
    } else if (currentPage && params.get('chaseread') === 'fail') {
      await sleep(800);
      return { ok: false, error: sentences([t('Chase 积分页面还没显示可用积分。'), t('如果这一页明明显示了可用积分，请在「设置 › 诊断信息」复制调试日志发给开发者。')]) };
    } else {
      // "读取当前页" finishes the wait at once; otherwise Chase waits like the real one.
      await sessionSet({ chaseLogin: currentPage ? null : { status: 'waiting', tabId: 98, expiresAt: Date.now() + 600000,
        ...(expect && { expect, sawSignedOut: false }), ...(!expect && another && { another: true, from: auto.chase?.signedInAccounts || [], sawSignedOut: false }) } });
    }
    return { ok: true };
  },
  cancelLogins: async () => {
    await sessionSet({ loginWaits: undefined });
    return { ok: true };
  },
  cancelChaseLogin: () => ({ ok: true }),
  loginReadNow: async () => {
    await sessionSet({ loginWaits: undefined });
    return { ok: true };
  },
  testNotification: () => {
    console.log('[mock] test notification');
    return { ok: true, level: params.get('notify') === 'denied' ? 'denied' : 'granted', os: params.get('os') || 'mac' };
  },
  clearAll: () => {
    state = { records: {}, series: {}, settings: normalizeSettings() };
    return { ok: true };
  },
  // The text the extension would download, kept on window.__export for checking.
  exportBackup: (msg) => {
    window.__export = toBackup({ ...state, notified: {}, popup: msg.popup });
    console.log('[mock] export backup');
    return { ok: true };
  },
  // dev/passport-preview.html.
  passportData: () => ({ ok: true, records: state.records, series: state.series, today: todayISO() }),
  deleteSpan: (msg) => {
    state.series = { ...state.series, [msg.accountKey]: withoutSpan(state.series[msg.accountKey], msg.metric, msg.from) };
    return { ok: true };
  },
  // dev/import-preview.html: restoring a backup into this mock's state.
  importData: (msg) => {
    const read = readBackup(msg.text);
    if (!read.ok) return read;
    const restored = restoredState({ ...state, notified: {} }, read.backup);
    const { mode, added, updated, kept } = restored;
    const summary = { ok: true, mode, added, updated, kept, accounts: Object.keys(read.backup.records).length,
      localAccounts: Object.keys(state.records).length, exportedAt: read.backup.exportedAt };
    if (msg.preview) return summary;
    Object.assign(state, { records: restored.records, series: restored.series });
    return { ...summary, ...(mode === 'replace' && { popup: restored.popup, language: restored.language }) };
  },
};

// chrome.storage.local holds only the interface language here (lib/i18n.js).
const local = params.get('lang') ? { language: params.get('lang') } : {};

globalThis.chrome = {
  // getURL: a page of the extension; no favicons here (views/brand.js shows the initials).
  runtime: { sendMessage: async (msg) => handlers[msg.type](msg), getManifest: () => manifest,
    getURL: (path) => (path.includes('_favicon') ? null : `/${path}`) },
  i18n: { getUILanguage: () => navigator.language },
  storage: {
    local: {
      get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in local).map((k) => [k, local[k]])),
      set: async (items) => {
        const changes = Object.fromEntries(Object.entries(items).map(([k, v]) => [k, { oldValue: local[k], newValue: v }]));
        Object.assign(local, items);
        for (const fn of sessionListeners) fn(changes, 'local');
      },
    },
    session: {
      get: async (keys) => Object.fromEntries([].concat(keys).map((k) => [k, session[k]])),
      set: sessionSet,
      remove: async (keys) => { for (const k of [].concat(keys)) delete session[k]; },
    },
    onChanged: { addListener: (fn) => sessionListeners.push(fn) },
  },
  permissions: {
    request: async ({ origins }) => {
      if (params.get('grant') === '0') return false;
      for (const origin of origins) grantedOrigins.add(origin);
      return true;
    },
    contains: async ({ origins }) => origins.every((origin) => grantedOrigins.has(origin)),
    remove: async ({ origins }) => {
      for (const origin of origins) grantedOrigins.delete(origin);
      return true;
    },
  },
  tabs: {
    // ?here=1: the popup sits over the tab a sign-in waits on (the mock waits use tabs 98 and 99).
    query: async () => [{ id: params.get('here') === '1' ? 98 : 1 }],
    update: async (id, props) => console.log('[mock] tabs.update', id, props),
    create: async (props) => { window.__opened = props.url; console.log('[mock] tabs.create', props); },
  },
  // What a save would write: the file's name and its text, read back from the blob.
  downloads: {
    download: async (options) => {
      window.__downloaded = { ...options, text: await (await fetch(options.url)).text() };
      console.log('[mock] downloads.download', options.filename);
      return 1;
    },
  },
};
