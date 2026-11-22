// The settings card: appearance, reminders, automatic refresh, permissions and clearing data.

import { ALL_ORIGINS, PROGRAMS, syncablePrograms } from '../../lib/programs.js';
import { group, h } from '../dom.js';
import { autoEnabled, programsWithoutPermission, requestHostPermission, siteNames } from '../permissions.js';
import { THEMES, applyTheme, refresh, render, savedTheme, send, showError, ui, writePref } from '../ui.js';

const AUTO_RESULT_TEXT = { ok: '成功', partial: '部分成功', 'login-needed': '需要重新登录',
  'blocked-by-dialog': '网页弹窗挡住了抓取', failed: '失败', running: '进行中', timeout: '抓取超时' };

// The debug log: shown in a read-only box before copying, so the user sees exactly what leaves.
async function loadDebugLog() {
  const res = await send({ type: 'debugLog' });
  if (!res?.ok) throw new Error(res?.error || '读不到调试日志。');
  return res;
}

// The Clipboard API, else the older copy command on a hidden text box. False when neither works.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h('textarea', { style: 'position: fixed; opacity: 0', readonly: true }, text);
    document.body.append(area);
    area.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }
}

function debugLogView() {
  const toggle = async () => {
    try {
      ui.debugLog = ui.debugLog == null ? (await loadDebugLog()).text : null;
    } catch (err) {
      showError(err);
    }
    render();
  };
  const copy = async () => {
    let selectBox = false;
    try {
      const { text, count } = await loadDebugLog();
      if (ui.debugLog != null) ui.debugLog = text;
      if (await copyText(text)) {
        ui.status = { kind: 'ok', text: `已复制调试日志（${count} 条）。` };
      } else {
        // The browser refused to copy: show the log with all of it selected, ready for ⌘C.
        ui.debugLog = text;
        selectBox = true;
        ui.status = { kind: 'warn', text: '浏览器没让插件直接复制。日志已在设置里展开并全选，按 ⌘C（Windows 上按 Ctrl+C）复制。' };
      }
    } catch (err) {
      showError(err);
    }
    render();
    if (selectBox) {
      const box = document.querySelector('.debug-log');
      box?.focus();
      box?.select();
    }
  };
  const clear = async () => {
    await send({ type: 'clearDebugLog' });
    ui.debugLog = ui.debugLog == null ? null : (await loadDebugLog()).text;
    ui.status = { kind: 'ok', text: '已清空调试日志。' };
    render();
  };
  return group({ title: '诊断信息', note: '只记录抓取步骤、耗时和出错位置，不含会员号、余额、券和网址。只存在这个浏览器里，最多保留 7 天。' },
    h('div', { class: 'list-row' },
      h('button', { type: 'button', class: 'link', 'aria-expanded': String(ui.debugLog != null), onclick: toggle },
        ui.debugLog == null ? '查看调试日志' : '收起'),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'link', onclick: copy }, '复制'),
        h('button', { type: 'button', class: 'link destructive', onclick: clear }, '清空'),
      ),
    ),
    ui.debugLog != null
      ? h('div', { class: 'list-row' },
        h('textarea', { class: 'debug-log', readonly: true, rows: 10, 'aria-label': '调试日志', spellcheck: 'false' }, ui.debugLog))
      : null,
  );
}

// "Hyatt 上次刷新：…，成功", with a link to the page a site dialog blocked.
function lastRunLines(auto) {
  return PROGRAMS.filter((p) => auto[p.id]?.lastAttemptAt).map((p) => {
    const a = auto[p.id];
    const timeout = a.lastResult === 'timeout' && a.lastTimeout?.detail
      ? `（${p.pages.find(({ page }) => page === a.lastTimeout.page)?.label || a.lastTimeout.page}：${a.lastTimeout.detail}）` : '';
    const line = `${p.name} 上次刷新：${new Date(a.lastAttemptAt).toLocaleString('zh-CN', { hour12: false })}，${AUTO_RESULT_TEXT[a.lastResult] || a.lastResult}${timeout}`;
    const page = p.pages.find(({ page }) => page === a.lastBlockedPage);
    return h('p', { class: 'group-note' }, line, page ? h('button', { class: 'link', onclick: () => chrome.tabs.create({ url: page.url }) }, '打开账户页') : null);
  });
}

export function settingsView() {
  const s = ui.dashboard?.settings || { reminderDays: [180, 60, 7], staleDays: 30, autoCapture: false, autoRefreshDays: 0 };
  const programs = syncablePrograms(s);
  const authorized = PROGRAMS.filter((program) => ui.dashboard?.grantedPrograms?.includes(program.id));
  const days = h('input', { type: 'text', value: s.reminderDays.join(', '), inputmode: 'numeric' });
  const stale = h('input', { type: 'number', min: 1, value: s.staleDays });
  const autoCapture = h('input', { type: 'checkbox', checked: s.autoCapture });
  const refreshDays = h('input', { type: 'number', min: 0, max: 90, value: s.autoRefreshDays });

  const save = async () => {
    const settings = {
      reminderDays: days.value,
      staleDays: stale.value,
      autoCapture: autoCapture.checked,
      autoRefreshDays: refreshDays.value,
    };
    const saving = send({ type: 'saveSettings', settings });
    const missing = programsWithoutPermission(programs);
    let granted = true;
    if (autoEnabled(settings) && missing.length) {
      send({ type: 'disarmOneClick' });
      granted = await requestHostPermission(missing);
    }
    const res = await saving;
    if (!res?.ok) ui.status = { kind: 'error', text: res?.error || '保存失败。' };
    else if (!granted) ui.status = { kind: 'warn', text: `设置已保存。自动刷新需要读取 ${siteNames(missing)} 的权限。` };
    else {
      const parts = [`提前 ${res.settings.reminderDays.join(' / ')} 天提醒`];
      if (res.settings.autoCapture) parts.push('访问网站时刷新');
      if (res.settings.autoRefreshDays) parts.push(`每 ${res.settings.autoRefreshDays} 天定时刷新`);
      ui.status = { kind: 'ok', text: `设置已保存：${parts.join('，')}。` };
    }
    await refresh();
  };
  const revoke = async () => {
    await chrome.permissions.remove({ origins: ALL_ORIGINS });
    ui.status = { kind: 'ok', text: `已收回 ${siteNames(authorized)} 的权限。` };
    await refresh();
  };
  const clear = async () => {
    if (!confirm('清空这个插件保存的所有数据？')) return;
    await send({ type: 'clearAll' });
    ui.status = { kind: 'ok', text: '已清空。' };
    await refresh();
  };
  const theme = savedTheme();
  const setTheme = (id) => {
    writePref('theme', id);
    applyTheme(id);
    render();
  };
  // A row with its text on the left and the input on the right.
  const field = (text, input) => h('label', { class: 'list-row field' }, h('span', null, text), input);
  return h('div', { class: 'settings', role: 'region', 'aria-label': '设置' },
    group({},
      h('div', { class: 'list-row' },
        h('span', null, '外观'),
        h('div', { class: 'segmented', role: 'group', 'aria-label': '外观' }, THEMES.map(([id, label]) =>
          h('button', { type: 'button', 'aria-pressed': String(theme === id), onclick: () => setTheme(id) }, label))),
      )),
    group({ title: '提醒' },
      field('提前几天提醒（逗号分隔）', days),
      field('账户数据几天没刷新就提醒', stale)),
    group({
      title: '自动刷新',
      note: [
        '两项独立设置，都只刷新已打开的同步项目。定时刷新只处理抓过的账户。',
        ...lastRunLines(ui.dashboard?.auto || {}),
        authorized.length
          ? h('p', { class: 'group-note' }, `已授予读取 ${siteNames(authorized)} 的权限。`,
            h('button', { class: 'link', onclick: revoke }, '收回'))
          : null,
      ].filter(Boolean),
    },
    h('label', { class: 'list-row check' }, h('span', null, '访问已登录的同步项目时刷新'), autoCapture),
    field('定时后台刷新间隔（天，0 = 关闭定时刷新）', refreshDays)),
    debugLogView(),
    h('div', { class: 'settings-actions' },
      h('button', { class: 'primary', onclick: save }, '保存'),
      h('button', { class: 'danger', onclick: clear }, '清空所有数据'),
    ),
  );
}
