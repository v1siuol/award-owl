// The passport (护照), in a tab of its own (the popup is too narrow for a chart): each account's
// history (lib/series.js) as the years of its status above the base, and a chart per number with
// the reads behind it, where a value read wrong can be deleted. One date range scopes every chart.
// Every section has its title on the left and what it is shown by on the right.

import { savedLanguagePref, t } from '../lib/i18n.js';
import { MEMBER_MASK, memberText } from '../lib/mask.js';
import { RANGES, chartMetrics, chartRange, spansIn, statusYears } from '../lib/passport.js';
import { programById } from '../lib/programs.js';
import { tierTone } from '../lib/tiers.js';
import { h, icon } from './dom.js';
import { spanDates, trendChart, valueText } from './passport-chart.js';
import { statusImage } from './passport-share.js';
import { applyLanguage, applyTheme, readPref, savedOrder, savedTheme, send, writePref } from './ui.js';
import { brandIcon } from './views/brand.js';

const OWL = new URL('../../icons/icon-128.png', import.meta.url).href;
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
  const held = byAccount.flatMap(({ record, years: list }) => {
    const tiers = list.find((entry) => entry.year === year)?.tiers;
    return tiers ? [{ record, tiers }] : [];
  });
  const rows = held.map(({ record, tiers }) => h('div', { class: 'list-row status-row' },
    h('span', { class: 'account-name' }, brandIcon(record.program, 20), accountName(record)),
    h('span', { class: 'status-tiers' }, tiers.map(tierChip))));
  // The image names each program only: no member number, whoever looks at it.
  const share = () => openShare(year, held.map(({ record, tiers }) => ({ programId: record.program,
    name: record.programName || programById(record.program)?.name || record.program, tiers })));
  const pick = (picked) => {
    page.statusYear = picked;
    draw();
  };
  return h('section', { class: 'group' },
    h('div', { class: 'group-head' },
      h('h2', { class: 'group-title' }, t('会籍')),
      h('div', { class: 'head-controls' },
        h('div', { class: 'segmented', role: 'group', 'aria-label': t('年份') }, [...years].reverse().map((option) =>
          h('button', { type: 'button', 'aria-pressed': String(option === year), onclick: () => pick(option) }, option))),
        h('button', { type: 'button', class: 'ghost icon-button', 'aria-label': t('生成 {year} 年会籍图片', { year }),
          'data-tip': t('生成 {year} 年会籍图片', { year }), onclick: share }, icon('share')))),
    h('div', { class: 'card' }, rows));
}

// The image of a year's status (passport-share.js) over the page, to copy or save.
async function openShare(year, rows) {
  const blob = await statusImage({ year, rows });
  const url = URL.createObjectURL(blob);
  const note = h('p', { class: 'group-note', role: 'status' });
  const close = () => {
    sheet.remove();
    URL.revokeObjectURL(url);
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (event) => { if (event.key === 'Escape') close(); };
  const copy = async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      note.textContent = t('已复制图片。');
    } catch {
      note.textContent = t('没能复制，可以保存后再分享。');
    }
  };
  const sheet = h('div', { class: 'share-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('分享图片'),
    onclick: (event) => { if (event.target === sheet) close(); } },
    h('div', { class: 'share-panel' },
      h('img', { src: url, alt: t('{year} 年会籍', { year }) }),
      h('div', { class: 'share-actions' },
        h('button', { type: 'button', class: 'primary', onclick: copy }, t('复制图片')),
        h('a', { class: 'button-like', href: url, download: `awardowl-status-${year}.png` }, t('保存')),
        h('button', { type: 'button', class: 'button-like', onclick: close }, t('关闭'))),
      note));
  document.addEventListener('keydown', onKey);
  document.body.append(sheet);
  sheet.querySelector('button.primary').focus();
}

// The charts' section: its title, and the range every chart below shows on the right.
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
  return h('div', { class: 'group' },
    h('div', { class: 'group-head' },
      h('h2', { class: 'group-title' }, t('趋势')),
      h('div', { class: 'head-controls' },
        page.range === 'custom' ? h('span', { class: 'custom-range' }, date('from'), '–', date('to')) : null,
        h('div', { class: 'segmented', role: 'group', 'aria-label': t('时间范围') }, [...RANGES, 'custom'].map((range) =>
          h('button', { type: 'button', 'aria-pressed': String(page.range === range), onclick: () => pick(range) }, t(RANGE_LABELS[range])))))));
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
    h('div', { class: 'group-head' },
      h('h2', { class: 'group-title account-name' }, brandIcon(record.program, 18), accountName(record)),
      metrics.length > 1 ? h('div', { class: 'segmented', role: 'group', 'aria-label': t('数字') }, metrics.map(({ metric, label }) =>
        h('button', { type: 'button', 'aria-pressed': String(metric === chosen.metric), onclick: () => choose(metric) }, label))) : null),
    h('div', { class: 'passport-card' },
      spans.length
        ? trendChart({ metric: chosen, spans, range, width, masked: page.masked, onPick,
          selected: page.picked?.key === record.accountKey && page.picked.metric === chosen.metric ? page.picked.from : null })
        : h('p', { class: 'group-note' }, t('这段时间没有读到{label}。', { label: chosen.label })),
      spans.length ? spanTable(record, chosen, spans) : null));
}

function draw() {
  const header = h('header', { class: 'passport-head' },
    h('h1', { class: 'page-title' }, h('img', { src: OWL, alt: '', width: 28, height: 28 }), t('护照')),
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
document.title = `AwardOwl · ${t('护照')}`;
await load();
draw();
