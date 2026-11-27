// American Airlines AAdvantage: from Account summary the redeemable miles, the expiry the page
// shows, status, member ending and Loyalty Points; from Travel credit the Trip and Flight Credits
// (amount and deadline; ticket and credit numbers are never kept). A list that did not load in
// full keeps the last one.

import { memberNumberOf, memberSuffixOf, withMemberNumber } from './member-suffix.js';
import { finalizeAwards } from './awards.js';
import { findDate, todayISO } from './dates.js';
import { htmlElements, htmlToLines, htmlWithinClass, stripNonContent } from './text.js';
import { t } from './i18n.js';
import { pathOn } from './url.js';

const SITE = 'https://www.aa.com';
const PROFILE = '/aadvantage-program/profile/';
export const AMERICAN = {
  id: 'american',
  name: 'American Airlines',
  overviewUrl: `${SITE}${PROFILE}account-summary`,
  travelCreditsUrl: `${SITE}${PROFILE}travel-credits`,
  origins: [`${SITE}/*`],
};

export const isAmericanUrl = (url) => pathOn(url, SITE) != null;

const matchesPage = (url, path) => pathOn(url, SITE)?.replace(/\/$/, '') === PROFILE + path;
export const isAmericanOverview = (url) => matchesPage(url, 'account-summary');
export const isAmericanTravelCredits = (url) => matchesPage(url, 'travel-credits');

const field = (name) => `[class*="_${name}_"]`;
export const americanSignedIn = {
  selector: `a[href*="/logout"], ${field('aadvantage-number')}`,
  text: '^\\s*(?:log out|#\\s*[a-z0-9]{7})\\s*$',
};

export function americanReadOptions(url) {
  const ready = isAmericanTravelCredits(url)
    ? { selector: `${field('no-travel-credits-title')}, ${field('card-container')}:has(${field('amount')}):has(${field('expires-text')})` }
    : { selector: `main:has(${field('aadvantage-number')}):has(${field('miles-number')}):has(${field('points-number')})` };
  return { expand: false, signedOut: 'input[type="password"]', ready };
}

const componentText = (html, name) => htmlToLines(htmlWithinClass(html, `_${name}_`)).join(' ');
const NUMBER = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)';
const wholeNumber = new RegExp(`^${NUMBER}$`);
const count = (text) => Number(text.replace(/,/g, ''));
const countFrom = (html, name) => {
  // The balance and progress components put their captions and help buttons after the number.
  const [text] = htmlToLines(htmlWithinClass(html, `_${name}_`));
  return wholeNumber.test(text) ? count(text) : null;
};
const TIERS = ['AAdvantage Member', 'Gold', 'Platinum', 'Platinum Pro', 'Executive Platinum', 'ConciergeKey'];
const TIER = /^(?:aadvantage\s*®?\s*)?(member|gold|platinum pro|platinum|executive platinum|concierge\s*key)(?:\s*[®™℠])?(?:\s+status)?$/i;

function readAccount(html) {
  const member = componentText(html, 'aadvantage-number').match(/^#?\s*([a-z0-9]{7})$/i)?.[1];
  const tierText = componentText(html, 'aadvantage-member').match(TIER)?.[1]?.toLowerCase().replace(/concierge\s+key/, 'conciergekey');
  const tier = TIERS.find((name) => name.toLowerCase() === tierText || (tierText === 'member' && name === 'AAdvantage Member'));
  const expiry = componentText(html, 'miles-expiring');
  const expiryExempt = /\b(?:miles (?:never expire|will not expire|do not expire|don['’]t expire)|no (?:mileage )?expiration date)\b/i.test(expiry);
  return {
    account: withMemberNumber({ memberSuffix: memberSuffixOf(member), tier: tier ?? null, status: null }, memberNumberOf(member)),
    points: {
      balance: countFrom(html, 'miles-number'),
      lastActivity: null,
      expiresAt: expiryExempt ? null : findDate(expiry),
      expiresInferred: false,
      ...(expiryExempt && { expiryExempt: true }),
    },
  };
}

function readProgress(html, today) {
  const loyaltyPoints = countFrom(html, 'points-number');
  if (loyaltyPoints == null) return null;
  const [calendarYear, month] = today.split('-').map(Number);
  const reset = findDate(componentText(html, 'qualification-ends'));
  const year = reset?.endsWith('-03-01') ? Number(reset.slice(0, 4)) - 1 : calendarYear - Number(month < 3);
  const deadline = new Date(Date.UTC(year + 1, 2, 0)).toISOString().slice(0, 10);
  return { year, loyaltyPoints, deadline };
}

const EMPTY = /^no travel credits?$/i;
const CLOSED = /^(?:status\s*:?\s*)?(?:used|expired|redeemed|void|unavailable)$/i;
const CURRENCIES = { '$': 'USD', 'US$': 'USD', 'CA$': 'CAD', 'C$': 'CAD', 'A$': 'AUD', 'NZ$': 'NZD', 'MX$': 'MXN', '€': 'EUR', '£': 'GBP' };
const CURRENCY = 'USD|CAD|AUD|NZD|MXN|EUR|GBP';
const AMOUNT = new RegExp(`^(?:(${CURRENCY})\\s*)?((?:US|CA|C|A|NZ|MX)?\\$|€|£)?\\s*(${NUMBER}(?:\\.\\d{2})?)(?:\\s*(${CURRENCY}))?$`, 'i');
const CREDIT_CARD = /\sclass=["'][^"']*_card-container_[^"']*["']/i;

// Not yet checked live with credits: Trip Credit and Flight Credit cards are read as the fixture
// lays them out (amount, deadline). Check the fields on an account that holds some.
function readTravelCredits(html) {
  const heading = htmlElements(html, /\sclass=["'][^"']*_travel-credit-header_[^"']*["']/i).next().value;
  if (!heading) return null;
  const content = html.slice(html.indexOf(heading.html) + heading.html.length);
  const awards = [];
  let foundCard = false;
  for (const card of htmlElements(content, CREDIT_CARD)) {
    const flight = htmlWithinClass(card.contents, '_flight-credit-number_') != null;
    const trip = htmlWithinClass(card.contents, '_trip-credit-number_') != null;
    if (flight === trip) return null;
    foundCard = true;
    if (htmlToLines(card.contents).some((line) => CLOSED.test(line))) continue;
    const price = componentText(card.contents, 'amount').match(AMOUNT);
    const currency = (price?.[4] || price?.[1])?.toUpperCase() || CURRENCIES[price?.[2]?.toUpperCase()];
    const expiresAt = findDate(componentText(card.contents, 'expires-text'));
    if (!currency || !expiresAt) return null;
    awards.push({
      label: flight ? 'Flight Credit' : 'Trip Credit',
      type: flight ? 'aa-flight-credit' : 'aa-trip-credit',
      expiresAt,
      expiresText: expiresAt,
      deadlineLabel: flight ? '开始旅行截止' : '使用截止',
      amount: count(price[3]),
      currency,
    });
  }
  return foundCard || EMPTY.test(componentText(content, 'no-travel-credits-title')) ? awards : null;
}

export function parseAmericanPage({ html, url, capturedAt = new Date().toISOString(), today = todayISO(), overviewMember }) {
  const onCredits = isAmericanTravelCredits(url);
  if (!onCredits && !isAmericanOverview(url)) return { ok: false, reason: 'not-account-page', error: t('请打开 AAdvantage 账户总览。') };
  const source = stripNonContent(html);
  const main = htmlElements(source, /^<main\b/i).next().value?.contents || source;
  const { account, points } = readAccount(main);
  if (!account.memberSuffix) {
    return /<input\b[^>]*\btype=["']password["']/i.test(source)
      ? { ok: false, reason: 'login-needed', error: t('American Airlines 要求重新登录。') }
      : { ok: false, reason: 'missing-account-data', error: t('没读到 AAdvantage 会员号，请确认账户页已加载。') };
  }
  if (overviewMember && account.memberSuffix !== overviewMember) {
    return { ok: false, reason: 'member-mismatch', error: t('American Airlines 页面上的会员号与本次抓取的账户不同。') };
  }
  const tierProgress = onCredits ? null : readProgress(main, today);
  const awards = onCredits ? readTravelCredits(main) : null;
  const warnings = [];
  if (!onCredits && points.balance == null) warnings.push(t('没读到 AAdvantage 里程余额。'));
  if (!onCredits && !tierProgress) warnings.push(t('没读到本资格年度的 Loyalty Points。'));
  if (onCredits && !awards) warnings.push(t('没读到完整的 American Airlines 旅行额度列表，保留上次的数据。'));
  const { origin, pathname } = new URL(url);
  return { ok: true, record: {
    program: AMERICAN.id,
    programName: AMERICAN.name,
    accountKey: `${AMERICAN.id}:${account.memberSuffix}`,
    account,
    points,
    ...(tierProgress && { tierProgress }),
    awards: finalizeAwards(awards || []),
    sourcePage: awards ? 'awards' : 'overview',
    noAwards: Boolean(awards) && awards.length === 0,
    url: origin + pathname,
    title: onCredits ? 'Travel credit' : 'Account summary',
    capturedAt,
    warnings,
  } };
}

// AAdvantage: miles expire after 24 months without activity; Loyalty Points qualify from March 1 to
// the end of February. https://www.aa.com/pubcontent/en_US/aadvantage-program/answers-support/aadvantage-faq.html
// Travel credits: https://www.aa.com/web/i18n/customer-service/payment-options/travel-credit.html
export const american = {
  id: AMERICAN.id,
  name: AMERICAN.name,
  site: 'aa.com',
  origins: AMERICAN.origins,
  openUrl: AMERICAN.overviewUrl,
  isSiteUrl: isAmericanUrl,
  isAccountPage: (url) => isAmericanOverview(url) || isAmericanTravelCredits(url),
  pages: [
    { page: 'overview', label: 'Account summary', url: AMERICAN.overviewUrl, matches: isAmericanOverview },
    { page: 'awards', label: 'Travel credit', url: AMERICAN.travelCreditsUrl, matches: isAmericanTravelCredits, requiresOverviewMember: true, parts: ['awards'] },
  ],
  readOptions: americanReadOptions,
  signedIn: americanSignedIn,
  parse: parseAmericanPage,
  balanceWord: '里程', // as written in Chinese, for what the popup translates itself
  get balanceLabel() { return t(this.balanceWord); },
  get inactivityRule() { return t('连续 24 个月没有赚里程或用里程，里程才会过期'); },
  get pointsNote() { return t('AAdvantage 账户总览会显示最早的里程到期日。点卡片上的刷新图标更新。'); },
};
