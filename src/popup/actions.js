// What the popup asks the background to do: capture, save settings, grant permissions, export.
// Each one updates `ui` and re-renders. Feedback goes through report (ui.js): under the settings
// group when a scope is given, else in the main page's status box.

import { syncablePrograms } from '../lib/programs.js';
import { autoEnabled, programsWithoutPermission, requestHostPermission, siteNames } from './permissions.js';
import { refresh, render, report, send, showError, ui } from './ui.js';

export async function oneClick() {
  const programs = syncablePrograms(ui.dashboard?.settings);
  if (!programs.length || ui.busy || ui.savingPrograms) return;
  ui.busy = true;
  render();
  try {
    const missing = programsWithoutPermission(programs);
    if (missing.length) {
      // Arm the run before the prompt, which can close the popup.
      send({ type: 'armOneClick', programIds: programs.map((program) => program.id) });
      if (!(await requestHostPermission(missing))) {
        await send({ type: 'disarmOneClick' });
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
    render();
  }
}

export async function startChaseLogin(currentPage = false) {
  try {
    const res = await send({ type: 'startChaseLogin', currentPage });
    if (!res?.ok) throw new Error(res?.error || '无法继续 Chase 抓取。');
  } catch (err) {
    showError(err);
    render();
  }
}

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
export async function saveSettings(patch, scope = null) {
  const current = ui.dashboard?.settings || {};
  const settings = {
    reminderDays: current.reminderDays, staleDays: current.staleDays,
    autoCapture: current.autoCapture, autoRefreshDays: current.autoRefreshDays, ...patch,
  };
  const saving = send({ type: 'saveSettings', settings });
  const missing = programsWithoutPermission(syncablePrograms(current));
  let granted = true;
  if (autoEnabled(settings) && missing.length) {
    send({ type: 'disarmOneClick' });
    granted = await requestHostPermission(missing).catch(() => false);
  }
  const res = await saving;
  if (!res?.ok) report('error', res?.error || '保存失败。', scope);
  else if (!granted) report('warn', `自动刷新需要读取 ${siteNames(missing)} 的权限。`, scope);
  await refresh();
  return Boolean(res?.ok);
}

export async function grantPermission(programs) {
  send({ type: 'disarmOneClick' });
  const granted = await requestHostPermission(programs).catch(() => false);
  if (!granted) ui.status = { kind: 'error', text: '没有授权。' };
  await refresh();
}

export async function revokePermissions(origins, names, scope = null) {
  await chrome.permissions.remove({ origins });
  report('ok', `已收回 ${names} 的权限。`, scope);
  await refresh();
}

export async function exportAs(format, scope = null) {
  const res = await send({ type: 'exportData', format, masked: ui.masked });
  if (!res?.ok) {
    report('error', res?.error || '导出失败。', scope);
    render();
  }
}

export async function clearAll(scope = null) {
  if (!confirm('清空这个插件保存的所有数据？')) return;
  await send({ type: 'clearAll' });
  report('ok', '已清空。', scope);
  await refresh();
}
