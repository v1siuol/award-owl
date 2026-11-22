import { creditAmount, rewardParts } from '../lib/awards.js';
import { travelBankCovered } from '../lib/capture-changes.js';
import { daysBetween, localDateOf, spanText } from '../lib/dates.js';
import { staleAge, upcomingExpirationsFor, UPCOMING_EXPIRY_DAYS } from '../lib/store.js';
import { maskMoney, maskText } from '../lib/mask.js';
import { applyOrder, moveKey, stepKey } from '../lib/order.js';
import { expiryIsFar, firstReminderDays } from '../lib/expiry.js';
import { nextTierName, tierDeadline, tierGapText, tierPaths, tierTicks, tierTone } from '../lib/tiers.js';
import { nextPremierTier, premierDeadline, premierGapText, premierTicks } from '../lib/united-benefits.js';
import { ALL_ORIGINS, PROGRAMS, pointsExpiryExempt, programById, selectedPrograms, syncablePrograms } from '../lib/programs.js';
import { UNITED_TRACKERS, unitedTrackers } from '../lib/united-tracking.js';

const app = document.getElementById('app');

// Appearance: follow the system (default), or force light or dark. It only affects this popup, so
// it lives in the popup's own localStorage, read synchronously before the first render (no flash).
const THEMES = [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']];
function savedTheme() {
  try {
    const theme = localStorage.getItem('theme');
    return THEMES.some(([id]) => id === theme) ? theme : 'system';
  } catch {
    return 'system';
  }
}
function applyTheme(theme) {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}
applyTheme(savedTheme());

// "Hide numbers" mode for screenshots and sharing (see src/lib/mask.js), remembered like the theme.
function savedMasked() {
  try {
    return localStorage.getItem('masked') === '1';
  } catch {
    return false;
  }
}
let masked = savedMasked();
function setMasked(on) {
  masked = on;
  try {
    localStorage.setItem('masked', on ? '1' : '0');
  } catch {}
  render();
}
// Values that identify the member or show what they hold.
const shownNumber = (n) => (masked && n != null ? '•••••' : fmtNumber(n));
const shownMoney = (money) => (masked ? maskMoney(creditAmount(money)) : creditAmount(money));
const shownMember = (last4) => (masked ? '••••' : last4);
const shownText = (text) => (masked ? maskText(text) : text);
const send = (msg) => chrome.runtime.sendMessage(msg);

const ui = {
  dashboard: null,
  status: null, // { kind: 'ok' | 'warn' | 'error', text, details? }
  showSettings: false,
  showUnitedTracking: false,
  busy: false,
  savingPrograms: false,
};

// Tiny element builder. Text always goes in as text nodes, never as HTML,
// because award labels come from the web page.
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

const fmtNumber = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));

function badgeText(a) {
  if (a.daysLeft == null) return '无日期';
  if (a.daysLeft < 0) return '已过期';
  if (a.daysLeft === 0) return '今天到期';
  return `剩 ${spanText(ui.dashboard?.today, a.expiresAt) || `${a.daysLeft} 天`}`;
}

// "还有 1 年 11 个月" under a date, or null when there is no date or no today to count from.
function timeLeft(iso) {
  const today = ui.dashboard?.today;
  if (!iso || !today) return null;
  if (iso < today) return '已过期';
  return iso === today ? '今天' : `还有 ${spanText(today, iso)}`;
}

async function refresh() {
  const res = await send({ type: 'dashboard' });
  if (res?.ok) ui.dashboard = res.dashboard;
  render();
}

const pageName = (programId, page) =>
  programById(programId)?.pages.find((p) => p.page === page)?.label || (page === 'error' ? '出错' : page);

// Turns a one-click result into the status box: one line per program, that program's page
// errors and warnings under it, and a sign-in button for each site that was skipped.
function oneClickStatus(res) {
  const details = [];
  const actions = [];
  const changed = res?.results?.some((r) => r.changes?.length);
  let clean = true;
  for (const r of res?.results || []) {
    const blocked = r.steps?.some((step) => step.reason === 'blocked-by-dialog');
    if (!blocked && r.result !== 'timeout' && r.changes?.length > 1) {
      details.push({ text: r.programName, items: r.changes });
    } else {
      details.push(r.changes?.length ? { text: r.text } : r.text);
    }
    if (!r.ok || r.result === 'timeout' || blocked) clean = false;
    if (r.action) actions.push(r.action);
    const extra = new Set();
    for (const step of r.steps || []) {
      if (step.reason === 'blocked-by-dialog' && step.error && !r.text?.includes(step.error)) {
        extra.add(`${pageName(r.programId, step.page)}：${step.error}`);
      } else if (!step.ok && step.error && !r.skipped && !['timeout', 'blocked-by-dialog'].includes(step.reason)) {
        extra.add(`${pageName(r.programId, step.page)}：${step.error}`);
      }
      for (const w of step.warnings || []) extra.add(w);
    }
    if (extra.size) clean = false;
    for (const e of extra) details.push(`　${e}`);
  }
  const allSkipped = res?.results?.length && res.results.every((r) => r.skipped);
  const timedOut = res?.results?.some((r) => r.result === 'timeout');
  let text = res?.message || res?.error || '抓取失败。';
  if (changed) text = '已更新';
  else if (timedOut) text = '抓取超时';
  else if (allSkipped) text = '都没登录，已跳过';
  else if (res?.ok) text = clean ? '本次无变化' : '抓取完成';
  else if (res?.results?.length) text = '没抓到';
  return {
    kind: res?.ok && clean ? 'ok' : res?.ok || allSkipped ? 'warn' : 'error',
    text,
    details,
    actions,
  };
}

function progressStatus(progress) {
  return {
    kind: progress.warn ? 'warn' : 'ok',
    text: `抓取中（${progress.done}/${progress.total} 个网站已完成）`,
    details: progress.details,
    progress: progress.done / progress.total,
  };
}

async function oneClick() {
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
    ui.status = oneClickStatus(res);
  } catch (err) {
    ui.status = { kind: 'error', text: err?.message || String(err) };
  } finally {
    ui.busy = false;
    render();
  }
}

// Progress comes from the background through session storage, so it also shows in a popup
// opened while a run (from this popup, a closed one, or the schedule) is going.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session') return;
  const progress = changes.progress?.newValue;
  if (progress?.running) {
    ui.busy = true;
    ui.status = progressStatus(progress);
    render();
  } else if (changes.lastOneClick?.newValue && ui.busy) {
    ui.status = oneClickStatus(changes.lastOneClick.newValue);
    ui.busy = false;
    refresh();
  }
});

async function exportAs(format) {
  const res = await send({ type: 'exportData', format, masked });
  if (!res?.ok) {
    ui.status = { kind: 'error', text: res?.error || '导出失败。' };
    render();
  }
}

// Line icons (24×24, stroked like the text around them), drawn as SVG.
const ICONS = {
  eye: [
    ['path', { d: 'M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0' }],
    ['circle', { cx: 12, cy: 12, r: 3 }],
  ],
  'eye-off': [
    ['path', { d: 'M10.73 5.08a10.74 10.74 0 0 1 11.2 6.57 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-1.44 2.49' }],
    ['path', { d: 'M14.08 14.16a3 3 0 0 1-4.24-4.24' }],
    ['path', { d: 'M17.48 17.5a10.75 10.75 0 0 1-15.42-5.15 1 1 0 0 1 0-.7 10.75 10.75 0 0 1 4.45-5.14' }],
    ['path', { d: 'm2 2 20 20' }],
  ],
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', stroke: 'currentColor',
    'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
  for (const [tag, attrs] of ICONS[name]) {
    const shape = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, value);
    svg.append(shape);
  }
  return svg;
}

function headerView() {
  return h('header', { class: 'top' },
    h('div', { class: 'brand' }, h('img', { src: '../../icons/icon-32.png', alt: '', width: 20, height: 20 }), 'AwardOwl'),
    h('div', { class: 'row top-actions' },
      h('button', {
        class: `ghost icon-button${masked ? ' on' : ''}`, 'aria-pressed': String(masked), onclick: () => setMasked(!masked),
        'aria-label': masked ? '显示数字' : '隐藏数字',
        'data-tip': masked ? '数字已隐藏（导出也打码）。点一下显示' : '点一下隐藏会员号、余额和金额，方便截图分享',
      }, icon(masked ? 'eye-off' : 'eye')),
      h('button', { class: 'ghost', onclick: () => { ui.showSettings = !ui.showSettings; render(); } }, ui.showSettings ? '收起设置' : '设置'),
    ),
  );
}

async function setSyncProgram(programId, enabled) {
  ui.savingPrograms = true;
  render();
  try {
    const res = await send({ type: 'setSyncProgram', programId, enabled });
    if (!res?.ok) throw new Error(res?.error || '无法保存同步项目。');
    ui.dashboard = res.dashboard;
    if (!ui.busy) ui.status = null;
  } catch (err) {
    ui.status = { kind: 'error', text: err?.message || String(err) };
  } finally {
    ui.savingPrograms = false;
    render();
    document.getElementById(`sync-${programId}`)?.focus();
  }
}

async function setUnitedTracker(trackerId, enabled) {
  ui.savingPrograms = true;
  render();
  try {
    const res = await send({ type: 'setUnitedTracker', trackerId, enabled });
    if (!res?.ok) throw new Error(res?.error || '无法更新追踪项。');
    ui.dashboard = res.dashboard;
    ui.status = null;
  } catch (err) {
    ui.status = { kind: 'error', text: err?.message || String(err) };
  } finally {
    ui.savingPrograms = false;
    render();
    document.getElementById(`track-${trackerId}`)?.focus();
  }
}

function unitedTrackingView(disabled) {
  const active = unitedTrackers(ui.dashboard?.settings);
  return h('div', { class: 'tracking-options' },
    h('div', { class: 'tracking-toolbar' },
      h('button', { class: 'link', 'aria-expanded': String(ui.showUnitedTracking), onclick: () => {
        ui.showUnitedTracking = !ui.showUnitedTracking;
        render();
        document.getElementById('manage-united-tracking')?.focus();
      }, id: 'manage-united-tracking' }, '管理 United 追踪项'),
      h('span', { class: 'muted small' }, `已追踪 ${active.length} 项`)),
    ui.showUnitedTracking ? h('ul', { class: 'tracking-list' }, UNITED_TRACKERS.map(({ id, label }) => {
      const enabled = active.includes(id);
      const action = enabled ? '移除' : '添加';
      return h('li', null, h('span', null, label),
        h('button', { id: `track-${id}`, class: enabled ? 'link' : 'link tracking-add',
          'aria-label': `${action} ${label}`, disabled, onclick: () => setUnitedTracker(id, !enabled) }, action));
    })) : null,
  );
}

function tabView() {
  const programs = selectedPrograms(ui.dashboard?.settings);
  const syncable = syncablePrograms(ui.dashboard?.settings);
  const blocked = !ui.dashboard || ui.busy || ui.savingPrograms;
  return h('section', { class: 'card tab' },
    h('p', { class: 'tab-title' }, '抓取积分、里程和券'),
    h('fieldset', { class: 'sync-programs', disabled: blocked },
      h('legend', null, '同步项目'),
      h('div', { class: 'row' }, PROGRAMS.map((program) => h('label', { class: 'check' },
        h('input', {
          id: `sync-${program.id}`, type: 'checkbox', checked: programs.includes(program),
          onchange: (event) => setSyncProgram(program.id, event.target.checked),
        }),
        program.name,
      ))),
    ),
    programs.some(({ id }) => id === 'united') ? unitedTrackingView(blocked) : null,
    h('div', { class: 'row' },
      h('button', { class: 'primary', disabled: blocked || !syncable.length, onclick: oneClick }, ui.busy ? '抓取中…' : '一键抓取'),
    ),
  );
}

// Hides the result box. The last one-click result is dropped too, so reopening the popup
// within 10 minutes doesn't bring it back.
function closeStatus() {
  ui.status = null;
  chrome.storage.session.remove('lastOneClick').catch(() => {});
  render();
}

function statusView() {
  const s = ui.status;
  const running = s.progress != null;
  return h('section', { class: `status ${s.kind}`, role: 'status' },
    h('div', { class: 'status-head' },
      h('p', null, shownText(s.text)),
      running ? null : h('button', { class: 'status-close', 'aria-label': '关闭', 'data-tip': '关闭', onclick: closeStatus }, '×')),
    s.progress != null ? h('progress', { class: 'progress', max: 1, value: s.progress }) : null,
    s.details?.length ? h('ul', null, s.details.filter(Boolean).map((detail) =>
      typeof detail === 'string' ? h('li', null, shownText(detail)) : h('li', null,
        h('strong', null, shownText(detail.text)),
        detail.items ? h('ul', { class: 'status-items' }, detail.items.map((text) => h('li', null, shownText(text)))) : null,
      ))) : null,
    s.actions?.length
      ? h('div', { class: 'row' }, s.actions.map((a) =>
        h('button', { class: 'secondary', onclick: () => chrome.tabs.create({ url: a.url }) }, a.label)))
      : null,
  );
}

const autoEnabled = (s) => Boolean(s?.autoCapture || s?.autoRefreshDays > 0);
const siteNames = (programs) => programs.map((program) => program.site).join(' 和 ');
const programsWithoutPermission = (programs) =>
  programs.filter((program) => !ui.dashboard?.grantedPrograms?.includes(program.id));

// chrome.permissions.request needs a fresh user click, so it is always the first await in a
// click handler. On some platforms the permission prompt closes the popup; anything that must
// happen regardless (saving settings) is sent to the background before the prompt opens.
const requestHostPermission = (programs) =>
  chrome.permissions.request({ origins: programs.flatMap((program) => program.origins) });

function permissionView(programs) {
  return h('section', { class: 'status warn', role: 'status' },
    h('p', null, `自动刷新需要读取 ${siteNames(programs)} 的权限。`),
    h('div', { class: 'row' },
      h('button', {
        class: 'primary',
        onclick: async () => {
          send({ type: 'disarmOneClick' });
          const granted = await requestHostPermission(programs);
          ui.status = granted ? { kind: 'ok', text: `已授予读取 ${siteNames(programs)} 的权限。` } : { kind: 'error', text: '没有授权。' };
          await refresh();
        },
      }, '授予权限'),
    ),
  );
}

const AUTO_RESULT_TEXT = { ok: '成功', partial: '部分成功', 'login-needed': '需要重新登录',
  'blocked-by-dialog': '网页弹窗挡住了抓取', failed: '失败', running: '进行中', timeout: '抓取超时' };

function settingsView() {
  const s = ui.dashboard?.settings || { reminderDays: [180, 60, 7], staleDays: 30, autoCapture: false, autoRefreshDays: 0 };
  const auto = ui.dashboard?.auto || {};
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
  const lastRun = PROGRAMS.filter((p) => auto[p.id]?.lastAttemptAt).map((p) => {
    const a = auto[p.id];
    const line = `${p.name} 上次刷新：${new Date(a.lastAttemptAt).toLocaleString('zh-CN', { hour12: false })}，${AUTO_RESULT_TEXT[a.lastResult] || a.lastResult}`;
    const page = p.pages.find(({ page }) => page === a.lastBlockedPage);
    return h('p', { class: 'muted small' }, line, page ? h('button', { class: 'link', onclick: () => chrome.tabs.create({ url: page.url }) }, '打开账户页') : null);
  });
  const theme = savedTheme();
  const setTheme = (id) => {
    try {
      localStorage.setItem('theme', id);
    } catch {}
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
    ...lastRun,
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

function upcomingExpirationsView() {
  if (!ui.dashboard) return null;
  const upcomingExpirations = upcomingExpirationsFor(ui.dashboard.accounts);
  return h('section', { class: `card expiry-summary${upcomingExpirations.length ? '' : ' is-clear'}`, 'aria-labelledby': 'expiry-summary-title' },
    h('header', { class: 'expiry-summary-head' },
      h('h2', { id: 'expiry-summary-title' }, `${UPCOMING_EXPIRY_DAYS} 天内到期`),
      upcomingExpirations.length ? null : h('strong', { class: 'expiry-summary-good' }, 'Good'),
    ),
    upcomingExpirations.length ? h('ol', { class: 'expiry-summary-list', role: 'list' }, upcomingExpirations.map(({ item, programName, memberLast4 }) => {
      const { name, value } = rewardParts(item);
      const displayValue = item.balance != null ? shownNumber(item.balance) : item.amount != null ? shownMoney(item) : value;
      return h('li', { class: `expiry-summary-item ${item.urgency}` },
        h('div', { class: 'expiry-summary-main' },
          h('span', { class: 'award-label' }, name, displayValue ? h('b', { class: 'award-value' }, ` ${displayValue}`) : null),
          h('span', { class: 'expiry-summary-meta' },
            `${programName}${memberLast4 ? ` ··${shownMember(memberLast4)}` : ''}`,
            h('span', null, `${item.deadlineLabel || '到期'} `, h('time', { datetime: item.expiresAt }, item.expiresAt),
              item.expiresInferred ? '（推算）' : null),
          ),
        ),
        h('span', { class: 'badge' }, badgeText(item)),
      );
    })) : null,
  );
}

function awardView(a) {
  const when = a.expiresAt ? `${a.deadlineLabel || '到期'} ${a.expiresAt}` : a.expiresText || '页面没写过期日';
  return h('li', { class: `award ${a.urgency}` },
    h('div', { class: 'award-main' },
      h('span', { class: `award-label${a.details?.length ? ' info' : ''}`, 'data-tip': a.details?.join('\n') || null },
        rewardParts(a).name, rewardParts(a).value ? h('b', { class: 'award-value' }, ` ${a.amount != null ? shownMoney(a) : rewardParts(a).value}`) : null),
      h('span', { class: 'award-date' }, when),
    ),
    h('span', { class: 'badge' }, badgeText(a)),
  );
}

// The points expiry box. A date the site shows is plain; an inferred one is labelled "· 推算",
// underlined, and its formula is in the hover text instead of a paragraph under the card.
// Nothing to say while data is fresh. A piece not read for the stale period (30 days by default)
// gets a small amber "1 个月 2 天前" right where it is shown, so only that piece looks out of date.
function staleMark(timestamp) {
  const today = ui.dashboard?.today;
  const staleDays = ui.dashboard?.settings?.staleDays ?? 30;
  if (staleAge(timestamp, today, staleDays) == null) return null;
  const day = localDateOf(timestamp);
  return h('span', { class: 'stale-mark', 'data-tip': `上次更新 ${day}，超过 ${staleDays} 天。点「一键抓取」刷新` },
    `${spanText(day, today)}前`);
}

// The balance box: the number, and under it how long the points last. A date the site shows is
// plain; an inferred one is marked "· 推算"; formulas and rules are in the hover text.
function balanceStat(acc, program, label) {
  const p = acc.points || {};
  return h('div', null,
    h('dt', null, label, staleMark(acc.pointsCapturedAt ?? acc.capturedAt)),
    h('dd', null, shownNumber(p.balance)),
    h('div', { class: 'expiry' }, expiryLines(p, program, acc.account?.tier)));
}

function expiryLines(p, program, tier) {
  const today = ui.dashboard?.today;
  const line = (...parts) => h('span', { class: 'line' }, parts);
  if (pointsExpiryExempt(program, tier, p)) return [line(program?.pointsNeverExpireLabel || '不过期')];
  // An active account: the date keeps moving out, so no countdown until a reminder is near.
  if (expiryIsFar(p, today, ui.dashboard?.settings)) {
    const ago = spanText(p.lastActivity, today);
    const tip = [
      `${program?.name || ''} ${program?.inactivityRule || '一段时间没有活动，积分才会过期'}。`,
      `按最近一次活动 ${p.lastActivity}，最早 ${p.expiresAt} 过期${p.expiresInferred ? '（推算）' : ''}；有新活动会往后推。`,
      `离过期不到 ${firstReminderDays(ui.dashboard?.settings)} 天时才显示日期并提醒。`,
    ].join('\n');
    return [line(h('span', { class: 'calm info', 'data-tip': tip }, '持续有效')), line(`最近活动 ${ago ? `${ago}前` : '今天'}`)];
  }
  if (p.expiresAt) {
    const tip = p.expiresInferred
      ? `推算：${program?.inferredNote?.(p.lastActivity) || `最后一次积分活动 ${p.lastActivity}。`}`
      : `网站显示的过期日${p.lastActivity ? `\n最后一次积分活动 ${p.lastActivity}` : ''}`;
    return [
      line(h('span', { class: `date info${p.expiresInferred ? ' inferred' : ''}`, 'data-tip': tip }, `${p.expiresAt} 到期`),
        p.expiresInferred ? h('span', { class: 'tag' }, ' · 推算') : null),
      timeLeft(p.expiresAt) ? line(timeLeft(p.expiresAt)) : null,
    ];
  }
  return [line(h('span', { class: 'unknown info', 'data-tip': program?.pointsNote || '还没读到过期日。' }, '有效期未知'))];
}

function unitedMetrics(acc) {
  // A single expiry row that equals the balance is already listed below with its date.
  const travelBankCredit = acc.credits?.travelBank;
  const travelBank = travelBankCredit?.entries?.length === 1 && travelBankCovered(travelBankCredit) ? null : travelBankCredit?.balance;
  const plusPoints = acc.credits?.plusPoints?.balance;
  const progress = acc.premierProgress;
  const metric = (name, value, readAt) => h('div', null, h('dt', null, name, staleMark(readAt)), h('dd', null, value));
  const metrics = [
    acc.points?.balance != null ? balanceStat(acc, programById(acc.program), '里程') : null,
    travelBank ? metric('TravelBank 总余额', shownMoney(travelBank), travelBankCredit.capturedAt) : null,
    plusPoints != null ? metric('PlusPoints', shownNumber(plusPoints), acc.credits.plusPoints.capturedAt) : null,
    progress ? progressMetric(progress, acc.account?.tier, staleMark(progress.capturedAt ?? acc.capturedAt)) : null,
  ].filter(Boolean);
  return metrics.length ? h('dl', { class: 'stats united-metrics' }, metrics) : null;
}

// Qualifying progress, the gap to the next tier and the end of the qualifying year, in one box.
// A progress bar from 0 to the top tier, with a tick per tier threshold and the current value
// written above the end of the fill ("5,309 PQP"). Ticks: reached (on the fill), held (the
// member's current tier, e.g. Platinum from a credit card, though the nights are short of it),
// next (the tier after the current one; with the tier unknown, the first one not reached).
// Hovering a threshold number names its tier.
const tierKey = (name) => String(name || '').toLowerCase().replace(/[®™℠]/g, '').replace(/^lifetime\s+/, '').replace(/\s+/g, ' ').trim();
function meter(value, unit, ticks, { current, next: nextTier } = {}, short = fmtNumber, display = fmtNumber) {
  if (value == null || !ticks?.length) return null;
  const max = ticks[ticks.length - 1].at;
  const share = Math.min(100, Math.max(0, (value / max) * 100));
  const pct = (n) => `${Math.min(100, Math.max(0, (n / max) * 100))}%`;
  const heldUpTo = ticks.findIndex((t) => tierKey(t.name).startsWith(tierKey(current)) && tierKey(current));
  const next = (nextTier && ticks.find((t) => t.name.startsWith(nextTier))) || ticks.find((t, i) => value < t.at && i > heldUpTo);
  const state = (t, i) => (value >= t.at ? ' reached' : i === heldUpTo ? ' held' : t === next ? ' next' : '');
  const hint = (t, i) => `${t.name}：${display(t.at)}${state(t, i) === ' held' ? '（你已有此等级）' : state(t, i) === ' next' ? '（下一档）' : ''}`;
  // Keep the value label inside the bar's width at either end.
  const align = share < 25 ? 'start' : share > 75 ? 'end' : 'middle';
  return h('div', {
    class: 'meter', role: 'img',
    'aria-label': `${display(value)} ${unit}，${next && value < next.at ? `下一档 ${next.name} ${display(next.at)}` : '没有更高一档'}`,
  },
    h('div', { class: 'meter-value' }, h('span', { class: `at-${align}`, style: `left: ${share}%` }, `${display(value)} ${unit}`)),
    h('div', { class: 'meter-track' },
      h('div', { class: 'meter-fill', style: `width: ${share}%` }),
      ticks.map((t, i) => h('span', { class: `meter-tick${state(t, i)}`, style: `left: ${pct(t.at)}` }))),
    h('div', { class: 'meter-labels' }, ticks.map((t, i) =>
      h('span', { class: state(t, i).trim() || null, style: `left: ${pct(t.at)}`, 'data-tip': hint(t, i) }, short(t.at)))),
  );
}

const thousands = (n) => (n >= 1000 ? `${n / 1000}k` : String(n));

// Ways to the next tier. Each way is a small card; cards side by side are alternatives ("or"
// between them), bars stacked in one card must all be met ("+" between them, United's PQP + PQF).
function eitherOf(paths) {
  const ways = paths.map((path) => (Array.isArray(path) ? path.filter(Boolean) : [path].filter(Boolean))).filter((p) => p.length);
  const card = (bars) => h('div', { class: 'meter-way' }, bars.flatMap((bar, j) => (j ? [h('div', { class: 'meter-and' }, '+'), bar] : [bar])));
  if (ways.length < 2) return ways[0]?.length > 1 ? card(ways[0]) : ways[0]?.[0] || null;
  return h('div', { class: 'meter-ways' }, ways.flatMap((bars, i) => (i ? [h('div', { class: 'meter-or' }, 'or'), card(bars)] : [card(bars)])));
}

// Qualifying progress: a bar per measure, the gap to the next tier and the deadline.
function progressBox(title, meters, gap, deadline, mark = null) {
  const today = ui.dashboard?.today;
  const left = deadline && today ? daysBetween(today, deadline) : null;
  const deadlineText = deadline ? `${deadline} 截止${left != null && left > 0 ? ` · 还剩 ${spanText(today, deadline)}` : left === 0 ? ' · 今天' : ''}` : null;
  const hint = meters.some((m) => m && (Array.isArray(m) ? m.some(Boolean) : m.classList?.contains('meter')))
    ? h('span', { class: 'info', 'data-tip': '停在刻度数字上，看是哪个等级的门槛' }) : null;
  return h('div', { class: 'wide' }, h('dt', null, title, hint, mark), eitherOf(meters),
    [gap, deadlineText].filter(Boolean).map((note) => h('p', { class: 'metric-note' }, note)));
}

function progressMetric(progress, tier, mark = null) {
  const ticks = premierTicks(progress.year);
  const tiers = { current: tier, next: nextPremierTier(progress, tier)?.name };
  // Without ticks (an unknown year) the bars can't be drawn, so keep the numbers.
  if (!ticks) {
    return progressBox(`${progress.year ? `${progress.year} 年` : ''}保级进度`,
      [h('dd', null, `${fmtNumber(progress.pqp)} PQP / ${fmtNumber(progress.pqf)} PQF`)], premierGapText(progress, tier), premierDeadline(progress), mark);
  }
  return progressBox(`${progress.year} 年保级进度`,
    [meter(progress.pqp, 'PQP', ticks.pqp, tiers, thousands),
      ticks.combo && [meter(progress.pqp, 'PQP', ticks.combo.pqp, tiers, thousands), meter(progress.pqf, 'PQF', ticks.combo.pqf, tiers)]],
    premierGapText(progress, tier), premierDeadline(progress), mark);
}

function tierProgressMetric(acc) {
  const progress = acc.tierProgress;
  if (!progress) return null;
  const { program, account } = acc;
  const tiers = { current: account?.tier, next: nextTierName(program, account?.tier) };
  const units = { nights: '晚', basePoints: '基础积分', qualifyingPoints: '合格积分', stays: '次入住', eligibleSpend: '合格消费',
    mqd: 'MQD', loyaltyPoints: 'Loyalty Points', statusPoints: 'Status Points' };
  const dollars = (value) => `$${fmtNumber(value)}`;
  const bar = (key) => {
    if (key === 'eligibleSpend' && masked && progress[key] != null) {
      return h('p', { class: 'metric-note' }, '合格消费已隐藏');
    }
    const short = key === 'eligibleSpend' ? (value) => `$${thousands(value)}` : thousands;
    const display = key === 'eligibleSpend' ? dollars : fmtNumber;
    return meter(progress[key], units[key], tierTicks(program, key), tiers, short, display);
  };
  const paths = tierPaths(program, account?.tier).filter((path) => path.some((key) => progress[key] != null))
    .map((path) => path.map((key) => bar(key) || h('p', { class: 'metric-note' }, `${key === 'nights' ? '房晚' : units[key]}待同步`)));
  const meters = paths.length ? paths : Object.keys(units).map(bar).filter(Boolean);
  const gap = tierGapText(program, progress, account?.tier);
  return progressBox(`${progress.year} 年会籍进度`, meters, gap && shownText(gap), tierDeadline(progress),
    staleMark(progress.capturedAt ?? acc.capturedAt));
}

// Small boxes share one row (two or three columns, by how many there are); wide ones follow.
function statsGrid(boxes, ...wide) {
  const small = boxes.filter(Boolean);
  return h('dl', { class: 'stats', style: `grid-template-columns: repeat(${Math.min(3, Math.max(1, small.length))}, minmax(0, 1fr))` },
    small, wide.filter(Boolean));
}

function accountView(acc, handle = null) {
  const p = acc.points || {};
  const program = programById(acc.program);
  const balanceLabel = program?.balanceLabel || '积分';
  const tracksAwards = program?.tracksAwards !== false;
  const remove = async () => {
    const who = acc.account?.memberLast4 ? ` ··${acc.account.memberLast4}` : '';
    if (!confirm(`删除 ${acc.programName}${who} 的本地数据？`)) return;
    await send({ type: 'deleteAccount', accountKey: acc.accountKey });
    await refresh();
  };
  const isUnited = acc.program === 'united';
  const metrics = isUnited ? unitedMetrics(acc) : null;
  const cash = acc.credits?.biltCash ?? acc.credits?.alaskaWallet;
  const cashLabel = acc.program === 'alaska' ? 'Wallet 可用余额' : 'Bilt Cash';
  // Marriott's Awards panel keeps listing certificates after they expire; they can't be used, so hide them.
  const current = acc.awards.filter((a) => a.daysLeft == null || a.daysLeft >= 0);
  const expired = acc.awards.length - current.length;
  return h('article', { class: 'card account' },
    h('div', { class: 'acc-head' },
      h('div', { class: 'acc-title' },
        handle,
        acc.programName,
        acc.account?.memberLast4 ? h('span', { class: 'muted' }, ` ··${shownMember(acc.account.memberLast4)}`) : null),
      acc.account?.tier ? h('span', { class: `chip${tierTone(acc.account.tier) ? ` tier-${tierTone(acc.account.tier)}` : ''}` }, acc.account.tier) : null,
    ),
    isUnited ? metrics : statsGrid([
      balanceStat(acc, program, balanceLabel),
      cash?.balance
        ? h('div', null, h('dt', null, cashLabel, staleMark(cash.capturedAt)), h('dd', null, shownMoney(cash.balance)))
        : null,
    ], tierProgressMetric(acc)),
    tracksAwards && acc.awardsCapturedAt && staleMark(acc.awardsCapturedAt)
      ? h('p', { class: 'awards-head' }, '券列表', staleMark(acc.awardsCapturedAt))
      : null,
    current.length
      ? h('ul', { class: 'awards' }, current.map(awardView))
      : tracksAwards ? h('p', { class: 'muted small' }, acc.awardsCapturedAt ? '账户里没有能用的券。' : '还没读到券的数据。') : null,
    expired ? h('p', { class: 'muted small' }, `另有 ${expired} 项已过期。`) : null,
    h('div', { class: 'acc-foot' }, h('button', { class: 'link', onclick: remove }, '删除这条记录')),
  );
}

// Card order: the user's own, by drag and drop or ↑/↓ on a card's handle. Like the theme it only
// concerns this popup, so it lives in the popup's localStorage.
function savedOrder() {
  try {
    const order = JSON.parse(localStorage.getItem('accountOrder') || '[]');
    return Array.isArray(order) ? order.filter((key) => typeof key === 'string') : [];
  } catch {
    return [];
  }
}
function saveOrder(order) {
  try {
    localStorage.setItem('accountOrder', JSON.stringify(order));
  } catch {}
}
const shownKeys = () => applyOrder(ui.dashboard?.accounts || [], savedOrder()).map((acc) => acc.accountKey);
function reorder(order, focusKey) {
  saveOrder(order);
  render();
  if (focusKey) document.querySelector(`.account[data-key="${CSS.escape(focusKey)}"] .drag-handle`)?.focus();
}

// Dragging starts only from the handle, so text in a card can still be selected.
let dragKey = null;
const clearDropMarks = () => document.querySelectorAll('.drop-before, .drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
const dropAfter = (card, event) => event.clientY > card.getBoundingClientRect().top + card.offsetHeight / 2;

function dragHandle(key) {
  return h('button', {
    type: 'button', class: 'drag-handle', 'aria-label': '调整顺序：拖动，或按上下方向键', 'data-tip': '拖动调整顺序',
    onpointerdown: (event) => event.currentTarget.closest('.account')?.setAttribute('draggable', 'true'),
    onkeydown: (event) => {
      const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      if (!step) return;
      event.preventDefault();
      reorder(stepKey(shownKeys(), key, step), key);
    },
  }, '⠿');
}

function draggable(card, key) {
  card.dataset.key = key;
  card.addEventListener('dragstart', (event) => {
    dragKey = key;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', key);
    hideTip();
    requestAnimationFrame(() => card.classList.add('dragging'));
  });
  card.addEventListener('dragover', (event) => {
    if (!dragKey || dragKey === key) return;
    event.preventDefault();
    clearDropMarks();
    card.classList.add(dropAfter(card, event) ? 'drop-after' : 'drop-before');
  });
  card.addEventListener('drop', (event) => {
    if (!dragKey || dragKey === key) return;
    event.preventDefault();
    const moved = dragKey;
    reorder(moveKey(shownKeys(), moved, key, dropAfter(card, event)));
  });
  // A press on the handle that never became a drag: the card stops being draggable again.
  card.addEventListener('pointerup', () => {
    if (!dragKey) card.removeAttribute('draggable');
  });
  card.addEventListener('dragend', () => {
    dragKey = null;
    card.removeAttribute('draggable');
    card.classList.remove('dragging');
    clearDropMarks();
  });
  return card;
}

function accountsView() {
  const accounts = applyOrder(ui.dashboard?.accounts || [], savedOrder());
  if (!accounts.length) {
    return h('section', { class: 'empty' },
      h('p', null, '还没有数据'),
      h('p', { class: 'muted small' }, '勾选同步项目，登录对应的网站，然后点「一键抓取」。'),
    );
  }
  return h('section', { class: 'accounts' },
    accounts.map((acc) => (accounts.length > 1 ? draggable(accountView(acc, dragHandle(acc.accountKey)), acc.accountKey) : accountView(acc))));
}

function footerView() {
  return h('footer', { class: 'bottom' },
    h('span', { class: 'muted small' }, '数据只存在这个浏览器里'),
    h('div', { class: 'row' },
      h('button', { class: 'secondary', onclick: () => exportAs('csv') }, `导出 CSV${masked ? '（已打码）' : ''}`),
      h('button', { class: 'secondary', onclick: () => exportAs('json') }, `导出 JSON${masked ? '（已打码）' : ''}`),
    ),
  );
}

// Hover hints: shown after a short pause (the browser's own title tooltip waits about a second,
// showing at once flickers while the mouse passes over), above the element and kept inside the
// popup. Elements opt in with data-tip. Keyboard focus shows them straight away.
const tip = document.body.appendChild(h('div', { class: 'tip', role: 'tooltip', hidden: true }));
function showTip(target) {
  tip.textContent = target.dataset.tip;
  tip.hidden = false;
  const box = target.getBoundingClientRect();
  const width = tip.offsetWidth;
  const left = Math.min(Math.max(8, box.left + box.width / 2 - width / 2), document.documentElement.clientWidth - width - 8);
  const above = box.top - tip.offsetHeight - 6;
  tip.style.left = `${left}px`;
  tip.style.top = `${above >= 4 ? above : box.bottom + 6}px`;
}
const TIP_DELAY_MS = 350;
let tipTimer = null;
let tipTarget = null;
const hideTip = () => {
  clearTimeout(tipTimer);
  tipTarget = null;
  tip.hidden = true;
};
for (const type of ['mouseover', 'focusin']) {
  document.addEventListener(type, (event) => {
    const target = event.target.closest?.('[data-tip]');
    if (target === tipTarget) return;
    hideTip();
    if (!target) return;
    tipTarget = target;
    tipTimer = setTimeout(() => showTip(target), type === 'focusin' ? 0 : TIP_DELAY_MS);
  });
}
document.addEventListener('mouseleave', hideTip);
document.addEventListener('scroll', hideTip, true);

function render() {
  hideTip();
  const missing = programsWithoutPermission(syncablePrograms(ui.dashboard?.settings));
  app.replaceChildren(
    ...[
      headerView(),
      upcomingExpirationsView(),
      tabView(),
      ui.status ? statusView() : null,
      autoEnabled(ui.dashboard?.settings) && missing.length ? permissionView(missing) : null,
      ui.showSettings ? settingsView() : null,
      accountsView(),
      footerView(),
    ].filter(Boolean),
  );
}

async function init() {
  // A run may be going, or may have finished while no popup was open.
  const { progress, lastOneClick } = await chrome.storage.session.get(['progress', 'lastOneClick']).catch(() => ({}));
  if (progress?.running) {
    ui.busy = true;
    ui.status = progressStatus(progress);
  } else if (lastOneClick && Date.now() - Date.parse(lastOneClick.finishedAt) < 10 * 60 * 1000) {
    ui.status = oneClickStatus(lastOneClick);
  }
  render();
  await refresh();
}

init().catch((err) => {
  ui.status = { kind: 'error', text: err?.message || String(err) };
  render();
});
