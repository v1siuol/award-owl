// The settings card: appearance, reminders, automatic refresh, permissions and clearing data.

import { ALL_ORIGINS, PROGRAMS, syncablePrograms } from '../../lib/programs.js';
import { h } from '../dom.js';
import { autoEnabled, programsWithoutPermission, requestHostPermission, siteNames } from '../permissions.js';
import { THEMES, applyTheme, refresh, render, savedTheme, send, ui, writePref } from '../ui.js';

const AUTO_RESULT_TEXT = { ok: '成功', partial: '部分成功', 'login-needed': '需要重新登录',
  'blocked-by-dialog': '网页弹窗挡住了抓取', failed: '失败', running: '进行中', timeout: '抓取超时' };

// "Hyatt 上次刷新：…，成功", with a link to the page a site dialog blocked.
function lastRunLines(auto) {
  return PROGRAMS.filter((p) => auto[p.id]?.lastAttemptAt).map((p) => {
    const a = auto[p.id];
    const line = `${p.name} 上次刷新：${new Date(a.lastAttemptAt).toLocaleString('zh-CN', { hour12: false })}，${AUTO_RESULT_TEXT[a.lastResult] || a.lastResult}`;
    const page = p.pages.find(({ page }) => page === a.lastBlockedPage);
    return h('p', { class: 'muted small' }, line, page ? h('button', { class: 'link', onclick: () => chrome.tabs.create({ url: page.url }) }, '打开账户页') : null);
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
  return h('section', { class: 'card settings' },
    h('div', { class: 'setting-row' },
      h('span', null, '外观'),
      h('div', { class: 'segmented', role: 'group', 'aria-label': '外观' }, THEMES.map(([id, label]) =>
        h('button', { type: 'button', 'aria-pressed': String(theme === id), onclick: () => setTheme(id) }, label))),
    ),
    h('hr'),
    h('label', null, h('span', null, '提前几天提醒（逗号分隔）'), days),
    h('label', null, h('span', null, '账户数据几天没刷新就提醒'), stale),
    h('hr'),
    h('label', { class: 'check' }, autoCapture, h('span', null, '访问已登录的同步项目时刷新')),
    h('label', null, h('span', null, '定时后台刷新间隔（天，0 = 关闭定时刷新）'), refreshDays),
    h('p', { class: 'muted small' },
      '两项独立设置，都只刷新已勾选的同步项目。定时刷新只处理抓过的账户。'),
    ...lastRunLines(ui.dashboard?.auto || {}),
    authorized.length
      ? h('p', { class: 'muted small' }, `已授予读取 ${siteNames(authorized)} 的权限。`,
        h('button', { class: 'link', onclick: revoke }, '收回'))
      : null,
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: save }, '保存'),
      h('button', { class: 'danger', onclick: clear }, '清空所有数据'),
    ),
  );
}
