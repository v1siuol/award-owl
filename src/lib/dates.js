// Date helpers. All dates are calendar dates kept as 'YYYY-MM-DD' strings.

import { t } from './i18n.js';

const MONTH_INDEX = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const MONTH =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

const monthIndex = (name) => MONTH_INDEX[name.slice(0, 3).toLowerCase()];
const fullYear = (y) => (y < 100 ? 2000 + y : y);

// Each pattern turns a match into [year, monthIndex, day].
const PATTERNS = [
  // Nov 20, 2026 / November 20 2026 / Nov. 20th, 2026
  [new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi'), (m) => [+m[3], monthIndex(m[1]), +m[2]]],
  // 20 Nov 2026
  [new RegExp(`\\b(\\d{1,2})\\s+${MONTH}\\.?,?\\s+(\\d{4})\\b`, 'gi'), (m) => [+m[3], monthIndex(m[2]), +m[1]]],
  // 2026-11-20
  [/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, (m) => [+m[1], +m[2] - 1, +m[3]]],
  // 11/20/2026 or 11/20/26 (US order)
  [/\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/g, (m) => [fullYear(+m[3]), +m[1] - 1, +m[2]]],
  // 2026年11月20日 (Hyatt's zh-CN / ja-JP pages)
  [/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g, (m) => [+m[1], +m[2] - 1, +m[3]]],
];

export function toISODate(year, month, day) {
  const dt = new Date(Date.UTC(year, month, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month || dt.getUTCDate() !== day) return null;
  return dt.toISOString().slice(0, 10);
}

// Returns the earliest valid date written in `text`, or null.
export function findDate(text) {
  if (!text) return null;
  const s = String(text).replace(/\s+/g, ' ');
  let best = null;
  for (const [re, pick] of PATTERNS) {
    for (const m of s.matchAll(re)) {
      const iso = toISODate(...pick(m));
      if (iso && (!best || m.index < best.index)) best = { index: m.index, iso };
    }
  }
  return best ? best.iso : null;
}

// For a range like "Dec 30, 2025 - Jan 2, 2026" returns the end date; otherwise the same as findDate.
export function lastDateIn(text) {
  const parts = String(text || '').split(/\s[-–—]\s|\s?[–—]\s?|\s?至\s?/);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const iso = findDate(parts[i]);
    if (iso) return iso;
  }
  return null;
}

const pad = (n) => String(n).padStart(2, '0');

// Today's date in the user's local time zone.
export function todayISO(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function quarterOf(day) {
  return day ? `${day.slice(0, 4)} Q${Math.ceil(Number(day.slice(5, 7)) / 3)}` : null;
}

// Local calendar date of a timestamp (ms or ISO string).
export function localDateOf(timestamp) {
  const t = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
  return Number.isFinite(t) ? todayISO(new Date(t)) : null;
}

const utc = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};

// Whole days from `fromISO` to `toISO` (negative when `toISO` is earlier).
export function daysBetween(fromISO, toISO) {
  return Math.round((utc(toISO) - utc(fromISO)) / 86400000);
}

// Adds calendar months, clamping to the end of shorter months (Jan 31 + 1 month = Feb 28).
export function addMonths(iso, months) {
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

// Calendar time from one date to a later one: { years, months, days }, counting whole months first
// (Jan 31 -> Mar 1 is 1 month 1 day, via Feb 28). Null when `toISO` is earlier.
export function calendarSpan(fromISO, toISO) {
  if (!fromISO || !toISO || toISO < fromISO) return null;
  const [y1, m1, d1] = fromISO.split('-').map(Number);
  const [y2, m2, d2] = toISO.split('-').map(Number);
  let months = (y2 - y1) * 12 + (m2 - m1);
  if (addMonths(fromISO, months) > toISO) months -= 1;
  const days = daysBetween(addMonths(fromISO, months), toISO);
  return { years: Math.floor(months / 12), months: months % 12, days };
}

// "19 天", "3 个月 19 天", "1 年 11 个月" (days are dropped once it is a year or more); "" for today.
export function spanText(fromISO, toISO) {
  const span = calendarSpan(fromISO, toISO);
  if (!span) return null;
  const { years, months, days } = span;
  const y = t('{n} 年', { n: years });
  const m = t('{n} 个月', { n: months });
  const d = t('{n} 天', { n: days });
  if (years) return months ? `${y} ${m}` : y;
  if (months) return days ? `${m} ${d}` : m;
  return days ? d : '';
}
