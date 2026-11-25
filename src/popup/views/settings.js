// The settings page: which sites to sync, automatic refresh, reminders, appearance, the debug log
// and the data. Every change is saved as it is made; there is no save button.

import { logFilename } from '../../lib/debug-log.js';
import { ALL_ORIGINS, PROGRAMS, programById } from '../../lib/programs.js';
import { clearAll, exportAs, revokePermissions, saveSettings } from '../actions.js';
import { group, h } from '../dom.js';
import { requestHostPermission, siteNames } from '../permissions.js';
import { LANGUAGES, THEMES, applyTheme, refresh, render, report, savedTheme, send, setLanguagePref, showError, ui, writePref } from '../ui.js';
import { notifySettingsRows } from './notifications.js';
import { programSwitches } from './programs.js';
import { t } from '../../lib/i18n.js';

// The debug log: shown in a read-only box before copying, so the user sees exactly what leaves.
async function loadDebugLog() {
  const res = await send({ type: 'debugLog' });
  if (!res?.ok) throw new Error(res?.error || t('读不到调试日志。'));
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
        report('ok', outlines ? t('已复制调试日志（{n} 条，含 {pages} 页页面结构）。', { n: count, pages: outlines })
          : t('已复制调试日志（{n} 条）。', { n: count }), 'debug');
      } else {
        // The browser refused to copy: show the log with all of it selected, ready for ⌘C.
        ui.debugLog = text;
        selectBox = true;
        report('warn', t('没能直接复制。日志已全选，按 ⌘C（Windows 上按 Ctrl+C）复制。'), 'debug');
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
      if (!res?.ok) throw new Error(res?.error || t('没能清空调试日志。'));
      ui.debugLog = ui.debugLog == null ? null : (await loadDebugLog()).text;
      report('ok', t('已清空调试日志和页面结构。'), 'debug');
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
        if (!res?.ok) throw new Error(res?.error || t('读不到页面结构。'));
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
    report(granted ? 'ok' : 'warn', granted ? t('已授予权限。再点一次「查看当前页面结构」。') : t('没有授予权限。'), 'debug');
    await refresh().catch(() => render());
  };
  const help = ui.outlineHelp;
  const grantPrograms = (help?.grant || []).map(programById).filter(Boolean);
  const helpView = help && h('div', { class: 'list-row outline-help' }, h('div', null,
    help.note ? h('p', { class: 'muted small' }, help.note) : null,
    help.pages?.length ? h('div', { class: 'outline-pages' }, help.pages.map((page) =>
      h('button', { type: 'button', class: 'link', onclick: () => chrome.tabs.create({ url: page.url }) }, t('打开 {page}', { page: page.label })))) : null,
    grantPrograms.length
      ? h('button', { type: 'button', class: 'secondary', onclick: () => grantForOutline(grantPrograms) }, t('授予 {sites} 的读取权限', { sites: siteNames(grantPrograms) }))
      : null));
  const copyOutline = async () => {
    if (await copyText(ui.pageOutline)) report('ok', t('已复制页面结构。'), 'debug');
    else report('warn', t('没能直接复制。请在框里全选后按 ⌘C（Windows 上按 Ctrl+C）复制。'), 'debug');
    render();
  };
  return group({ title: t('诊断信息'), note: noticeView('debug') },
    h('div', { class: 'list-row' },
      h('button', { type: 'button', class: 'link', 'aria-expanded': String(ui.debugLog != null), onclick: toggle },
        ui.debugLog == null ? t('查看调试日志') : t('收起')),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'link', onclick: copy }, t('复制')),
        h('button', { type: 'button', class: 'link', onclick: save }, t('存为文件')),
        // Red is kept for clearing the user's data; the log is only for tracking problems down.
        h('button', { type: 'button', class: 'link', onclick: clear }, t('清空')),
      ),
    ),
    ui.debugLog != null
      ? h('div', { class: 'list-row' },
        h('textarea', { class: 'debug-log', readonly: true, rows: 10, 'aria-label': t('调试日志'), spellcheck: 'false' }, ui.debugLog))
      : null,
    h('div', { class: 'list-row' },
      // How to use it is in the hover text: the page itself, then this button.
      h('button', { type: 'button', class: 'link', 'aria-expanded': String(ui.pageOutline != null), onclick: toggleOutline,
        'data-tip': ui.pageOutline == null ? t('数据读错时，在出问题的那一页打开插件再点。只含标签，文字只留形状（字母变 a、数字变 9）') : null },
        ui.pageOutline == null ? t('查看当前页面结构') : t('收起页面结构')),
      ui.pageOutline != null ? h('button', { type: 'button', class: 'link', onclick: copyOutline }, t('复制')) : null),
    helpView,
    ui.pageOutline != null
      ? h('div', { class: 'list-row' },
        h('textarea', { class: 'debug-log page-outline', readonly: true, rows: 12, 'aria-label': t('页面结构'), spellcheck: 'false' }, ui.pageOutline))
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
  const masked = ui.masked ? t('（已打码）') : '';
  return h('div', { class: 'settings' },
    group({
      title: t('网站'),
      note: noticeView('sites'),
    }, programSwitches({ scope: 'sites' }),
    // What AwardOwl may read sits with the sites. Quiet: a state, with 收回 in grey, which asks first.
    authorized.length ? h('div', { class: 'list-row permission-row' },
      h('span', null, t('读取权限')),
      h('span', { class: 'row-value', 'data-tip': siteNames(authorized) }, t('已授予 {n} 个网站', { n: authorized.length }),
        h('button', { type: 'button', class: 'link quiet', onclick: () => revokePermissions(ALL_ORIGINS, t('{n} 个网站', { n: authorized.length }), 'sites') }, t('收回'))))
      : null),
    group({
      title: t('自动刷新'),
      note: noticeView('refresh'),
    },
    h('label', { class: 'list-row check' }, h('span', null, t('访问这些网站时刷新')), autoCapture)),
    group({ title: t('提醒'), note: noticeView('reminders') },
      field(t('提前几天提醒（逗号分隔）'), h('input', { type: 'text', value: s.reminderDays.join(', '), inputmode: 'numeric' }),
        (input) => ({ reminderDays: input.value }), 'reminders'),
      field(t('数据几天没更新就提醒'), h('input', { type: 'number', min: 1, value: s.staleDays }),
        (input) => ({ staleDays: input.value }), 'reminders'),
      notifySettingsRows(s)),
    group({},
      h('div', { class: 'list-row' },
        h('span', null, t('外观')),
        h('div', { class: 'segmented', role: 'group', 'aria-label': t('外观') }, THEMES.map(([id, label]) =>
          h('button', { type: 'button', 'aria-pressed': String(theme === id), onclick: () => setTheme(id) }, t(label)))),
      ),
      // The language: 中文 and English are each named in their own language, so either can be found.
      h('div', { class: 'list-row' },
        h('span', null, t('语言')),
        h('div', { class: 'segmented', role: 'group', 'aria-label': t('语言') }, LANGUAGES.map(([id, label]) =>
          h('button', { type: 'button', 'aria-pressed': String(ui.languagePref === id), onclick: () => setLanguagePref(id) },
            id === 'auto' ? t(label) : label))),
      )),
    debugLogView(),
    group({ title: t('数据'), note: [noticeView('data'), t('全部数据（包括调试日志）只存在这个浏览器里。')] },
      h('button', { type: 'button', class: 'list-row row-button', onclick: () => exportAs('csv', 'data') }, t('导出 {format}', { format: 'CSV' }) + masked),
      h('button', { type: 'button', class: 'list-row row-button', onclick: () => exportAs('json', 'data') }, t('导出 {format}', { format: 'JSON' }) + masked),
      h('button', { type: 'button', class: 'list-row row-button destructive', onclick: () => clearAll('data') }, t('清空所有数据'))),
  );
}
