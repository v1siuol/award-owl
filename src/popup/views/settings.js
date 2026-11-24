// The settings page: which sites to sync, automatic refresh, reminders, appearance, the debug log
// and the data. Every change is saved as it is made; there is no save button.

import { logFilename } from '../../lib/debug-log.js';
import { ALL_ORIGINS, PROGRAMS, programById } from '../../lib/programs.js';
import { clearAll, exportAs, revokePermissions, saveSettings } from '../actions.js';
import { group, h } from '../dom.js';
import { requestHostPermission, siteNames } from '../permissions.js';
import { THEMES, applyTheme, refresh, render, report, savedTheme, send, showError, ui, writePref } from '../ui.js';
import { notifySettingsRows } from './notifications.js';
import { programSwitches } from './programs.js';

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

// Saves the text as a file where Chrome saves downloads, straight away: a save dialog would close
// the popup, and with it the file's data before Chrome has read it. Chrome shows where it went.
async function saveTextFile(text, filename) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  try {
    await chrome.downloads.download({ url, filename, saveAs: false, conflictAction: 'uniquify' });
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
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
      const { text, count, outlines } = await loadDebugLog();
      if (ui.debugLog != null) ui.debugLog = text;
      if (await copyText(text)) {
        report('ok', `已复制调试日志（${count} 条${outlines ? `，含 ${outlines} 页页面结构` : ''}）。`, 'debug');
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
  // The same text as copy, the log and then the pages' structure, as a file.
  const save = async () => {
    try {
      const { text } = await loadDebugLog();
      if (ui.debugLog != null) ui.debugLog = text;
      // No message of our own: Chrome shows the download.
      await saveTextFile(text, logFilename(Date.now()));
    } catch (err) {
      showError(err, 'debug');
    }
    render();
  };
  const clear = async () => {
    try {
      const res = await send({ type: 'clearDebugLog' });
      if (!res?.ok) throw new Error(res?.error || '没能清空调试日志。');
      ui.debugLog = ui.debugLog == null ? null : (await loadDebugLog()).text;
      report('ok', '已清空调试日志和页面结构。', 'debug');
    } catch (err) {
      showError(err, 'debug');
    }
    render();
  };
  // The page structure: shown in full first, copied only from there, so the user sees what leaves.
  // Also where to look: the pages AwardOwl reads, or the permissions it lacks (outlineHelp).
  const toggleOutline = async () => {
    ui.outlineHelp = null;
    try {
      if (ui.pageOutline != null) ui.pageOutline = null;
      else {
        const res = await send({ type: 'pageOutline' });
        ui.outlineHelp = res?.pages || res?.grant ? { note: res.note, pages: res.pages, grant: res.grant } : null;
        if (!res?.ok) throw new Error(res?.error || '读不到页面结构。');
        ui.pageOutline = res.text;
        ui.notice = null;
      }
    } catch (err) {
      showError(err, 'debug');
    }
    render();
  };
  const grantForOutline = async (programs) => {
    // The request must be the first thing awaited, while the click still counts as the user's.
    const granted = await requestHostPermission(programs).catch(() => false);
    ui.outlineHelp = null;
    report(granted ? 'ok' : 'warn', granted ? '已授予权限。再点一次「查看当前页面结构」。' : '没有授予权限。', 'debug');
    await refresh().catch(() => render());
  };
  const help = ui.outlineHelp;
  const grantPrograms = (help?.grant || []).map(programById).filter(Boolean);
  const helpView = help && h('div', { class: 'list-row outline-help' }, h('div', null,
    help.note ? h('p', { class: 'muted small' }, help.note) : null,
    help.pages?.length ? h('div', { class: 'outline-pages' }, help.pages.map((page) =>
      h('button', { type: 'button', class: 'link', onclick: () => chrome.tabs.create({ url: page.url }) }, `打开 ${page.label}`))) : null,
    grantPrograms.length
      ? h('button', { type: 'button', class: 'secondary', onclick: () => grantForOutline(grantPrograms) }, `授予 ${siteNames(grantPrograms)} 的读取权限`)
      : null));
  const copyOutline = async () => {
    if (await copyText(ui.pageOutline)) report('ok', '已复制页面结构。', 'debug');
    else report('warn', '没能直接复制。请在框里全选后按 ⌘C（Windows 上按 Ctrl+C）复制。', 'debug');
    render();
  };
  return group({ title: '诊断信息', note: noticeView('debug') },
    h('div', { class: 'list-row' },
      h('button', { type: 'button', class: 'link', 'aria-expanded': String(ui.debugLog != null), onclick: toggle },
        ui.debugLog == null ? '查看调试日志' : '收起'),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'link', onclick: copy }, '复制'),
        h('button', { type: 'button', class: 'link', onclick: save }, '存为文件'),
        // Red is kept for clearing the user's data; the log is only for tracking problems down.
        h('button', { type: 'button', class: 'link', onclick: clear }, '清空'),
      ),
    ),
    ui.debugLog != null
      ? h('div', { class: 'list-row' },
        h('textarea', { class: 'debug-log', readonly: true, rows: 10, 'aria-label': '调试日志', spellcheck: 'false' }, ui.debugLog))
      : null,
    h('div', { class: 'list-row' },
      // How to use it is in the hover text: the page itself, then this button.
      h('button', { type: 'button', class: 'link', 'aria-expanded': String(ui.pageOutline != null), onclick: toggleOutline,
        'data-tip': ui.pageOutline == null ? '数据读错时，在出问题的那一页打开插件再点。只含标签，文字只留形状（字母变 a、数字变 9）' : null },
        ui.pageOutline == null ? '查看当前页面结构' : '收起页面结构'),
      ui.pageOutline != null ? h('button', { type: 'button', class: 'link', onclick: copyOutline }, '复制') : null),
    helpView,
    ui.pageOutline != null
      ? h('div', { class: 'list-row' },
        h('textarea', { class: 'debug-log page-outline', readonly: true, rows: 12, 'aria-label': '页面结构', spellcheck: 'false' }, ui.pageOutline))
      : null,
  );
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
  const s = ui.dashboard?.settings || { reminderDays: [180, 60, 7], staleDays: 30, autoCapture: true, notifications: true };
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
      note: noticeView('sites'),
    }, programSwitches({ scope: 'sites' }),
    // What AwardOwl may read sits with the sites. Quiet: a state, with 收回 in grey, which asks first.
    authorized.length ? h('div', { class: 'list-row permission-row' },
      h('span', null, '读取权限'),
      h('span', { class: 'row-value', 'data-tip': siteNames(authorized) }, `已授予 ${authorized.length} 个网站`,
        h('button', { type: 'button', class: 'link quiet', onclick: () => revokePermissions(ALL_ORIGINS, `${authorized.length} 个网站`, 'sites') }, '收回')))
      : null),
    group({
      title: '自动刷新',
      note: noticeView('refresh'),
    },
    h('label', { class: 'list-row check' }, h('span', null, '访问这些网站时刷新'), autoCapture)),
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
    group({ title: '数据', note: [noticeView('data'), '全部数据（包括调试日志）只存在这个浏览器里。'] },
      h('button', { type: 'button', class: 'list-row row-button', onclick: () => exportAs('csv', 'data') }, `导出 CSV${masked}`),
      h('button', { type: 'button', class: 'list-row row-button', onclick: () => exportAs('json', 'data') }, `导出 JSON${masked}`),
      h('button', { type: 'button', class: 'list-row row-button destructive', onclick: () => clearAll('data') }, '清空所有数据')),
  );
}
