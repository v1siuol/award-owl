// Each account's history, for trends and the years of a status (storage key `series`). Pure.
//
// { [accountKey]: { [metric]: [{ v, year?, from, to }, ...] } }, the spans of each metric in time
// order. A span is a stretch of reads that all showed one value: a read showing it again moves the
// span's `to` on; a different value, or a new qualifying year (progress counts start again each
// year), starts the next span. Between one span's `to` and the next one's `from` nothing was read,
// which is not the same as nothing changing: a chart draws it as a gap.
//
// Metrics: 'points' (points.balance), 'tier' (account.tier), each count of tierProgress ('nights',
// 'mqd', ...) and premierProgress ('pqp', 'pqf') with its year, and 'credit:<key>' for a credit
// read with a balance (record.credits; a money balance by its amount). Only what a read showed is
// written, never a value a record kept from before. A part of the card the user turned off is
// written all the same when its page was read: the popup leaves it out, and it is all there again
// once the part is back on.

const PROGRESS = ['nights', 'basePoints', 'qualifyingPoints', 'stays', 'eligibleSpend', 'mqd', 'loyaltyPoints', 'statusPoints', 'sqc', 'flyOnPoints'];
const PREMIER = ['pqp', 'pqf'];

const isCount = (value) => typeof value === 'number' && Number.isFinite(value);
const yearOf = (progress) => (Number.isInteger(progress?.year) ? { year: progress.year } : {});

// What a read showed: { metric, v, year? } for each.
export function readMetrics(read) {
  const metrics = [];
  if (isCount(read.points?.balance)) metrics.push({ metric: 'points', v: read.points.balance });
  if (typeof read.account?.tier === 'string' && read.account.tier) metrics.push({ metric: 'tier', v: read.account.tier });
  for (const [progress, keys] of [[read.tierProgress, PROGRESS], [read.premierProgress, PREMIER]]) {
    for (const key of keys) if (isCount(progress?.[key])) metrics.push({ metric: key, v: progress[key], ...yearOf(progress) });
  }
  for (const [key, credit] of Object.entries(read.credits || {})) {
    const balance = isCount(credit?.balance) ? credit.balance : credit?.balance?.amount;
    if (isCount(balance)) metrics.push({ metric: `credit:${key}`, v: balance });
  }
  return metrics;
}

const sameSpan = (a, b) => a.v === b.v && a.year === b.year;

function extend(spans = [], { v, year }, at, from = at) {
  const next = { v, ...(year != null && { year }) };
  const last = spans.at(-1);
  if (last && sameSpan(last, next)) return [...spans.slice(0, -1), { ...last, to: at }];
  return [...spans, { ...next, from, to: at }];
}

// An account's series with a read added. before / after: the account's record before the read and
// as mergeRecord left it. A 0 the record has not taken yet (store.js: points.zeroSeenAt, or a
// credit's) is not written; the read that confirms it starts the 0's span when the first 0 was read.
export function withRead(account, read, before, after) {
  const at = read.capturedAt;
  if (!at) return account;
  // The points, or a credit's balance (credits[key].zeroSeenAt), each wait the same way.
  const held = (metric) => (metric === 'points' ? (record) => record?.points
    : metric.startsWith('credit:') ? (record) => record?.credits?.[metric.slice('credit:'.length)] : () => null);
  let next = account;
  for (const observed of readMetrics(read)) {
    const of = held(observed.metric);
    if (of(after)?.zeroSeenAt === at) continue;
    const zeroFrom = observed.v === 0 && of(before)?.zeroSeenAt;
    const from = zeroFrom || at;
    next = { ...next, [observed.metric]: extend(next?.[observed.metric], observed, at, from) };
  }
  return next;
}

// An account's series without the span of `metric` that starts at `from` (the user deleting a value
// read wrong). The spans either side join up when they show the same value, so a one-off misread
// leaves no trace.
export function withoutSpan(account, metric, from) {
  const spans = account?.[metric];
  const index = spans?.findIndex((span) => span.from === from) ?? -1;
  if (index < 0) return account;
  const before = spans[index - 1];
  const after = spans[index + 1];
  const joined = before && after && sameSpan(before, after)
    ? [...spans.slice(0, index - 1), { ...before, to: after.to }, ...spans.slice(index + 2)]
    : [...spans.slice(0, index), ...spans.slice(index + 1)];
  const { [metric]: _, ...rest } = account;
  return joined.length ? { ...rest, [metric]: joined } : rest;
}

// Two series of one account as one (a backup restored next to reads made since): every span of
// both in time order, a span next to one of the same value joined into it, as reads in a row would
// have made it. Spans of different values that overlap in time both stay, for the user to judge.
export function mergedAccount(a = {}, b = {}) {
  const merged = {};
  for (const metric of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const spans = [...(a[metric] || []), ...(b[metric] || [])].sort((x, y) => x.from.localeCompare(y.from) || x.to.localeCompare(y.to));
    merged[metric] = spans.reduce((out, span) => {
      const last = out.at(-1);
      if (last && sameSpan(last, span)) out[out.length - 1] = { ...last, to: span.to > last.to ? span.to : last.to };
      else out.push(span);
      return out;
    }, []);
  }
  return merged;
}

// Whether a value read from a file is a span series could have written.
export function validAccountSeries(account) {
  if (!account || typeof account !== 'object' || Array.isArray(account)) return false;
  return Object.values(account).every((spans) => Array.isArray(spans) && spans.every((span) =>
    span && (isCount(span.v) || typeof span.v === 'string') && (span.year === undefined || Number.isInteger(span.year)) &&
    typeof span.from === 'string' && typeof span.to === 'string' && span.from <= span.to));
}
