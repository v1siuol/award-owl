import { daysBetween, localDateOf } from './dates.js';
import { decodeEntities, htmlElements, htmlToLines } from './text.js';
import { t } from './i18n.js';

// American Express card benefits (checked live, November 2026, on a Marriott Bonvoy Brilliant).
//
// The Benefits page (Rewards & Benefits › Benefits) shows the card picked in the card switcher at
// the top: its name, and its ending after a mask ("•••• •12345", five digits). Under "Benefits
// Activity" each tracked benefit is a tile (data-testid="tracker-component") named by its group's
// aria-label, with a <progress> whose value and max are this period's:
//   - a credit: "$300 Brilliant Dining Credit", "Earned this Year: $275", progress 25 of 25,
//     "$25" "earned Nov" (the month the bar is for);
//   - a spending goal: "Brilliant Earned Choice Award", progress 1139.57 of 60000, "$1,139 spent",
//     "$58,861 to go" (a calendar year).
// Only the card in the switcher is read: another card is read once the user picks it there.
// Not yet done: every card in one refresh. Checked (November 2026, on a sign-in with one card): the
// pages take ?account_key= (32 characters; the navigation links carry only the current card's), and
// the card picked is held in the server's session (UpdateUserSession); the switcher's options are
// [role=option] with id combo-<product id>, not an account_key. A sign-in with two cards is needed
// to see where the other cards' account_key come from and whether a URL alone switches cards.
const origin = 'https://global.americanexpress.com';
const BENEFITS = '/card-benefits/view-all';
const benefitsUrl = origin + BENEFITS;
const SWITCHER = '[data-testid="simple_switcher_selected_option_display"]';
const ENDING = '[data-testid="simple_switcher_display_number_val"]';
const GRID = '[data-testid="tracker-grid-component"]';
const TRACKER = '[data-testid="tracker-component"]';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const failure = (reason, error) => ({ ok: false, reason, error });
const flatText = (html) => htmlToLines(html).join(' ').replace(/\s+/g, ' ').trim();
const pad = (n) => String(n).padStart(2, '0');

function pathOf(url) {
  try {
    const page = new URL(url);
    return page.origin === origin ? page.pathname.replace(/\/$/, '') : null;
  } catch {
    return null;
  }
}

const isAmexUrl = (url) => pathOf(url) != null;
const isBenefits = (url) => pathOf(url) === BENEFITS;

const contents = (html, attributes) => htmlElements(html, attributes).next().value?.contents ?? '';
const attr = (tag, name) => {
  const value = tag.match(new RegExp(`\\s${name}="([^"]*)"`, 'i'))?.[1];
  return value == null ? null : decodeEntities(value);
};

// "Marriott Bonvoy Brilliant® American Express® Card" → "Marriott Bonvoy Brilliant"; the card's title
// is "Amex " and that (two lines in the popup when it is long).
export const amexShortName = (name) =>
  name.replace(/[®™℠]/g, '').replace(/\b(?:from\s+)?American Express\b|\bCard\b|^\s*The\b/gi, '').replace(/\s+/g, ' ').trim();

// The month a credit's bar is for ("earned Nov"), in the year of `today`: a bar read in January that
// still shows December is last year's.
function monthOf(lines, today) {
  const index = lines.map((line) => MONTHS.indexOf(line.match(/(?:^|\s)earned\s+([a-z]{3})[a-z]*\.?$/i)?.[1].toLowerCase()))
    .find((i) => i >= 0);
  if (index == null || !today) return null;
  const year = Number(today.slice(0, 4));
  return `${index + 1 > Number(today.slice(5, 7)) ? year - 1 : year}-${pad(index + 1)}`;
}

// A credit's tile: its name, and this month's bar. A spending goal (its labels say "spent") is not
// a credit, so it is skipped.
function credit(html, today, capturedAt) {
  const group = html.match(/<[a-z][\w-]*\b[^>]*\srole="group"[^>]*>/i)?.[0] ?? '';
  const name = attr(group, 'aria-label')?.trim();
  const bar = html.match(/<progress\b[^>]*>/i)?.[0] ?? '';
  const value = Number(attr(bar, 'value'));
  const max = Number(attr(bar, 'max'));
  if (!name || !Number.isFinite(value) || !(max > 0)) return null;
  const lines = htmlToLines(html).map((line) => line.trim()).filter(Boolean);
  if (lines.some((line) => /^(?:\$[\d,.]+\s+)?spent$/i.test(line))) return null;
  return { name, value, max, month: monthOf(lines, today), capturedAt };
}

function parse({ url, html = '', capturedAt = new Date().toISOString(), today, checks }) {
  if (!isBenefits(url)) return failure('not-account-page', t('请打开 Amex 的 Rewards & Benefits › Benefits 页。'));
  if (checks?.signedOut) return failure('login-needed', t('请先登录 American Express。'));
  const day = today ?? localDateOf(capturedAt);
  const switcher = contents(html, /\sdata-testid="simple_switcher_selected_option_display"/i);
  const memberSuffix = flatText(contents(switcher, /\sdata-testid="simple_switcher_display_number_val"/i)).match(/(\d{4,5})$/)?.[1];
  if (!memberSuffix) return failure('missing-member', t('没读到 Amex 卡尾号，本次未保存。'));
  const cardName = flatText(contents(switcher, /\sdata-testid="simple_switcher_display_name"/i));
  const credits = [...htmlElements(html, /\sdata-testid="tracker-component"/i)]
    .map(({ html: tile }) => credit(tile, day, capturedAt)).filter(Boolean);
  if (!credits.length) return failure('no-data', t('这张 Amex 卡的 Benefits 页还没显示额度进度（Benefits Activity）。'));
  const short = cardName && amexShortName(cardName);
  return { ok: true, record: {
    program: 'amex', programName: short ? `Amex ${short}` : 'American Express', accountKey: `amex:${memberSuffix}`,
    account: { memberSuffix }, capturedAt, sourcePage: 'benefits', url: benefitsUrl, awards: [],
    ...(cardName && { amexCardName: cardName }), amexCredits: credits,
  } };
}

// A credit's name without its yearly total: "$300 Brilliant Dining Credit" → "Brilliant Dining Credit".
export const amexCreditName = (credit) => credit.name.replace(/^\$[\d,]+\s+/, '');

// The last day of today's month, when this month's credits end.
export const monthEnd = (today) =>
  new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);

// In the last MONTH_END_DAYS days of a month, the card's credits that may go to waste:
// { month, deadline, left, unused: [{ name, amount }], unsynced: [name] }. unused: read this month
// with some left; unsynced: last read in an earlier month, so whether it was used is not known.
// A credit whose bar names no month (no "earned Nov": one that is not monthly, or a tile worded
// otherwise) has no month-end, so it is in neither. Null outside those days, or when every
// monthly credit was read this month and is used up.
export const MONTH_END_DAYS = 7;
export function amexMonthEnd(record, today) {
  if (record?.program !== 'amex' || !record.amexCredits?.length || !today) return null;
  const deadline = monthEnd(today);
  const left = daysBetween(today, deadline);
  if (left > MONTH_END_DAYS) return null;
  const month = today.slice(0, 7);
  const monthly = record.amexCredits.filter((c) => c.month != null);
  const unused = monthly
    .filter((c) => c.month === month && Number.isFinite(c.value) && c.value < c.max)
    .map((c) => ({ name: amexCreditName(c), amount: Math.round((c.max - c.value) * 100) / 100 }));
  const unsynced = monthly.filter((c) => c.month !== month).map(amexCreditName);
  return unused.length || unsynced.length ? { month, deadline, left, unused, unsynced } : null;
}

function readOptions() {
  return {
    // The trackers come in after the switcher; a card without any waits out the timeout and says so.
    ready: { selector: `body:has(${ENDING}) ${GRID} ${TRACKER} progress` },
    expand: false, signedOut: 'input[type="password"]',
    snapshotSelector: `title, ${SWITCHER}, ${GRID}`,
    anchors: [{ id: 'card', selector: ENDING }, { id: 'tracker', selector: TRACKER }],
  };
}

export const amex = {
  id: 'amex', name: 'American Express', site: 'global.americanexpress.com', origins: [origin + '/*'],
  openUrl: benefitsUrl, isSiteUrl: isAmexUrl, isAccountPage: isBenefits,
  pages: [{ page: 'benefits', label: 'Card Benefits', url: benefitsUrl, matches: isBenefits }],
  signedIn: { selector: '#gnav_logout', text: '^log\\s*out$' },
  readOptions,
  parse, tracksAwards: false, tracksPoints: false,
};
