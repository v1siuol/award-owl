// The passport, in a tab of its own (the popup is too narrow for a chart): each account's history
// (lib/series.js) as the years of its status above the base, and a chart per number with the reads
// behind it, where a value read wrong can be deleted. One date range scopes every chart.

import { savedLanguagePref, t } from '../lib/i18n.js';
import { MEMBER_MASK, memberText } from '../lib/mask.js';
import { RANGES, chartMetrics, chartRange, spansIn, statusYears } from '../lib/passport.js';
import { programById } from '../lib/programs.js';
import { tierTone } from '../lib/tiers.js';
import { h, icon } from './dom.js';
import { spanDates, trendChart, valueText } from './passport-chart.js';
import { applyLanguage, applyTheme, readPref, savedOrder, savedTheme, send, writePref } from './ui.js';
import { brandIcon } from './views/brand.js';

const RANGE_LABELS = { '3m': '近 3 个月', '1y': '近 1 年', all: '全部', custom: '自定义' };

const app = document.getElementById('app');
const page = {
  data: null,
  error: null,
  range: [...RANGES, 'custom'].includes(readPref('passportRange')) ? readPref('passportRange') : '1y',
  custom: null,
  masked: readPref('masked') === '1',
  statusYear: null, // the year the status list shows (statusView)
  metric: new Map(), // account key -> the metric its chart shows
  picked: null, // { key, metric, from }: the span picked on a chart, marked in its table
};

async function load() {
  const res = await send({ type: 'passportData' }).catch((err) => ({ ok: false, error: err.message }));
  if (res?.ok) page.data = res;
  else page.error = res?.error || t('没能读取数据。');
}

function accountName(record) {
  const program = programById(record.program);
  const suffix = record.account?.memberSuffix;
  const member = suffix && memberText(page.masked ? MEMBER_MASK : suffix);
  return [record.programName || program?.name, program?.cardName?.(record), member].filter(Boolean).join(' · ');
}

// The accounts in the popup's own order, then the rest by name.
function orderedAccounts() {
  const records = Object.values(page.data.records);
  const order = savedOrder();
  const rank = (record) => (order.includes(record.accountKey) ? order.indexOf(record.accountKey) : order.length);
  return records.sort((a, b) => rank(a) - rank(b) || String(a.programName).localeCompare(String(b.programName)));
}

const tierChip = (tier) => h('span', { class: `chip${tierTone(tier) ? ` tier-${tierTone(tier)}` : ''}` }, tier);

// The status of each account in one year, the year picked above the list (this year when it has
// any, else the latest that does). An account without a status above the base that year is left out.
function statusView(accounts) {
  const byAccount = accounts.map((record) => ({ record, years: statusYears(record.program, page.data.series[record.accountKey]?.tier) }));
  const years = [...new Set(byAccount.flatMap(({ years: list }) => list.map(({ year }) => year)))].sort((a, b) => b - a);
  if (!years.length) {
    return h('section', { class: 'group' },
      h('h2', { class: 'group-title' }, t('会籍')),
      h('p', { class: 'group-note' }, t('还没有记下基础会籍以上的会籍。会籍从装上 AwardOwl 后开始记。')));
  }
  const thisYear = Number(page.data.today.slice(0, 4));
  const year = years.includes(page.statusYear) ? page.statusYear : years.includes(thisYear) ? thisYear : years[0];
  const rows = byAccount.flatMap(({ record, years: list }) => {
    const tiers = list.find((entry) => entry.year === year)?.tiers;
    return tiers ? h('div', { class: 'list-row status-row' },
      h('span', { class: 'account-name' }, brandIcon(record.program, 20), accountName(record)),
      h('span', { class: 'status-tiers' }, tiers.map(tierChip))) : [];
  });
  const pick = (picked) => {
    page.statusYear = picked;
    draw();
  };
  return h('section', { class: 'group' },
    h('div', { class: 'group-head' },
      h('h2', { class: 'group-title' }, t('会籍')),
      h('div', { class: 'segmented', role: 'group', 'aria-label': t('年份') }, [...years].reverse().map((option) =>
        h('button', { type: 'button', 'aria-pressed': String(option === year), onclick: () => pick(option) }, option)))),
    h('div', { class: 'card' }, rows));
}

function rangeView() {
  const pick = (range) => {
    page.range = range;
    writePref('passportRange', range);
    if (range === 'custom' && !page.custom) page.custom = chartRange('1y', page.data.today);
    draw();
  };
  const date = (end) => h('input', { type: 'date', value: page.custom?.[end] ?? '', max: page.data.today,
    'aria-label': end === 'from' ? t('开始日期') : t('结束日期'),
    onchange: (event) => { page.custom = { ...page.custom, [end]: event.target.value }; draw(); } });
  return h('div', { class: 'range-row' },
    h('div', { class: 'segmented', role: 'group', 'aria-label': t('时间范围') }, [...RANGES, 'custom'].map((range) =>
      h('button', { type: 'button', 'aria-pressed': String(page.range === range), onclick: () => pick(range) }, t(RANGE_LABELS[range])))),
    page.range === 'custom' ? h('span', { class: 'custom-range' }, date('from'), '–', date('to')) : null);
}

async function deleteSpan(record, metric, span) {
  const what = `${metric.label} ${valueText(span.v, metric, page.masked)}（${spanDates(span)}）`;
  if (!confirm(t('删除这一段记录？\n{what}\n删除后不能恢复。', { what }))) return;
  const res = await send({ type: 'deleteSpan', accountKey: record.accountKey, metric: metric.metric, from: span.from })
    .catch((err) => ({ ok: false, error: err.message }));
  if (!res?.ok) {
    alert(res?.error || t('删除失败。'));
    return;
  }
  page.picked = null;
  await load();
  draw();
}

function spanTable(record, metric, spans) {
  const picked = page.picked?.key === record.accountKey && page.picked.metric === metric.metric ? page.picked.from : null;
  return h('details', { class: 'span-table', open: picked != null },
    h('summary', null, t('全部记录（{n} 段）', { n: spans.length })),
    h('table', null,
      h('thead', null, h('tr', null, h('th', null, t('值')), h('th', null, t('读到的日期')), h('th', null))),
      h('tbody', null, [...spans].reverse().map((span) =>
        h('tr', { class: span.from === picked ? 'picked' : null },
          h('td', { class: 'num' }, valueText(span.v, metric, page.masked), span.year ? h('span', { class: 'muted' }, ` · ${span.year}`) : null),
          h('td', null, spanDates(span)),
          h('td', { class: 'actions' }, h('button', { type: 'button', class: 'link destructive', onclick: () => deleteSpan(record, metric, span) }, t('删除'))))))));
}

function accountView(record, range, width) {
  const metrics = chartMetrics(record, page.data.series[record.accountKey]);
  if (!metrics.length) return null;
  const chosen = metrics.find(({ metric }) => metric === page.metric.get(record.accountKey)) || metrics[0];
  const spans = spansIn(chosen.spans, range);
  const choose = (metric) => {
    page.metric.set(record.accountKey, metric);
    draw();
  };
  const onPick = (span) => {
    page.picked = { key: record.accountKey, metric: chosen.metric, from: span.from };
    draw();
  };
  return h('section', { class: 'group' },
    h('div', { class: 'group-head' }, h('h2', { class: 'group-title account-name' }, brandIcon(record.program, 18), accountName(record))),
    h('div', { class: 'passport-card' },
      metrics.length > 1 ? h('div', { class: 'segmented metric-tabs', role: 'group', 'aria-label': t('数字') }, metrics.map(({ metric, label }) =>
        h('button', { type: 'button', 'aria-pressed': String(metric === chosen.metric), onclick: () => choose(metric) }, label))) : null,
      spans.length
        ? trendChart({ metric: chosen, spans, range, width, masked: page.masked, onPick,
          selected: page.picked?.key === record.accountKey && page.picked.metric === chosen.metric ? page.picked.from : null })
        : h('p', { class: 'group-note' }, t('这段时间没有读到{label}。', { label: chosen.label })),
      spans.length ? spanTable(record, chosen, spans) : null));
}

function draw() {
  const header = h('header', { class: 'passport-head' },
    h('h1', { class: 'page-title' }, t('会籍护照')),
    h('button', { type: 'button', class: `ghost icon-button${page.masked ? ' on' : ''}`, 'aria-pressed': String(page.masked),
      'aria-label': page.masked ? t('显示数字') : t('隐藏数字'),
      onclick: () => { page.masked = !page.masked; writePref('masked', page.masked ? '1' : '0'); draw(); } }, icon(page.masked ? 'eye-off' : 'eye')));
  if (!page.data) {
    app.replaceChildren(h('div', { class: 'settings' }, header, page.error && h('p', { class: 'group-note notice warn' }, page.error)));
    return;
  }
  const accounts = orderedAccounts();
  const hasHistory = Object.values(page.data.series).some((account) => Object.keys(account).length);
  const range = chartRange(page.range, page.data.today, page.data.series, page.range === 'custom' ? page.custom : null);
  const width = Math.min(app.clientWidth || 640, 720) - 2 * 14;
  app.replaceChildren(h('div', { class: 'settings passport' },
    header,
    hasHistory ? [
      statusView(accounts),
      rangeView(),
      accounts.map((record) => accountView(record, range, width)),
    ] : h('p', { class: 'group-note' }, t('还没有历史记录：每次读取后，积分、会籍和进度会记在这里。'))));
}

let resizing = null;
window.addEventListener('resize', () => {
  clearTimeout(resizing);
  resizing = setTimeout(draw, 150);
});

applyTheme(savedTheme());
applyLanguage(await savedLanguagePref());
document.title = `AwardOwl · ${t('会籍护照')}`;
await load();
draw();
