// What the popup asks the background to do: capture, save settings, grant permissions, back up.
// Each one updates `ui` and re-renders. Feedback goes through report (ui.js): under the settings
// group when a scope is given, else in the main page's status box.

import { CHASE } from '../lib/chase.js';
import { PROGRAMS, programById, syncablePrograms } from '../lib/programs.js';
import { askablePrograms, programsWithoutPermission, requestHostPermission, revokedPrograms, revokedStatus, siteNames } from './permissions.js';
import { refresh, render, report, savedOrder, savedTheme, send, showError, ui, writePref } from './ui.js';
import { t } from '../lib/i18n.js';

// programIds: only these sites (a card's own "重新抓取"); none for every synced site. Returns the
// run's result, or nothing when it did not run. A site whose permission the user took back is
// left out and named in the result, with 重新授权. A run of every site passes over the sites read in
// full a moment ago (lib/schedule.js freshRead); a card's own button always reads.
export async function oneClick(programIds = null, entry = programIds ? 'account' : 'toolbar') {
  const wanted = syncablePrograms(ui.dashboard?.settings).filter((program) => !programIds || programIds.includes(program.id));
  if (!wanted.length || ui.busy || ui.savingPrograms) return;
  const revoked = revokedPrograms(wanted);
  const programs = wanted.filter((program) => !revoked.includes(program));
  send({ type: 'popupDiagnostic', event: 'capture.click', fields: { entry, scope: programIds ? 'selected' : 'all',
    requested: programIds ?? wanted.map((program) => program.id), eligible: programs.map((program) => program.id) } }).catch(() => {});
  if (!programs.length) {
    ui.status = revokedStatus(revoked);
    render();
    return;
  }
  const ids = programs.map((program) => program.id);
  ui.busy = true;
  ui.ownRun = true;
  ui.runPrograms = ids;
  render();
  try {
    const missing = askablePrograms(programs);
    if (missing.length) {
      // Arm the run before the prompt, which can close the popup.
      send({ type: 'armOneClick', programIds: ids, skipFresh: !programIds }).catch(() => {});
      if (!(await requestHostPermission(missing))) {
        await send({ type: 'disarm', deniedCapture: missing.map((program) => program.id) });
        ui.status = { kind: 'error', text: t('请授予读取 {sites} 的权限再抓取。', { sites: siteNames(missing) }) };
        return;
      }
    }
    ui.status = { kind: 'ok', text: t('抓取中…'), details: [t('正在打开后台标签页')], progress: 0 };
    render();
    const res = await send({ type: 'oneClick', ...((programIds || revoked.length) && { programIds: ids }), skipFresh: !programIds });
    if (res?.dashboard) ui.dashboard = res.dashboard;
    ui.status = { captureResult: res || {}, ...(revoked.length && { revoked: revoked.map((program) => program.id) }) };
    ui.statusOpen = {};
    return res;
  } catch (err) {
    showError(err);
  } finally {
    ui.busy = false;
    ui.ownRun = false;
    ui.runPrograms = null;
    render();
  }
}

// Sign in again, then read: opens the program's site and reads it once the user has signed in.
// A permission taken back in settings is asked for again in this click; the request must be the
// first thing awaited, while the click still counts as the user's. If the prompt closes the popup,
// the worker starts the sign-in itself once the permission is granted.
// expect: a card's own account key, to wait until the site is signed in as that one; another: to
// wait for another account than the one signed in now, which the read adds (login-wait.js).
export async function startLogin(programId, currentPage = false, expect = null, another = false) {
  const program = programById(programId);
  if (!program) return;
  if (revokedPrograms([program]).length) {
    ui.status = revokedStatus([program]);
    render();
    return;
  }
  const missing = programsWithoutPermission([program]);
  try {
    if (missing.length) {
      send({ type: 'armLogin', programId, currentPage, expect, another }).catch(() => {});
      if (!(await requestHostPermission(missing).catch(() => false))) {
        send({ type: 'disarm' }).catch(() => {});
        throw new Error(t('需要读取 {sites} 的权限才能继续读取 {what}。', { sites: siteNames(missing), what: program.id === CHASE.id ? t('Chase 积分') : program.name }));
      }
    }
    // Reading the page in front can take a while (up to a minute): say so, with the time so far,
    // until it answers.
    if (currentPage) {
      const startedAt = Date.now();
      const show = () => {
        const seconds = Math.round((Date.now() - startedAt) / 1000);
        ui.status = { kind: 'ok', text: `${t('正在读取当前页…')}${seconds ? t('（{n} 秒，最多约 1 分钟）', { n: seconds }) : ''}`, reading: true };
        render();
      };
      show();
      ticking = setInterval(() => (ui.status?.reading ? show() : clearInterval(ticking)), 1000);
    }
    const res = await send({ type: 'startLogin', programId, currentPage, expect, another });
    if (!res?.ok) throw new Error(res?.error || t('无法打开 {site}。', { site: program.site }));
    // Done: the result box shows the read (the worker saves it as the last result).
    if (ui.status?.reading) ui.status = null;
  } catch (err) {
    showError(err);
  }
  clearInterval(ticking);
  if (missing.length) await refresh().catch(() => {});
  render();
}
let ticking = null;
export const startChaseLogin = (currentPage = false, expect = null, another = false) => startLogin(CHASE.id, currentPage, expect, another);

// The popup is redrawn whole after a change. Redrawn while a switch's knob is still sliding
// (0.2 s in popup.css), the new switch would appear at the end at once, a visible jump: so a
// change waits that long before the redraw.
const SWITCH_MS = 220;
const switchSettled = () => new Promise((resolve) => setTimeout(resolve, SWITCH_MS));

// scope: the settings group to report in (see report in ui.js); none on the main page.
// While one is saved the switches take no other change (programs.js), with no redraw meanwhile.
export async function setSyncProgram(programId, enabled, scope = null) {
  if (ui.savingPrograms) {
    render(); // puts the switch just flipped back to what is saved
    return;
  }
  ui.savingPrograms = true;
  const settled = switchSettled();
  try {
    const res = await send({ type: 'setSyncProgram', programId, enabled });
    if (!res?.ok) throw new Error(res?.error || t('无法保存同步项目。'));
    ui.dashboard = res.dashboard;
  } catch (err) {
    showError(err, scope);
  } finally {
    await settled;
    ui.savingPrograms = false;
    render();
    document.getElementById(`sync-${programId}`)?.focus();
  }
}

// All sites on, or all off, in one save.
export async function setAllPrograms(enabled, scope = null) {
  if (ui.savingPrograms) return;
  ui.savingPrograms = true;
  try {
    const res = await send({ type: 'setSyncPrograms', programIds: enabled ? PROGRAMS.map((program) => program.id) : [] });
    if (!res?.ok) throw new Error(res?.error || t('无法保存同步项目。'));
    ui.dashboard = res.dashboard;
  } catch (err) {
    showError(err, scope);
  } finally {
    ui.savingPrograms = false;
    render();
  }
}

// Saves a change to the reminder and refresh settings. Turning refresh on visit on asks for the
// sites' permission, which needs the user's click, so the request is the first thing awaited.
const turnsAutoOn = (current, patch) => patch.autoCapture === true && current.autoCapture !== true;

// Only the changed settings are sent, so two changes in quick succession don't undo each other.
export async function saveSettings(patch, scope = null) {
  const settled = switchSettled();
  const current = ui.dashboard?.settings || {};
  const saving = send({ type: 'saveSettings', settings: patch }).catch((err) => ({ ok: false, error: err?.message || String(err) }));
  const missing = askablePrograms(syncablePrograms(current));
  let granted = true;
  // Only switching an automatic refresh on asks for the permission, not every other change.
  if (turnsAutoOn(current, patch) && missing.length) {
    send({ type: 'disarm' }).catch(() => {});
    granted = await requestHostPermission(missing).catch(() => false);
  }
  const res = await saving;
  if (!res?.ok) report('error', res?.error || t('保存失败。'), scope);
  else if (!granted) report('warn', t('自动刷新需要读取 {sites} 的权限。', { sites: siteNames(missing) }), scope);
  await settled;
  await refresh();
  return Boolean(res?.ok);
}

// 重新授权并抓取: the one way a taken-back permission is asked for again, then those sites are read.
export async function regrant(programIds) {
  const programs = programIds.map(programById).filter(Boolean);
  send({ type: 'disarm' }).catch(() => {});
  const granted = await requestHostPermission(programs).catch(() => false);
  ui.status = granted ? null : { kind: 'error', text: t('没有授权。') };
  await refresh();
  if (granted) await oneClick(programIds, 'regrant');
}

export async function grantPermission(programs) {
  send({ type: 'disarm' }).catch(() => {});
  const granted = await requestHostPermission(programs).catch(() => false);
  if (!granted) ui.status = { kind: 'error', text: t('没有授权。') };
  await refresh();
}

// The buttons below run straight from a click: any failure is reported where it was clicked,
// and the popup is redrawn either way.
async function attempt(scope, task) {
  try {
    await task();
  } catch (err) {
    showError(err, scope);
  }
  await refresh().catch(() => render());
}

export async function revokePermissions(origins, names, scope = null) {
  if (!confirm(t('收回 {names}的读取权限？\n之后抓取和自动刷新都要重新授权。', { names }))) return;
  await attempt(scope, async () => {
    if (!(await chrome.permissions.remove({ origins }))) throw new Error(t('没能收回权限。'));
    report('ok', t('已收回 {names}的权限。', { names }), scope);
  });
}

// The backup (lib/backup.js) carries the popup's own preferences too, which only the popup can read.
export const exportBackup = (scope = null) => attempt(scope, async () => {
  const res = await send({ type: 'exportBackup', popup: { accountOrder: savedOrder(), theme: savedTheme() } });
  if (!res?.ok) throw new Error(res?.error || t('导出失败。'));
});

export async function clearAll(scope = null) {
  if (!confirm(t('清空这个插件保存的所有数据？'))) return;
  await attempt(scope, async () => {
    const res = await send({ type: 'clearAll' });
    if (!res?.ok) throw new Error(res?.error || t('清空失败。'));
    // The cards' order is kept by the popup itself, as account keys (member endings): gone too.
    writePref('accountOrder', '[]');
    writePref('sectionsHint', '');
    report('ok', t('已清空。'), scope);
  });
}

// The passport (passport.js): charts want more room than the popup has.
export const openPassport = () => chrome.tabs.create({ url: chrome.runtime.getURL('src/popup/passport.html') });

// Restoring a backup takes a tab of its own: a file chooser opened from the popup closes it.
export const openImport = () => chrome.tabs.create({ url: chrome.runtime.getURL('src/popup/import.html') });

// A card's record, or a Chase sign-in's cards: only ever at the user's word.
export async function deleteAccounts(accountKeys) {
  await attempt(null, async () => {
    const res = await send({ type: 'deleteAccounts', accountKeys });
    if (!res?.ok) throw new Error(res?.error || t('删除失败。'));
  });
}

// Show a part of an account's card or turn it off (lib/sections.js). settle: how long the popup waits
// before it is drawn again, so the part's fade is not cut short (views/account.js); the save is sent
// at once.
export async function setSectionShown(accountKey, section, shown, settle = 0) {
  await attempt(null, async () => {
    const [res] = await Promise.all([send({ type: 'setSectionShown', accountKey, section, shown }),
      new Promise((resolve) => { setTimeout(resolve, settle); })]);
    if (!res?.ok) throw new Error(res?.error || t('没能保存。'));
  });
}
