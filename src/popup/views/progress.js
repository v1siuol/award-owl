// Qualifying progress in one box: the title with the time left in the qualifying year on its right
// (the date on hover), a progress bar per measure, and one line with the gap to the next tier.
// A bar runs from 0 to the top tier, with a tick per tier threshold and the current value written
// above the end of the fill ("5,309 PQP"). Ticks: reached (on the fill), held (the member's
// current tier, e.g. Platinum from a credit card, though the nights are short of it), next (the
// tier after the current one; with the tier unknown, the first one not reached). Hovering a
// threshold number names its tier.

import { daysBetween, spanText } from '../../lib/dates.js';
import { biltStatusNotes, nextTierName, tierDeadline, tierGapText, tierPaths, tierTicks } from '../../lib/tiers.js';
import { nextPremierTier, premierDeadline, premierGapText, premierTicks } from '../../lib/united-benefits.js';
import { h } from '../dom.js';
import { fmtNumber, shownText, ui } from '../ui.js';
import { t } from '../../lib/i18n.js';

const tierKey = (name) => String(name || '').toLowerCase().replace(/[®™℠]/g, '').replace(/^lifetime\s+/, '').replace(/\s+/g, ' ').trim();
function meter(value, unit, ticks, { current, next: nextTier } = {}, short = fmtNumber, display = fmtNumber) {
  if (value == null || !ticks?.length) return null;
  const max = ticks[ticks.length - 1].at;
  const share = Math.min(100, Math.max(0, (value / max) * 100));
  const pct = (n) => `${Math.min(100, Math.max(0, (n / max) * 100))}%`;
  const heldUpTo = ticks.findIndex((tick) => tierKey(tick.name).startsWith(tierKey(current)) && tierKey(current));
  const next = (nextTier && ticks.find((tick) => tick.name.startsWith(nextTier))) || ticks.find((tick, i) => value < tick.at && i > heldUpTo);
  const state = (tick, i) => (value >= tick.at ? ' reached' : i === heldUpTo ? ' held' : tick === next ? ' next' : '');
  const hint = (tick, i) => `${tick.name} ${display(tick.at)}${state(tick, i) === ' held' ? t(' · 当前等级') : state(tick, i) === ' next' ? t(' · 下一档') : ''}`;
  // Keep the value label inside the bar's width at either end.
  const align = share < 25 ? 'start' : share > 75 ? 'end' : 'middle';
  return h('div', {
    class: 'meter', role: 'img',
    'aria-label': t('{value}，{next}', { value: `${display(value)} ${unit}`,
      next: next && value < next.at ? t('下一档 {name} {at}', { name: next.name, at: display(next.at) }) : t('没有更高一档') }),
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

// Ways to the next tier. Each way is a small card; cards next to each other are alternatives ("or"
// between them), bars stacked in one card must all be met ("+" between them, United's PQP + PQF).
// Two ways sit side by side. More (Hilton's nights, stays or spend) are stacked: a third of the
// card is too narrow for a bar's threshold labels.
function eitherOf(paths) {
  const ways = paths.map((path) => (Array.isArray(path) ? path.filter(Boolean) : [path].filter(Boolean))).filter((p) => p.length);
  const card = (bars) => h('div', { class: 'meter-way' }, bars.flatMap((bar, j) => (j ? [h('div', { class: 'meter-and' }, '+'), bar] : [bar])));
  if (ways.length < 2) return ways[0]?.length > 1 ? card(ways[0]) : ways[0]?.[0] || null;
  return h('div', { class: `meter-ways${ways.length > 2 ? ' stacked' : ''}` },
    ways.flatMap((bars, i) => (i ? [h('div', { class: 'meter-or' }, 'or'), card(bars)] : [card(bars)])));
}

// The time left before the qualifying year ends, for the title row: "剩 1 个月 8 天", the date on hover.
function deadlineView(deadline) {
  if (!deadline) return null;
  const today = ui.dashboard?.today;
  const left = today ? daysBetween(today, deadline) : null;
  const by = t('{date} 截止', { date: deadline });
  const text = left == null || left < 0 ? by : left === 0 ? t('今天截止') : t('剩 {span}', { span: spanText(today, deadline) });
  return h('span', { class: 'metric-deadline', 'data-tip': left > 0 ? by : null }, text);
}

// Qualifying progress: the title and time left, a bar per measure, and the gap to the next tier.
function progressBox(title, meters, notes, deadline, mark = null) {
  return h('div', { class: 'wide' }, h('dt', { class: 'metric-head' }, h('span', null, title, mark), deadlineView(deadline)),
    eitherOf(meters), [notes].flat().filter(Boolean).map((note) => h('p', { class: 'metric-note' }, note)));
}

// United's Premier progress (PQP, and PQP + PQF), kept in record.premierProgress.
export function premierProgressMetric(progress, tier, mark = null) {
  const ticks = premierTicks(progress.year);
  const tiers = { current: tier, next: nextPremierTier(progress, tier)?.name };
  // Without ticks (an unknown year) the bars can't be drawn, so keep the numbers.
  if (!ticks) {
    return progressBox(progress.year ? t('{year} 年会籍进度', { year: progress.year }) : t('会籍进度'),
      [h('dd', null, `${fmtNumber(progress.pqp)} PQP / ${fmtNumber(progress.pqf)} PQF`)], premierGapText(progress, tier), premierDeadline(progress), mark);
  }
  return progressBox(t('{year} 年会籍进度', { year: progress.year }),
    [meter(progress.pqp, 'PQP', ticks.pqp, tiers, thousands),
      ticks.combo && [meter(progress.pqp, 'PQP', ticks.combo.pqp, tiers, thousands), meter(progress.pqf, 'PQF', ticks.combo.pqf, tiers)]],
    premierGapText(progress, tier), premierDeadline(progress), mark);
}

// Tier progress in record.tierProgress, with the program's thresholds from lib/tiers.js.
export function tierProgressMetric(acc, mark = null) {
  const progress = acc.tierProgress;
  if (!progress) return null;
  const { program, account } = acc;
  const tiers = { current: account?.tier, next: nextTierName(program, account?.tier) };
  const units = { nights: t('晚'), basePoints: t('基础积分'), qualifyingPoints: t('合格积分'), stays: t('次入住'), eligibleSpend: t('合格消费'),
    mqd: 'MQD', loyaltyPoints: 'Loyalty Points', statusPoints: 'Status Points', sqc: 'SQC',
    flyOnPoints: 'FLY ON Points' };
  const dollars = (value) => `$${fmtNumber(value)}`;
  // Measures in dollars (eligible spend, Delta's MQD) are money: hidden with the other amounts.
  const money = (key) => key === 'eligibleSpend' || key === 'mqd';
  const bar = (key) => {
    if (money(key) && ui.masked && progress[key] != null) {
      return h('p', { class: 'metric-note' }, key === 'mqd' ? t('MQD 已隐藏') : t('合格消费已隐藏'));
    }
    const short = money(key) ? (value) => `$${thousands(value)}` : thousands;
    const display = money(key) ? dollars : fmtNumber;
    return meter(progress[key], units[key], tierTicks(program, key), tiers, short, display);
  };
  const paths = tierPaths(program, account?.tier).filter((path) => path.some((key) => progress[key] != null))
    .map((path) => path.map((key) => bar(key) || h('p', { class: 'metric-note' }, t('{what}待同步', { what: key === 'nights' ? t('房晚') : units[key] }))));
  const meters = paths.length ? paths : Object.keys(units).map(bar).filter(Boolean);
  const gap = tierGapText(program, progress, account?.tier);
  const notes = program === 'bilt' ? [...biltStatusNotes(progress, account?.tier), gap] : [gap];
  return progressBox(t('{year} 年会籍进度', { year: progress.year }), meters, notes.filter(Boolean).map((note) => shownText(note)), tierDeadline(progress), mark);
}
