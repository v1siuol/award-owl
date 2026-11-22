// The settings page: which sites to sync, automatic refresh, reminders, appearance, the debug log
// and the data. Every change is saved as it is made; there is no save button.

import { ALL_ORIGINS, PROGRAMS, selectedPrograms } from '../../lib/programs.js';
import { refreshPaused } from '../../lib/schedule.js';
import { clearAll, exportAs, revokePermissions, saveSettings, startLogin } from '../actions.js';
import { group, h } from '../dom.js';
import { siteNames } from '../permissions.js';
import { THEMES, applyTheme, render, report, savedTheme, send, showError, ui, writePref } from '../ui.js';
import { notifySettingsRows } from './notifications.js';
import { programSwitches } from './programs.js';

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
      showError(err, 'debug');
    }
    render();
  };
  const copy = async () => {
    let selectBox = false;
    try {
      const { text, count } = await loadDebugLog();
      if (ui.debugLog != null) ui.debugLog = text;
      if (await copyText(text)) {
        report('ok', `已复制调试日志（${count} 条）。`, 'debug');
      } else {
        // The browser refused to copy: show the log with all of it selected, ready for ⌘C.
        ui.debugLog = text;
        selectBox = true;
        report('warn', '没能直接复制。日志已全选，按 ⌘C（Windows 上按 Ctrl+C）复制。', 'debug');
      }
    } catch (err) {
      showError(err, 'debug');
    }
    render();
    if (selectBox) {
      const box = document.querySelector('.debug-log');
      box?.focus();
      box?.select();
    }
  };
  const clear = async () => {
    try {
      const res = await send({ type: 'clearDebugLog' });
      if (!res?.ok) throw new Error(res?.error || '没能清空调试日志。');
      ui.debugLog = ui.debugLog == null ? null : (await loadDebugLog()).text;
      report('ok', '已清空调试日志。', 'debug');
    } catch (err) {
      showError(err, 'debug');
    }
    render();
  };
  return group({ title: '诊断信息', note: [noticeView('debug'), '记录抓取步骤和 Hilton 券的处理、展示数量。日志只存在这个浏览器里，最多保留 7 天。'] },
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

// "Hyatt 上次刷新：…，成功", with a link to the page a site dialog blocked. A site whose scheduled
// refreshes kept finding it signed out says that they are paused, with a way to sign in.
function lastRunLines(auto, settings) {
  return selectedPrograms(settings).filter((p) => auto[p.id]?.lastAttemptAt).map((p) => {
    const a = auto[p.id];
    const timeout = a.lastResult === 'timeout' && a.lastTimeout?.detail
      ? `（${p.pages.find(({ page }) => page === a.lastTimeout.page)?.label || a.lastTimeout.page}：${a.lastTimeout.detail}）` : '';
    const line = `${p.name} 上次刷新：${new Date(a.lastAttemptAt).toLocaleString('zh-CN', { hour12: false })}，${AUTO_RESULT_TEXT[a.lastResult] || a.lastResult}${timeout}`;
    const page = p.pages.find(({ page }) => page === a.lastBlockedPage);
    const paused = settings.autoRefreshDays > 0 && refreshPaused(a);
    return h('p', { class: 'group-note' }, line, paused ? '。定时刷新已暂停：连续几次都要重新登录，登录后自动恢复' : null,
      paused ? h('button', { class: 'link', onclick: () => startLogin(p.id) }, '去登录')
        : page ? h('button', { class: 'link', onclick: () => chrome.tabs.create({ url: page.url }) }, '打开账户页') : null);
  });
}

// Feedback for what was just done in a group, shown right under it (see report in ui.js).
function noticeView(scope) {
  const notice = ui.notice?.scope === scope ? ui.notice : null;
  return notice ? h('p', { class: `group-note notice ${notice.kind}`, role: 'status' }, notice.text) : null;
}

// A row with its text on the left and the input on the right; saved when the value changes.
function field(text, input, toPatch, scope) {
  input.addEventListener('change', () => saveSettings(toPatch(input), scope));
  return h('label', { class: 'list-row field' }, h('span', null, text), input);
}

export function settingsView() {
  const s = ui.dashboard?.settings || { reminderDays: [180, 60, 7], staleDays: 30, autoCapture: true, autoRefreshDays: 0, notifications: true };
  const authorized = PROGRAMS.filter((program) => ui.dashboard?.grantedPrograms?.includes(program.id));
  const theme = savedTheme();
  const setTheme = (id) => {
    writePref('theme', id);
    applyTheme(id);
    render();
  };
  const autoCapture = h('input', { type: 'checkbox', role: 'switch', checked: s.autoCapture });
  autoCapture.addEventListener('change', () => saveSettings({ autoCapture: autoCapture.checked }, 'refresh'));
  const masked = ui.masked ? '（已打码）' : '';
  return h('div', { class: 'settings' },
    group({
      title: '网站',
      note: [noticeView('sites'), '开启后显示并同步。关闭后隐藏项目、暂停提醒，保留本地记录。', authorized.length
        ? h('p', { class: 'group-note' }, `已授予读取 ${siteNames(authorized)} 的权限。`,
          h('button', { class: 'link', onclick: () => revokePermissions(ALL_ORIGINS, siteNames(authorized), 'sites') }, '收回'))
        : null],
    }, programSwitches({ scope: 'sites' })),
    group({
      title: '自动刷新',
      note: [noticeView('refresh'), '只刷新上面打开的网站。定时刷新只处理抓过的账户。', ...lastRunLines(ui.dashboard?.auto || {}, s)],
    },
    h('label', { class: 'list-row check' }, h('span', null, '访问这些网站时刷新'), autoCapture),
    field('定时刷新间隔（天，0 为关闭）', h('input', { type: 'number', min: 0, max: 90, value: s.autoRefreshDays }),
      (input) => ({ autoRefreshDays: input.value }), 'refresh')),
    group({ title: '提醒', note: noticeView('reminders') },
      field('提前几天提醒（逗号分隔）', h('input', { type: 'text', value: s.reminderDays.join(', '), inputmode: 'numeric' }),
        (input) => ({ reminderDays: input.value }), 'reminders'),
      field('数据几天没更新就提醒', h('input', { type: 'number', min: 1, value: s.staleDays }),
        (input) => ({ staleDays: input.value }), 'reminders'),
      notifySettingsRows(s)),
    group({},
      h('div', { class: 'list-row' },
        h('span', null, '外观'),
        h('div', { class: 'segmented', role: 'group', 'aria-label': '外观' }, THEMES.map(([id, label]) =>
          h('button', { type: 'button', 'aria-pressed': String(theme === id), onclick: () => setTheme(id) }, label))),
      )),
    debugLogView(),
    group({ title: '数据', note: [noticeView('data'), '数据只存在这个浏览器里。'] },
      h('button', { type: 'button', class: 'list-row row-button', onclick: () => exportAs('csv', 'data') }, `导出 CSV${masked}`),
      h('button', { type: 'button', class: 'list-row row-button', onclick: () => exportAs('json', 'data') }, `导出 JSON${masked}`),
      h('button', { type: 'button', class: 'list-row row-button destructive', onclick: () => clearAll('data') }, '清空所有数据')),
  );
}
