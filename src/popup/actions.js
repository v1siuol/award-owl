// What the popup asks the background to do: capture, save settings, grant permissions, export.
// Each one updates `ui` and re-renders. Feedback goes through report (ui.js): under the settings
// group when a scope is given, else in the main page's status box.

import { CHASE } from '../lib/chase.js';
import { programById, syncablePrograms } from '../lib/programs.js';
import { programsWithoutPermission, requestHostPermission, siteNames } from './permissions.js';
import { refresh, render, report, send, showError, ui } from './ui.js';

export async function oneClick() {
  const programs = syncablePrograms(ui.dashboard?.settings);
  if (!programs.length || ui.busy || ui.savingPrograms) return;
  ui.busy = true;
  ui.ownRun = true;
  render();
  try {
    const missing = programsWithoutPermission(programs);
    if (missing.length) {
      // Arm the run before the prompt, which can close the popup.
      send({ type: 'armOneClick', programIds: programs.map((program) => program.id) }).catch(() => {});
      if (!(await requestHostPermission(missing))) {
        await send({ type: 'disarm' });
        ui.status = { kind: 'error', text: `请授予读取 ${siteNames(missing)} 的权限再抓取。` };
        return;
      }
    }
    ui.status = { kind: 'ok', text: '抓取中…', details: ['正在打开后台标签页'], progress: 0 };
    render();
    const res = await send({ type: 'oneClick' });
    if (res?.dashboard) ui.dashboard = res.dashboard;
    ui.status = { captureResult: res || {} };
  } catch (err) {
    showError(err);
  } finally {
    ui.busy = false;
    ui.ownRun = false;
    render();
  }
}

// Sign in again, then read: opens the program's site and reads it once the user has signed in.
// A permission taken back in settings is asked for again in this click; the request must be the
// first thing awaited, while the click still counts as the user's. If the prompt closes the popup,
// the worker starts the sign-in itself once the permission is granted.
export async function startLogin(programId, currentPage = false) {
  const program = programById(programId);
  if (!program) return;
  const missing = programsWithoutPermission([program]);
  try {
    if (missing.length) {
      send({ type: 'armLogin', programId, currentPage }).catch(() => {});
      if (!(await requestHostPermission(missing).catch(() => false))) {
        send({ type: 'disarm' }).catch(() => {});
        throw new Error(`需要读取 ${siteNames(missing)} 的权限才能继续读取 ${program.id === CHASE.id ? 'Chase 积分' : program.name}。`);
      }
    }
    const res = await send({ type: 'startLogin', programId, currentPage });
    if (!res?.ok) throw new Error(res?.error || `无法打开 ${program.site}。`);
  } catch (err) {
    showError(err);
  }
  if (missing.length) await refresh().catch(() => {});
  render();
}
export const startChaseLogin = (currentPage = false) => startLogin(CHASE.id, currentPage);

// scope: the settings group to report in (see report in ui.js); none on the main page.
export async function setSyncProgram(programId, enabled, scope = null) {
  ui.savingPrograms = true;
  render();
  try {
    const res = await send({ type: 'setSyncProgram', programId, enabled });
    if (!res?.ok) throw new Error(res?.error || '无法保存同步项目。');
    ui.dashboard = res.dashboard;
  } catch (err) {
    showError(err, scope);
  } finally {
    ui.savingPrograms = false;
    render();
    document.getElementById(`sync-${programId}`)?.focus();
  }
}

// Saves a change to the reminder and refresh settings. Turning automatic refresh on asks for the
// sites' permission, which needs the user's click, so the request is the first thing awaited.
const turnsAutoOn = (current, patch) => (patch.autoCapture === true && current.autoCapture !== true) ||
  (Number(patch.autoRefreshDays) > 0 && !(current.autoRefreshDays > 0));

// Only the changed settings are sent, so two changes in quick succession don't undo each other.
export async function saveSettings(patch, scope = null) {
  const current = ui.dashboard?.settings || {};
  const saving = send({ type: 'saveSettings', settings: patch }).catch((err) => ({ ok: false, error: err?.message || String(err) }));
  const missing = programsWithoutPermission(syncablePrograms(current));
  let granted = true;
  // Only switching an automatic refresh on asks for the permission, not every other change.
  if (turnsAutoOn(current, patch) && missing.length) {
    send({ type: 'disarm' }).catch(() => {});
    granted = await requestHostPermission(missing).catch(() => false);
  }
  const res = await saving;
  if (!res?.ok) report('error', res?.error || '保存失败。', scope);
  else if (!granted) report('warn', `自动刷新需要读取 ${siteNames(missing)} 的权限。`, scope);
  await refresh();
  return Boolean(res?.ok);
}

export async function grantPermission(programs) {
  send({ type: 'disarm' }).catch(() => {});
  const granted = await requestHostPermission(programs).catch(() => false);
  if (!granted) ui.status = { kind: 'error', text: '没有授权。' };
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

export const revokePermissions = (origins, names, scope = null) => attempt(scope, async () => {
  if (!(await chrome.permissions.remove({ origins }))) throw new Error('没能收回权限。');
  report('ok', `已收回 ${names} 的权限。`, scope);
});

export const exportAs = (format, scope = null) => attempt(scope, async () => {
  const res = await send({ type: 'exportData', format, masked: ui.masked });
  if (!res?.ok) throw new Error(res?.error || '导出失败。');
});

export async function clearAll(scope = null) {
  if (!confirm('清空这个插件保存的所有数据？')) return;
  await attempt(scope, async () => {
    const res = await send({ type: 'clearAll' });
    if (!res?.ok) throw new Error(res?.error || '清空失败。');
    report('ok', '已清空。', scope);
  });
}

export async function deleteAccount(accountKey) {
  await attempt(null, async () => {
    const res = await send({ type: 'deleteAccount', accountKey });
    if (!res?.ok) throw new Error(res?.error || '删除失败。');
  });
}
