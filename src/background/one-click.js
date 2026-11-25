// One-click capture from the popup: every synced site, or only the sites given (a card's own
// "重新抓取" reads just its site). The toolbar's run of every site (skipFresh) passes over a site
// read in full a moment ago (lib/schedule.js freshRead).
// The first click asks for the host permission. On some platforms that prompt closes the
// popup, so the popup "arms" the run before asking, and granting the permission starts it here.

import { freshSummary, oneClickTitle, programSummary } from '../lib/capture-policy.js';
import { canSyncProgram, selectedPrograms, syncablePrograms } from '../lib/programs.js';
import { freshRead } from '../lib/schedule.js';
import { readAccountPages } from './capture.js';
import { logEvent } from './debug.js';
import { notifyOneClick } from './notify.js';
import { dashboardData, hasHostPermission, loadSettings, loadState, setProgress } from './state.js';
import { closeOrphanTabs } from './tabs.js';
import { t } from '../lib/i18n.js';

const ARM_KEY = 'oneClickArmedAt';
const ARM_FOR_MS = 2 * 60 * 1000;

// Tabs left by a worker that was stopped mid-run, and its progress, are cleared before a new run.
// `reset` tells a popup that showed that run's progress that no result is coming.
const recovered = closeOrphanTabs()
  .then((orphanTabs) => {
    logEvent('worker.start', { orphanTabs });
    return setProgress({ running: false, reset: true });
  })
  .catch(() => {});

export async function armOneClick(programIds, { skipFresh = false } = {}) {
  const programs = selectedPrograms({ syncPrograms: programIds });
  if (!programs.length) return { ok: false };
  await chrome.storage.session.set({ [ARM_KEY]: { at: Date.now(), programIds: programs.map((program) => program.id), skipFresh } });
  return { ok: true };
}

export const disarmOneClick = () => chrome.storage.session.remove(ARM_KEY);

async function popupIsOpen() {
  try {
    return (await chrome.runtime.getContexts({ contextTypes: ['POPUP'] })).length > 0;
  } catch {
    return false;
  }
}

const userTab = () => chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => tab ?? null, () => null);

// A read in front (Bilt, Delta) switches tabs, which closes the popup the run was started from.
// Once the user is back on the tab they started on, in a Chrome window still in front, the popup
// opens again and shows the result there instead of a notification. Not when they moved on to
// another tab or app, or on a Chrome without action.openPopup (before 127): then the notification.
async function reopenPopup(startTab) {
  const outcome = await (async () => {
    if (!chrome.action?.openPopup) return 'unsupported';
    if (!startTab || (await userTab())?.id !== startTab.id) return 'moved-on';
    const window = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
    if (!window?.focused) return 'unfocused';
    try {
      await chrome.action.openPopup({ windowId: window.id });
    } catch {
      return 'failed';
    }
    // The popup's page registers a moment after it opens.
    for (let i = 0; i < 8; i += 1) {
      if (await popupIsOpen()) return 'ok';
      await new Promise((resolve) => setTimeout(resolve, 125));
    }
    return 'failed';
  })();
  logEvent('popup.reopen', { ok: outcome === 'ok', reason: outcome === 'ok' ? undefined : outcome });
  return outcome === 'ok';
}

// The permission event and popup can both request the same one-click run. One run at a time: a
// request while one is going gets that run's result.
// skipFresh: the run of every site from the toolbar, which leaves out sites read in full a moment ago.
let oneClickRun = null;
export function oneClick(programIds, { skipFresh = false } = {}) {
  if (oneClickRun) logEvent('capture.dispatch', { programs: programIds, reason: 'joined' });
  oneClickRun ??= runOneClick(programIds, skipFresh).finally(() => { oneClickRun = null; });
  return oneClickRun;
}

const scoped = (programs, programIds) =>
  (programIds?.length ? programs.filter((program) => programIds.includes(program.id)) : programs);

// The sites of a run of every site that were read in full a moment ago: { programId: summary }.
async function freshSites(programs, skipFresh) {
  if (!skipFresh) return new Map();
  const { records, auto } = await loadState();
  const now = Date.now();
  return new Map(programs.flatMap((program) => {
    const fresh = freshRead({ records, auto: auto[program.id], program: program.id, now });
    return fresh ? [[program.id, freshSummary(program, fresh.at, now)]] : [];
  }));
}

async function runOneClick(programIds, skipFresh) {
  await disarmOneClick();
  const wanted = scoped(syncablePrograms(await loadSettings()), programIds);
  const ids = wanted.map((program) => program.id);
  if (!wanted.length) {
    logEvent('capture.dispatch', { programs: ids, reason: 'no-selection' });
    return { ok: false, result: 'no-selection', results: [], message: t('请先选择要同步的项目。') };
  }
  if (!(await hasHostPermission(wanted.flatMap((program) => program.origins)))) {
    logEvent('capture.dispatch', { programs: ids, reason: 'no-permission' });
    return { ok: false, result: 'no-permission', results: [], message: t('请授予所选项目的网站读取权限。') };
  }
  await recovered;
  const fresh = await freshSites(wanted, skipFresh);
  if (fresh.size) logEvent('capture.dispatch', { programs: [...fresh.keys()], reason: 'fresh' });
  const programs = wanted.filter((program) => !fresh.has(program.id));
  // Started from the popup (not after a permission prompt closed it), and on which tab.
  const [fromPopup, startTab] = await Promise.all([popupIsOpen(), userTab()]);
  // A click in the popup has its own line (capture.click) and each site its run.start: a start is
  // worth a line only when no click led to it (the permission prompt it waited on closed the popup).
  if (!fromPopup) logEvent('capture.dispatch', { programs: ids, reason: 'start' });
  let handedBack = false; // a read in front closed the popup and brought the user back
  const total = programs.length;
  const statuses = new Map(programs.map((program) => [program.id, { text: t('{name}：准备抓取', { name: program.name }) }]));
  let progressWrites = Promise.resolve();
  function reportProgress() {
    const sites = [...statuses.values()];
    const progress = {
      running: true,
      total,
      done: sites.filter((site) => site.done).length,
      details: sites.map((site) => site.text),
      warn: sites.some((site) => site.warn),
    };
    progressWrites = progressWrites.then(() => setProgress(progress));
  }

  let results = [];
  if (programs.length) try {
    results = await Promise.all(programs.map(async (program) => {
      const onPage = (label) => {
        statuses.set(program.id, { text: t('{name}：正在读 {page}', { name: program.name, page: label }) });
        reportProgress();
      };
      // Sites read in front take turns (readAccountPages queues them, with any other run's).
      const res = await readAccountPages(program, 'one-click', onPage).catch((err) => ({
        result: 'failed',
        steps: [{ page: 'error', ok: false, error: err?.message || String(err) }],
        changes: [],
      }));
      if (res.handedBack) handedBack = true;
      const result = programSummary(program, res);
      statuses.set(program.id, { text: result.text, done: true, warn: !result.ok || ['timeout', 'blocked-by-dialog'].includes(result.result) });
      reportProgress();
      return result;
    }));
  } finally {
    await progressWrites;
    await setProgress({ running: false, done: total, total });
  }
  // In the order of the sites, those passed over with the rest.
  results = wanted.map((program) => fresh.get(program.id) ?? results.find((r) => r.programId === program.id));
  const message = results.map((r) => r.text).join('\n');
  const finished = { ok: results.some((r) => r.ok), results, message, finishedAt: new Date().toISOString() };
  // Kept for a popup opened after the run (e.g. the permission prompt closed the one that started it).
  await chrome.storage.session.set({ lastOneClick: finished }).catch(() => {});
  const dashboard = await dashboardData();
  if (!(await popupIsOpen()) && !(fromPopup && handedBack && await reopenPopup(startTab))) {
    const visible = results.filter((item) => !item.fresh && canSyncProgram(dashboard.settings, item.programId));
    if (visible.length) notifyOneClick(oneClickTitle(visible), visible.map((item) => item.text).join('\n'));
  }
  return { ...finished, dashboard };
}

export async function onPermissionsAdded(added) {
  if (!added.origins?.length) return;
  const { [ARM_KEY]: armed } = await chrome.storage.session.get(ARM_KEY);
  if (!armed?.at || !Array.isArray(armed.programIds) || Date.now() - armed.at >= ARM_FOR_MS) return;
  // Every site the popup armed must still be synced.
  const programs = scoped(syncablePrograms(await loadSettings()), armed.programIds);
  if (programs.length !== armed.programIds.length) return;
  const origins = programs.flatMap((program) => program.origins);
  if (added.origins.some((origin) => origins.includes(origin)) && await hasHostPermission(origins)) {
    oneClick(armed.programIds, { skipFresh: armed.skipFresh === true }).catch(() => {});
  }
}
