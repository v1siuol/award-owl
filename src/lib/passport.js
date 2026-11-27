// The passport (src/popup/passport.js): each account's history (lib/series.js) as the years of its
// status and a chart per number. Pure.

import { addMonths, localDateOf } from './dates.js';
import { t } from './i18n.js';
import { programById } from './programs.js';
import { metricShown } from './sections.js';
import { isBaseTier } from './tiers.js';

// What a metric is called on its chart. Progress counts by the words the change summary uses.
const PROGRESS_LABELS = {
  nights: () => t('房晚'), basePoints: () => t('基础积分'), qualifyingPoints: () => t('合格积分'), stays: () => t('入住次数'),
  eligibleSpend: () => t('合格消费'), mqd: () => 'MQD', loyaltyPoints: () => 'Loyalty Points', statusPoints: () => 'Status Points',
  sqc: () => 'SQC', flyOnPoints: () => 'FLY ON Points', pqp: () => 'PQP', pqf: () => 'PQF',
};
// Dollar metrics: written as money, and hidden with numbers like any amount.
const MONEY = new Set(['eligibleSpend', 'mqd']);

function metricInfo(record, metric) {
  const program = programById(record.program);
  if (metric === 'points') return { label: program?.balanceLabel || t('积分'), money: false, balance: true };
  if (metric.startsWith('credit:')) {
    const key = metric.slice('credit:'.length);
    const balance = program?.balances?.find((spec) => spec.key === key);
    return { label: balance?.label || key, money: Boolean(balance?.money), balance: true };
  }
  return { label: PROGRESS_LABELS[metric]?.() || metric, money: MONEY.has(metric), balance: false };
}

// The account's numbers to chart, in a steady order: its balance first, then the rest as stored.
// Parts the user turned off are left out. hidden: whether "hide numbers" hides this one's values (a
// balance or an amount; tier progress counts stay, as on the cards).
export function chartMetrics(record, account = {}) {
  const metrics = Object.keys(account).filter((metric) => metric !== 'tier' && account[metric]?.length && metricShown(record, metric));
  metrics.sort((a, b) => (b === 'points') - (a === 'points'));
  return metrics.map((metric) => {
    const info = metricInfo(record, metric);
    return { metric, label: info.label, money: info.money, hidden: info.balance || info.money, spans: account[metric] };
  });
}

// The years of a status: each calendar year with the tiers above the base the account was seen at
// in it, in the order they were seen. Latest year first.
export function statusYears(programId, spans = []) {
  const years = new Map();
  for (const span of spans) {
    if (isBaseTier(programId, span.v)) continue;
    const first = Number(localDateOf(span.from)?.slice(0, 4));
    const last = Number(localDateOf(span.to)?.slice(0, 4));
    for (let year = first; year <= last; year += 1) {
      const tiers = years.get(year) || [];
      if (!tiers.includes(span.v)) tiers.push(span.v);
      years.set(year, tiers);
    }
  }
  return [...years].sort(([a], [b]) => b - a).map(([year, tiers]) => ({ year, tiers }));
}

// The days a chart covers: a preset back from today ('3m', '1y'), everything read ('all': from the
// first span of any account), or the user's own dates. Calendar dates, both ends included.
export const RANGES = ['3m', '1y', 'all'];
export function chartRange(preset, today, series = {}, custom = null) {
  if (preset === 'custom' && custom?.from && custom?.to) return custom.from <= custom.to ? custom : { from: custom.to, to: custom.from };
  if (preset === '3m') return { from: addMonths(today, -3), to: today };
  if (preset === '1y') return { from: addMonths(today, -12), to: today };
  const starts = Object.values(series).flatMap((account) => Object.values(account).flatMap((spans) => spans.map((span) => localDateOf(span.from))));
  return { from: starts.sort()[0] || today, to: today };
}

// The spans with any day in the range.
export const spansIn = (spans, { from, to }) => spans.filter((span) => localDateOf(span.to) >= from && localDateOf(span.from) <= to);
