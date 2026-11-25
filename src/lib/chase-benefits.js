import { finalizeAwards } from './awards.js';
import { daysBetween, localDateOf } from './dates.js';
import { htmlElements, htmlToLines } from './text.js';

// Chase's card benefits are on chase.com itself, not on the Ultimate Rewards site (checked live,
// November 2026, on a Sapphire Preferred). The Card benefits page of one card opens by the same
// account index its Ultimate Rewards link carries (/home?AI=…): …/dashboard#/dashboard/benefits/hub?account=….
// It lists each benefit as a tile (li role="link"); the "$100 annual Chase Travel hotel credit*" tile
// shows only a status ("Redeemed"). Clicked, it opens the credit's detail (#/dashboard/benefits/detail):
// its name in [data-testid="intro-benefit-title"], and in [data-testid="benefit-status-tile"]
// "$100 of $100 earned. Start earning toward your next statement credit after your statement closing
// date on 7/28/2027. …", "$100/$100", "Redeemed", "Renews 7/2027". The credit is per account
// anniversary year; the closing date is when the next year starts.
// The detail shows no card ending: the card is the one whose account index opened the page.
// Not yet seen live: a credit not used up. Only a Redeemed one has been checked; the tests' "In
// progress" ("$40 of $100 earned", "$40/$100") is made up. Check its wording on a card that has
// some of the credit left.
const ORIGIN = 'https://secure.chase.com';
const DASHBOARD = '/web/auth/dashboard';
export const CHASE_BENEFITS_ORIGIN = `${ORIGIN}/*`;
export const chaseBenefitsUrl = (accountIndex) =>
  `${ORIGIN}${DASHBOARD}#/dashboard/benefits/hub?account=${encodeURIComponent(accountIndex)}`;

function route(url) {
  try {
    const page = new URL(url);
    return page.origin === ORIGIN && page.pathname === DASHBOARD ? page.hash.replace(/\?.*$/, '') : null;
  } catch {
    return null;
  }
}
export const isChaseBenefitsPage = (url) => ['#/dashboard/benefits/hub', '#/dashboard/benefits/detail'].includes(route(url));

// The cards with the annual Chase Travel hotel credit, by the name the card list shows.
export const hasHotelCredit = (name) => /^Sapphire Preferred$/i.test(name || '');

const TILE = 'li[role="link"][data-testid^="nonFeaturedBenefits-"]';
const TITLE = '[data-testid="intro-benefit-title"]';
const STATUS = '[data-testid="benefit-status-tile"]';
const CREDIT = 'Chase Travel hotel credit';
const SIGN_IN = 'iframe#logonbox, input[type="password"]';
const MONEY = String.raw`\$\s*([\d,]+(?:\.\d{2})?)`;
const EARNED = new RegExp(`${MONEY}\\s*of\\s*${MONEY}`, 'i');

export function chaseBenefitsReadOptions() {
  return {
    // The credit's tile on the hub, or its detail already open: chase.com can show the detail
    // straight away (November 2026: a read waited 20 seconds for a tile the page never showed, the
    // detail being there).
    ready: { selector: `${TILE}, ${STATUS}`, selectorText: `${CREDIT}|${EARNED.source}` },
    // The credit's tile is what the read clicks, and its detail is waited for by its own text: no
    // wait for chase.com's dashboard, which keeps changing, to go quiet before or after.
    settle: false,
    expand: false,
    // Signed out, chase.com keeps the address and shows its sign-in in an iframe (id="logonbox").
    signedOut: SIGN_IN,
    // No tile to click: the detail is already open.
    open: [{ selector: TILE, text: CREDIT, waitFor: STATUS, content: { text: EARNED.source }, optional: true }],
    snapshotSelector: `${TITLE}, ${STATUS}`,
    anchors: [{ id: 'hotel-credit', selector: TILE }, { id: 'credit-status', selector: STATUS }],
  };
}

const flatText = (html) => htmlToLines(html).join(' ').replace(/\s+/g, ' ').trim();
const contents = (html, attributes) => htmlElements(html, attributes).next().value?.contents ?? '';
const dollars = (s) => Number(s.replaceAll(',', ''));
const pad = (n) => String(n).padStart(2, '0');
const lastDayOf = (year, month) => new Date(Date.UTC(Number(year), Number(month), 0)).toISOString().slice(0, 10);

// The detail's credit: { earned, max, renewsAt, capturedAt, entries }, entries holding what is left
// to use before renewsAt (none once it is all used), for the expiry summary and reminders. Without
// the exact closing date, the end of the "Renews" month stands in (renewsApprox). Null if not shown.
export function parseHotelCredit(html, capturedAt) {
  if (!new RegExp(CREDIT, 'i').test(flatText(contents(html, /\sdata-testid="intro-benefit-title"/i)))) return null;
  const text = flatText(contents(html, /\sdata-testid="benefit-status-tile"/i));
  const [, earnedText, maxText] = text.match(EARNED) || [];
  const earned = dollars(earnedText ?? '');
  const max = dollars(maxText ?? '');
  if (earnedText == null || !(max > 0) || earned > max) return null;
  const exact = text.match(/statement closing date on\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\b/i);
  const month = text.match(/\bRenews\s+(\d{1,2})\/(\d{4})\b/i);
  const renewsAt = exact ? `${exact[3]}-${pad(exact[1])}-${pad(exact[2])}` : month ? lastDayOf(month[2], month[1]) : null;
  if (!renewsAt) return null;
  const left = Math.round((max - earned) * 100) / 100;
  return {
    earned, max, renewsAt, ...(!exact && { renewsApprox: true }), capturedAt,
    entries: left > 0 ? finalizeAwards([{ type: 'chase-hotel-credit', label: 'Chase Travel 酒店额度', amount: left, currency: 'USD',
      expiresAt: renewsAt, deadlineLabel: '重置' }]) : [],
  };
}

// Whether a run should read the credit again. All used: not until the next year starts (renewsAt).
// Some left: it changes only when the user books a hotel through Chase Travel, so once a week.
export function hotelCreditDue(credit, today) {
  if (!credit?.renewsAt || !today || today > credit.renewsAt) return true;
  if (credit.earned >= credit.max) return false;
  const read = localDateOf(credit.capturedAt);
  return !read || daysBetween(read, today) >= 7;
}
