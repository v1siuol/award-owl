import { localDateOf, quarterOf } from './dates.js';
import { compatibleMemberSuffix } from './member-suffix.js';
import { htmlElements, htmlToLines } from './text.js';
import { t } from './i18n.js';
import { pathOn } from './url.js';

// Discover cards are managed on Capital One's site (November 2026; card.discover.com now only
// signs the user out). The account summary lists every card of the sign-in, Discover's and Capital
// One's own; each card's rewards page shows its 5% cash back calendar under a header with the card's
// product name and ending.
const ORIGIN = 'https://myaccounts.capitalone.com';
const SUMMARY = '/accountSummary';
const REWARDS = /^\/Card\/[^/]+\/rewards$/;

export const DISCOVER = { id: 'discover', name: 'Discover', origins: [`${ORIGIN}/*`], overviewUrl: ORIGIN + SUMMARY };
// A card's id is its summary tile's (id="account-…"), the one in the address of each of its pages.
export const discoverRewardsUrl = (cardId) => `${ORIGIN}/Card/${encodeURIComponent(cardId)}/rewards`;

const discoverPath = (url) => pathOn(url, ORIGIN)?.replace(/\/$/, '') ?? null;

export const isDiscoverUrl = (url) => discoverPath(url) != null;
// Opened by its address, a page is first sent to the site's root, and the app then goes on to it by
// itself, after the root has loaded (checked November 2026: the summary and a card's rewards page).
export const isDiscoverWaypoint = (url) => discoverPath(url) === '';
export const isDiscoverOverview = (url) => discoverPath(url) === SUMMARY;
export const isDiscoverQuarterly = (url) => REWARDS.test(discoverPath(url) ?? '');

const TILE = 'c1-ease-account-tile';
const DISCOVER_TILE = `${TILE}:has(img[alt*="Discover"])`;
const TILE_ENDING = '.primary-detail__identity__account-number';
const HEADER = '.c1-ease-account-details-global-nav-bar-container__content__wrapper__header';
const HEADER_ENDING = '[data-e2e="lastFourDigits"]';
// The current quarter's tile, activated or not (the calendar's other tiles are past and future quarters).
const CURRENT = ['current-activated', 'current'].map((status) => `[data-testid="cashback-calendar-tile__${status}"]`).join(', ');
const DOLLARS = String.raw`\$\s*(\d+(?:\.\d{1,2})?)(?![\d.])`;
const EARNED = new RegExp(String.raw`^${DOLLARS}\s+earned out of\s+${DOLLARS}$`, 'i');
const QUARTER_MONTHS = ['january', 'april', 'july', 'october'];
// Discover cards without rotating 5% categories: they have no calendar to read.
const CASH_BACK_CARD = /^Discover it(?:®)? (?:Student )?Cash Back$/i;
const NO_CALENDAR = /\b(?:Chrome|Miles|Secured|Business)\b/i;

export const discoverSignedIn = { selector: `${TILE_ENDING}, ${HEADER_ENDING}`, text: String.raw`\d{4}` };

export function discoverReadOptions(url) {
  const base = { expand: false, signedOut: 'input[type="password"]' };
  if (isDiscoverOverview(url)) {
    return { ...base, ready: { selector: `${TILE} ${TILE_ENDING}`, selectorText: String.raw`\d{4}` },
      snapshotSelector: `title, ${DISCOVER_TILE}`,
      anchors: [{ id: 'account', selector: TILE }, { id: 'discover-card', selector: DISCOVER_TILE }] };
  }
  return {
    ...base,
    ready: { selector: `body:has(${HEADER} ${HEADER_ENDING}) :is(${CURRENT})`, selectorText: String.raw`earned out of\s*\$\d|activate now` },
    snapshotSelector: `title, ${HEADER}, ${CURRENT}`,
    anchors: [{ id: 'card', selector: `${HEADER} ${HEADER_ENDING}` }, { id: 'current-quarter', selector: CURRENT }],
  };
}

const contents = (html, pattern) => htmlElements(html, pattern).next().value?.contents ?? '';
const flatText = (html) => htmlToLines(html).join(' ');
const failure = (reason, error) => ({ ok: false, reason, error });
const productName = (html) => html.match(/<img\b[^>]*\salt="([^"]*)"/i)?.[1].trim() ?? '';

function rewardsCash(tile) {
  const footer = contents(tile, /^<c1-ease-footer-secondary-rewards-content\b/i);
  const label = flatText(contents(footer, /\sclass="[^"]*\bsecondary-content__label\b/i));
  if (!/^rewards cash$/i.test(label)) return null;
  const amount = flatText(contents(footer, /\sclass="[^"]*\bsecondary-content__amount\b/i)).replace(/\s/g, '');
  if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(amount)) return null;
  return { amount: Number(amount.slice(1).replaceAll(',', '')), currency: 'USD' };
}

function summaryCards(html) {
  return [...htmlElements(html, /^<c1-ease-account-tile\b/i)].map(({ html: tile }) => ({
    id: tile.match(/\sid="account-([^"]+)"/i)?.[1] ?? null,
    suffix: flatText(tile).match(/\bending in\s*\.{3}\s*(\d{4})\b/i)?.[1] ?? null,
    name: productName(tile),
    balance: rewardsCash(tile),
  })).filter(({ name }) => /\bDiscover\b/i.test(name));
}

// The quarter the tile is for: its months, in the year of `today` (a calendar that has not yet moved
// on to January still shows October-December as current).
function tileQuarter(tile, today) {
  const months = flatText(contents(tile, /\sclass="[^"]*\bc1-ease-cashback-calendar-tile__header-months\b/i)).toLowerCase();
  const index = QUARTER_MONTHS.indexOf(months.split(/\s*[-–]\s*/)[0]);
  if (index < 0 || !today) return null;
  const year = Number(today.slice(0, 4));
  const quarter = index + 1;
  return `${quarter > Number(quarterOf(today).slice(-1)) ? year - 1 : year} Q${quarter}`;
}

function quarterlyProgress(html, today, capturedAt) {
  const tiles = [...htmlElements(html, /\sdata-testid="cashback-calendar-tile__current(?:-activated)?"/i)];
  if (tiles.length !== 1) return null;
  const [{ html: tile }] = tiles;
  const quarter = tileQuarter(tile, today);
  if (!quarter) return null;
  const categories = flatText(contents(tile, /\sclass="[^"]*\bc1-ease-cashback-calendar-tile__content-text\b/i));
  const current = { quarter, capturedAt, ...(categories && { categories }) };
  if (/^[^>]*\sdata-testid="cashback-calendar-tile__current"/i.test(tile)) return { ...current, status: 'inactive' };
  const summary = flatText(contents(tile, /\sclass="[^"]*\bc1-ease-cashback-calendar-tile__content-indicator-summary\b/i));
  const [, earnedText, capText] = summary.match(EARNED) || [];
  const earned = Number(earnedText);
  const cap = Number(capText);
  return earnedText != null && cap > 0 && earned <= cap ? { ...current, status: 'active', earned, cap } : null;
}

const recordOf = (memberSuffix, capturedAt, sourcePage, extra = {}) => ({
  program: DISCOVER.id, programName: DISCOVER.name, accountKey: `${DISCOVER.id}:${memberSuffix}`,
  account: { memberSuffix }, capturedAt, sourcePage, url: DISCOVER.overviewUrl, awards: [], ...extra,
});

// The summary: a record for each Discover card, and (`cards`) the cards whose calendar the run reads
// next (discoverQuarterlyReads).
function parseSummary({ html, capturedAt, today, anchors }) {
  const cards = summaryCards(html);
  if (!cards.length) {
    return anchors?.account
      ? failure('no-card', t('这个 Capital One 账户里没有 Discover 卡。'))
      : failure('no-data', t('还没读到 Capital One 账户列表，请确认已登录。'));
  }
  if (cards.some(({ suffix }) => !suffix)) return failure('missing-member', t('没读到 Discover 卡尾号，本次未保存。'));
  if (new Set(cards.map(({ suffix }) => suffix)).size !== cards.length) {
    return failure('ambiguous-card', t('有两张 Discover 卡尾号相同，分不清，本次未保存。'));
  }
  const quarter = quarterOf(today);
  const records = cards.map(({ suffix, name, balance }) => {
    // groupAt: the cards of one sign-in, shown as one card (programs.js groupsCards).
    const fields = { groupAt: capturedAt, cardName: name.replace(/[®℠™]/g, '').replace(/\s+/g, ' ').trim(),
      ...(balance && { credits: { discoverRewards: { balance, capturedAt } } }) };
    if (NO_CALENDAR.test(name)) {
      fields.discoverQuarterlyCard = false;
      fields.discoverQuarterly = { quarter, capturedAt, status: 'ineligible' };
    } else if (CASH_BACK_CARD.test(name)) {
      fields.discoverQuarterlyCard = true;
    }
    return recordOf(suffix, capturedAt, 'overview', fields);
  });
  return { ok: true, records, cards: cards.filter(({ id, name }) => id && !NO_CALENDAR.test(name)).map(({ id, suffix }) => ({ id, suffix })) };
}

// A card's rewards page. followCard: the ending the summary listed for it, when a run reads it.
function parseRewards({ html, capturedAt, today, followCard }) {
  const header = contents(html, /\sclass="(?:[^"]*\s)?c1-ease-account-details-global-nav-bar-container__content__wrapper__header(?:\s[^"]*)?"/i);
  const suffix = flatText(contents(header, /\sdata-e2e="lastFourDigits"/i)).match(/(\d{4})$/)?.[1];
  if (!suffix) return failure('missing-member', t('没读到这张卡的尾号，本次未保存返现进度。'));
  if (!/\bDiscover\b/i.test(productName(header))) return failure('not-discover', t('这张卡不是 Discover 卡，没有 5% 返现日历。'));
  if (followCard && !compatibleMemberSuffix(suffix, followCard)) {
    return failure('card-mismatch', t('打开的返现页不是账户列表里的那张 Discover 卡，本次未保存返现进度。'));
  }
  const progress = quarterlyProgress(html, today, capturedAt);
  if (!progress) return failure('progress-unavailable', t('还没读到 Discover 本季 5% 返现进度，请确认官网返现日历已加载。'));
  return { ok: true, record: recordOf(suffix, capturedAt, 'quarterly', { discoverQuarterlyCard: true, discoverQuarterly: progress }) };
}

export function parseDiscoverPage({ url, html = '', capturedAt = new Date().toISOString(), today, checks, anchors, followCard = null }) {
  const summary = isDiscoverOverview(url);
  if (!summary && !isDiscoverQuarterly(url)) return failure('not-account-page', t('请打开 Capital One 的账户总览或 Discover 卡的返现页。'));
  if (checks?.signedOut) return failure('login-needed', t('请先登录 Capital One。'));
  const day = today ?? localDateOf(capturedAt);
  return summary ? parseSummary({ html, capturedAt, today: day, anchors }) : parseRewards({ html, capturedAt, today: day, followCard });
}

// The run's follow-up (programs.js followUp): each Discover card's rewards page, for its calendar.
export function discoverQuarterlyReads({ parsed }) {
  const pages = (parsed?.cards || []).map(({ id, suffix }) => ({ url: discoverRewardsUrl(id), card: suffix }));
  return pages.length ? { pages, back: null } : null;
}

// A card whose 5% calendar was read this quarter as not activated: { quarter, categories }, for its
// once-a-quarter reminder (reminders.js). Null otherwise: activated, not eligible, or not read yet
// this quarter (a refresh reads every card's calendar; the stale reminder covers one long unread).
export function discoverToActivate(record, today) {
  const progress = record?.program === DISCOVER.id ? record.discoverQuarterly : null;
  if (progress?.status !== 'inactive' || !today || progress.quarter !== quarterOf(today)) return null;
  return { quarter: progress.quarter, categories: progress.categories || null };
}

const isDiscoverAccountPage = (url) => isDiscoverOverview(url) || isDiscoverQuarterly(url);
export const discover = {
  id: DISCOVER.id,
  name: DISCOVER.name,
  site: 'myaccounts.capitalone.com',
  origins: DISCOVER.origins,
  openUrl: DISCOVER.overviewUrl,
  isSiteUrl: isDiscoverUrl,
  isAccountPage: isDiscoverAccountPage,
  // matches: the cards' rewards pages too, which the follow-up reads (a read counts only a program's
  // pages as account pages).
  pages: [{ page: 'overview', label: 'Account Summary', url: DISCOVER.overviewUrl, matches: isDiscoverAccountPage, via: isDiscoverWaypoint }],
  // Each Discover card's rewards page, for its 5% cash back calendar (discover.js discoverQuarterlyReads).
  followUp: { page: 'quarterly', label: '5% Cash Back Calendar', pick: discoverQuarterlyReads, matches: isDiscoverQuarterly, parts: ['quarterly'],
    via: (url) => isDiscoverWaypoint(url) || isDiscoverOverview(url) },
  readOptions: discoverReadOptions,
  signedIn: discoverSignedIn,
  parse: parseDiscoverPage,
  balances: [{ key: 'discoverRewards', label: 'Discover Rewards', money: true }],
  groupsCards: true,
  cardName: (record) => record.cardName ?? null,
  tracksAwards: false,
  tracksPoints: false,
};
