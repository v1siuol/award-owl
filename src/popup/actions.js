// What the popup asks the background to do: capture, save settings, grant permissions, export.
// Each one updates `ui` and re-renders. Feedback goes through report (ui.js): under the settings
// group when a scope is given, else in the main page's status box.

import { CHASE } from '../lib/chase.js';
import { PROGRAMS, programById, syncablePrograms } from '../lib/programs.js';
import { askablePrograms, programsWithoutPermission, requestHostPermission, revokedPrograms, revokedStatus, siteNames } from './permissions.js';
import { refresh, render, report, send, showError, ui } from './ui.js';

// programIds: only these sites (a card's own "重新抓取"); none for every synced site. Returns the
// run's result, or nothing when it did not run. A site whose permission the user took back is
// left out and named in the result, with 重新授权.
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
      send({ type: 'armOneClick', programIds: ids }).catch(() => {});
      if (!(await requestHostPermission(missing))) {
        await send({ type: 'disarm', deniedCapture: missing.map((program) => program.id) });
        ui.status = { kind: 'error', text: `请授予读取 ${siteNames(missing)} 的权限再抓取。` };
        return;
      }
    }
    ui.status = { kind: 'ok', text: '抓取中…', details: ['正在打开后台标签页'], progress: 0 };
    render();
    const res = await send({ type: 'oneClick', ...((programIds || revoked.length) && { programIds: ids }) });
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
// expect: a card's own account key, to wait until the site is signed in as that one; profile: a
// profile's id, to wait for an account of that profile, or a new one for it (lib/profiles.js).
export async function startLogin(programId, currentPage = false, expect = null, profile = null) {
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
      send({ type: 'armLogin', programId, currentPage, expect, profile }).catch(() => {});
      if (!(await requestHostPermission(missing).catch(() => false))) {
        send({ type: 'disarm' }).catch(() => {});
        throw new Error(`需要读取 ${siteNames(missing)} 的权限才能继续读取 ${program.id === CHASE.id ? 'Chase 积分' : program.name}。`);
      }
    }
    // Reading the page in front can take a while (up to a minute): say so, with the time so far,
    // until it answers.
    if (currentPage) {
      const startedAt = Date.now();
      const show = () => {
        const seconds = Math.round((Date.now() - startedAt) / 1000);
        ui.status = { kind: 'ok', text: `正在读取当前页…${seconds ? `（${seconds} 秒，最多约 1 分钟）` : ''}`, reading: true };
        render();
      };
      show();
      ticking = setInterval(() => (ui.status?.reading ? show() : clearInterval(ticking)), 1000);
    }
    const res = await send({ type: 'startLogin', programId, currentPage, expect, profile });
    if (!res?.ok) throw new Error(res?.error || `无法打开 ${program.site}。`);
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
export const startChaseLogin = (currentPage = false, expect = null, profile = null) => startLogin(CHASE.id, currentPage, expect, profile);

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
    if (!res?.ok) throw new Error(res?.error || '无法保存同步项目。');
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
    if (!res?.ok) throw new Error(res?.error || '无法保存同步项目。');
    ui.dashboard = res.dashboard;
  } catch (err) {
    showError(err, scope);
  } finally {
    ui.savingPrograms = false;
    render();
  }
}

// Saves a change to the reminder and refresh settings. Turning automatic refresh on asks for the
// sites' permission, which needs the user's click, so the request is the first thing awaited.
const turnsAutoOn = (current, patch) => (patch.autoCapture === true && current.autoCapture !== true) ||
  (Number(patch.autoRefreshDays) > 0 && !(current.autoRefreshDays > 0));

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
  if (!res?.ok) report('error', res?.error || '保存失败。', scope);
  else if (!granted) report('warn', `自动刷新需要读取 ${siteNames(missing)} 的权限。`, scope);
  await settled;
  await refresh();
  return Boolean(res?.ok);
}

// 重新授权并抓取: the one way a taken-back permission is asked for again, then those sites are read.
export async function regrant(programIds) {
  const programs = programIds.map(programById).filter(Boolean);
  send({ type: 'disarm' }).catch(() => {});
  const granted = await requestHostPermission(programs).catch(() => false);
  ui.status = granted ? null : { kind: 'error', text: '没有授权。' };
  await refresh();
  if (granted) await oneClick(programIds, 'regrant');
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

export async function revokePermissions(origins, names, scope = null) {
  if (!confirm(`收回 ${names}的读取权限？\n之后抓取和自动刷新都要重新授权。`)) return;
  await attempt(scope, async () => {
    if (!(await chrome.permissions.remove({ origins }))) throw new Error('没能收回权限。');
    report('ok', `已收回 ${names}的权限。`, scope);
  });
}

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

// --- Profiles (lib/profiles.js) -------------------------------------------------------------------
// Each answers with the new dashboard. scope: the settings group to report in; none on the main page.
async function profileRequest(msg, scope = null) {
  try {
    const res = await send(msg);
    if (!res?.ok) throw new Error(res?.error || '没能保存。');
    ui.dashboard = res.dashboard;
    return res;
  } catch (err) {
    showError(err, scope);
    return null;
  } finally {
    render();
  }
}

// The popup shows that profile, and accounts read from now on join it.
export function switchProfile(profile) {
  if (profile === ui.dashboard?.currentProfile) return null;
  ui.captureFor = null;
  ui.openMenu = null;
  return profileRequest({ type: 'setCurrentProfile', profile });
}

// "抓取老婆的账户": that profile on the main page, with its list of sites to sign in to.
export async function captureProfile(profile) {
  if (profile !== ui.dashboard?.currentProfile && !(await profileRequest({ type: 'setCurrentProfile', profile }, 'profiles'))) return;
  ui.captureFor = profile;
  ui.page = 'main';
  render();
  window.scrollTo(0, 0);
}

export async function addProfile(name, scope = null) {
  const res = await profileRequest({ type: 'addProfile', name }, scope);
  if (res) await captureProfile(res.profile);
  return Boolean(res);
}

export const renameProfile = (profile, name, scope = null) => profileRequest({ type: 'renameProfile', profile, name }, scope);

export async function deleteProfile(profile, scope = null) {
  const { profiles = [], profileStats = {} } = ui.dashboard || {};
  const name = profiles.find(({ id }) => id === profile)?.name;
  const count = profileStats[profile]?.accounts ?? 0;
  if (!confirm(`删除 profile「${name}」？${count ? `它的 ${count} 个账户的本地数据也会删除。` : ''}`)) return;
  if (await profileRequest({ type: 'deleteProfile', profile }, scope)) report('ok', `已删除「${name}」。`, scope);
  render();
}

// A card read for the wrong profile goes to the right one (a Chase group: all its cards).
export const moveAccounts = (accountKeys, profile) => profileRequest({ type: 'moveAccounts', accountKeys, profile });

// Track this account's tier progress or not (lib/store.js progressOff).
export async function setProgressTracking(accountKey, on) {
  await attempt(null, async () => {
    const res = await send({ type: 'setProgressTracking', accountKey, on });
    if (!res?.ok) throw new Error(res?.error || '没能保存。');
  });
}
