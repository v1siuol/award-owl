// Delta SkyMiles: redeemable miles, Medallion status and member ending from the account page; MQD from
// My SkyMiles' MQD Earning Summary; Companion Certificates, eCredits and unused tickets from
// Certificates, eCredits & Vouchers (amounts and deadlines; redemption codes and ticket numbers are
// never kept). A list that did not load in full keeps the last one. A one-click run reads Delta in
// a foreground tab (one at a time with Bilt and Chase); a visit reads it in a background tab.

import { compatibleMemberSuffix, numericMemberNumber, numericMemberSuffix, preferMemberSuffix, withMemberNumber } from './member-suffix.js';
import { finalizeAwards } from './awards.js';
import { findDate, todayISO } from './dates.js';
import { htmlElements, htmlToLines, htmlWithinClass, stripNonContent } from './text.js';
import { t } from './i18n.js';
import { pathOn } from './url.js';

const SITE = 'https://www.delta.com';
export const DELTA = {
  id: 'delta',
  name: 'Delta Air Lines',
  overviewUrl: `${SITE}/myskymiles/overview`,
  certificatesUrl: `${SITE}/my-profile/certificates`,
  origins: [`${SITE}/*`],
};

export const isDeltaUrl = (url) => pathOn(url, SITE) != null;

export const isDeltaOverview = (url) => /^\/myskymiles\/overview\/?$/i.test(pathOn(url, SITE) ?? '');
export const isDeltaCertificates = (url) => /^\/my-profile\/certificates\/?$/i.test(pathOn(url, SITE) ?? '');

const NUMBER = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)';
const MQD_VALUE = `(?:-\\$?|\\$-?)?\\s*${NUMBER}(?:\\.\\d{1,2})?`;
const MILES = '(?:miles available|available (?:skymiles|miles)|redeemable miles|(?:sky)?miles balance)';
const MEMBER = /\bskymiles(?:®)?\s*(?:#|(?:member(?:ship)?\s+)?(?:number|no\.?))\s*:?\s*/i;
const TIERS = ['SkyMiles Member', 'Silver Medallion', 'Gold Medallion', 'Platinum Medallion', 'Diamond Medallion', 'Delta 360'];
const TIER_VALUE = /^(skymiles\s*(?:®\s*)?member|(?:silver|gold|platinum|diamond)\s+medallion|delta\s+360)(?:\s*[®™°])?\b/i;
const NO_ACTIVE_CERTIFICATES = /you currently have no recent or active certificates or ecredits to display here/i;
const EMPTY = /(?:you (?:don['’]t|do not) (?:currently )?have any (?:available )?(?:ecredits|certificates|vouchers)|no (?:available |active )?(?:certificates|ecredits|vouchers)(?: or ecredits)? (?:found|available|at this time)|there are no (?:certificates|ecredits|vouchers))/i;
const WALLET_TITLE = /^(?:use certificates (?:and|&) ecredits|certificates,? ecredits (?:and|&) vouchers)$/i;
const AWARD_LABEL = /^(?:unused e-?ticket|unused ecredit|ecredit|certificate|(?:delta |(?:platinum|reserve) )?(?:companion (?:certificate|pass)|flight certificate)|(?:global|regional) upgrade certificate|voucher)$/i;
const EXPIRY = /^(?:expiration date|expiry date|expires?(?: on)?|valid (?:through|until)|redeem by|(?:book|complete travel) by)\s*:?\s*/i;
const CLOSED = /^(?:status\s*:?\s*)?(?:closed|used|redeemed|expired|void(?:ed)?)$/i;
const SUMMARY_TITLE = /^mqd earning summary$/i;
const SUMMARY_CARD = '.aura-toggle-area';
const SUMMARY_BUTTON = 'button.aura-toggle-area__wrapper__icon';

export const deltaSignedIn = {
  selector: 'header a, header button, .skymiles-medallion-banner__details__container',
  text: `^\\s*(?:log out|sign out)\\s*$|\\b${NUMBER}\\s+miles\\b|\\bskymiles\\s*#\\s*\\d{6,14}\\b`,
};

export function deltaReadOptions(url) {
  const shared = { expand: false, signedOut: 'input[type="password"]' };
  if (isDeltaCertificates(url)) {
    return { ...shared, ready: {
      selector: 'idp-edoc-ecert p[aria-label="addErrMsg"]',
      selectorText: NO_ACTIVE_CERTIFICATES.source,
      text: `(?:^|\\n)\\s*${AWARD_LABEL.source.slice(1, -1)}[ \\t]*\\n(?:[^\\n]*\\n){0,8}[ \\t]*(?:status:?\\s+)?(?:active|available|open|used|expired|closed|expiration date|expires?)\\b`,
    } };
  }
  return { ...shared, ready: { selector: '.aura-tracker-header__title', text: '\\bmedallion status progress\\b' },
    open: [{ selector: `${SUMMARY_CARD} ${SUMMARY_BUTTON}[aria-expanded="false"]`, text: '^toggle$', optional: true, field: 'tier-progress',
      scope: SUMMARY_CARD, panelTitle: SUMMARY_TITLE.source, titleSelector: '.aura-entry-item__contents__description__title',
      waitFor: `${SUMMARY_CARD}:has(${SUMMARY_BUTTON}[aria-expanded="true"])`,
      content: { text: '\\bflights\\b[\\s\\S]*\\bmqd boost\\b[\\s\\S]*\\bdelta vacations\\b[\\s\\S]*\\bother\\b' },
      close: SUMMARY_BUTTON, closeText: '^toggle$' }] };
}

function valueAfter(lines, label) {
  const index = lines.findIndex((line) => label.test(line));
  if (index < 0) return '';
  return lines[index].slice(lines[index].match(label).index).replace(label, '').trim() || lines[index + 1] || '';
}

const count = (text) => text == null ? null : Number(text.replace(/,/g, ''));
const mqdCount = (text) => count(text?.replace(/[$\s]/g, ''));

function accountFrom(lines) {
  const memberValue = valueAfter(lines, MEMBER);
  const memberSuffix = numericMemberSuffix(memberValue);
  const namedTier = valueAfter(lines, /^(?:current (?:medallion )?status|your current status)\s*:?\s*/i).match(TIER_VALUE)?.[1];
  const tier = namedTier && TIERS.find((name) => name.toLowerCase() === namedTier.replace(/®/g, '').replace(/\s+/g, ' ').toLowerCase());
  const after = valueAfter(lines, new RegExp(`^${MILES}\\s*:?\\s*`, 'i'));
  const valueBefore = new RegExp(`^(${NUMBER})\\s+(?:${MILES}|redeemable miles)$`, 'i');
  const balance = count(after.match(new RegExp(`^(${NUMBER})(?=\\s|$)`))?.[1] ||
    lines.map((line) => line.match(valueBefore)?.[1]).find(Boolean));
  return { memberSuffix, memberNumber: numericMemberNumber(memberValue), tier: tier ?? null, balance };
}

function totalFromSummary(source) {
  const summary = htmlElements(source, /^<idp-earns-summary\b/i).next().value;
  if (!summary) return null;
  const buckets = new Set(['flights', 'mqd boost & headstart', 'delta vacations', 'other']);
  const amounts = new Map();
  const amountPattern = new RegExp(`^${MQD_VALUE}$`);
  for (const row of htmlElements(summary.contents, /^<aura-entry-item\b/i)) {
    const bucket = htmlToLines(htmlWithinClass(row.contents, 'aura-entry-item__contents__description__title')).join(' ').toLowerCase();
    if (!buckets.has(bucket) || /\bpending\b/i.test(htmlToLines(row.contents).join(' '))) continue;
    const value = htmlToLines(htmlWithinClass(row.contents, 'aura-entry-item__value__amount')).join(' ');
    if (value === '--') amounts.set(bucket, 0);
    else if (amountPattern.test(value)) amounts.set(bucket, mqdCount(value));
  }
  if (amounts.size !== buckets.size) return null;
  return [...amounts.values()].reduce((sum, amount) => sum + Math.round(amount * 100), 0) / 100;
}

function progressFrom(source, lines, today) {
  const earned = '(?:mqds? earned|earned mqds?|(?:total|current|year.to.date) mqds?|medallion qualification dollars earned)';
  const forward = new RegExp(`^${earned}\\s*:?\\s*`, 'i');
  const reverse = new RegExp(`^(${MQD_VALUE})\\s+${earned}$`, 'i');
  const mqd = mqdCount(valueAfter(lines, forward).match(new RegExp(`^(${MQD_VALUE})$`))?.[1] ||
    lines.map((line) => line.match(reverse)?.[1]).find(Boolean)) ?? totalFromSummary(source);
  if (mqd == null) return null;
  const heading = htmlWithinClass(source, 'aura-tracker-header__title');
  const trackerYear = htmlToLines(heading).join(' ').match(/\b(20\d{2}) medallion status progress\b/i)?.[1];
  const year = lines.map((line) => line.match(/\b(?:qualification year:?\s+(20\d{2})|(20\d{2}) qualification year)\b/i)).find(Boolean);
  return { mqd, year: Number(trackerYear || year?.[1] || year?.[2] || today.slice(0, 4)) };
}

const CURRENCIES = { '$': 'USD', 'US$': 'USD', 'CA$': 'CAD', 'C$': 'CAD', 'A$': 'AUD', '€': 'EUR', '£': 'GBP' };
const AMOUNT_LABEL = /^(?:value|amount|remaining balance|balance)\s*:?\s*/i;
const AMOUNT = new RegExp(`^((?:US|CA|C|A)?\\$|€|£)\\s*(${NUMBER}(?:\\.\\d{2})?)(?:\\s+(USD|CAD|AUD|EUR|GBP))?$`, 'i');

function entryFrom(lines) {
  const label = lines[0];
  const companion = /companion/i.test(label) || lines.slice(1).some((line) => /\bcompanion certificate\b/i.test(line));
  const credit = /ecredit/i.test(label);
  const ticket = /ticket/i.test(label);
  const expiresAt = findDate(valueAfter(lines, EXPIRY));
  const status = lines.slice(1).some((line) => /^(?:status\s*:?\s*)?(?:open|available|active)$/i.test(line));
  const price = AMOUNT.exec(valueAfter(lines.slice(1), AMOUNT_LABEL)) ||
    lines.slice(1).map((line) => AMOUNT.exec(line)).find(Boolean);
  if (!expiresAt && !status && !price) return null;
  const transfer = lines.slice(1).find((line) => /^(?:non[- ]?)?transferable$/i.test(line));
  return {
    label: companion ? 'Companion Certificate' : credit ? 'Delta eCredit' : ticket ? 'Unused eTicket' : label,
    type: companion ? 'companion-certificate' : credit ? 'delta-ecredit' : ticket ? 'delta-unused-ticket' : 'certificate-award',
    expiresAt,
    expiresText: expiresAt,
    ...(companion && expiresAt && { deadlineLabel: '完成旅行截止' }),
    ...(price && (credit || ticket) && { amount: count(price[2]), currency: price[3]?.toUpperCase() || CURRENCIES[price[1].toUpperCase()] }),
    details: transfer ? [transfer] : [],
  };
}

// Not yet checked live with certificates: Companion Certificate and eCredit rows are read as the
// fixture lays them out (amount, currency, deadline). Check the fields on an account that holds some.
function awardsFrom(source) {
  const wallet = htmlElements(source, /^<idp-edoc-ecert\b/i).next().value;
  const main = htmlElements(source, /^<main\b/i).next().value;
  const lines = htmlToLines(wallet?.contents || main?.contents || source);
  if (lines.some((line) => NO_ACTIVE_CERTIFICATES.test(line))) return [];
  const heading = lines.findIndex((line) => WALLET_TITLE.test(line));
  if (!wallet && heading < 0) return null;
  const lookup = lines.findIndex((line) => /^look up ecredits or certificates$/i.test(line));
  const rows = lines.slice(heading + 1, lookup > heading ? lookup : lines.length);
  if (rows.some((line) => EMPTY.test(line))) return [];
  const starts = rows.flatMap((line, i) => {
    const subtype = /^certificate$/i.test(rows[i - 1] || '') && /(?:^| )certificate$/i.test(line) && !/^certificate$/i.test(line);
    return AWARD_LABEL.test(line) && !subtype ? [i] : [];
  });
  if (!starts.length) return null;
  const awards = [];
  for (const [i, start] of starts.entries()) {
    const row = rows.slice(start, starts[i + 1] ?? start + 12);
    if (row.slice(1).some((line) => CLOSED.test(line))) continue;
    const award = entryFrom(row);
    if (!award) return null;
    awards.push(award);
  }
  return awards;
}

export function parseDeltaPage({ html, url, capturedAt = new Date().toISOString(), today = todayISO(), overviewMember }) {
  const onCertificates = isDeltaCertificates(url);
  if (!onCertificates && !isDeltaOverview(url)) return { ok: false, reason: 'not-account-page', error: t('请打开 Delta 的 SkyMiles 账户页。') };
  const source = stripNonContent(html);
  const lines = htmlToLines(source);
  const banner = htmlWithinClass(source, 'skymiles-medallion-banner__details__container');
  // The banner has the member number and miles. Its status line is gone since November 2026 (for
  // a SkyMiles Member, at least); the header's account panel still says "Current Status: SkyMiles®
  // Member", so the tier falls back to the whole page.
  const fromBanner = banner ? accountFrom(htmlToLines(banner)) : null;
  const account = fromBanner ? { ...fromBanner, tier: fromBanner.tier ?? accountFrom(lines).tier } : accountFrom(lines);
  const tierProgress = onCertificates ? null : progressFrom(source, lines, today);
  if (overviewMember && account.memberSuffix && !compatibleMemberSuffix(overviewMember, account.memberSuffix)) {
    return { ok: false, reason: 'member-mismatch', error: t('Delta 页面上的会员号与本次抓取的账户不同，已跳过。') };
  }
  const memberSuffix = preferMemberSuffix(account.memberSuffix, overviewMember);
  if (!memberSuffix || (!account.memberSuffix && account.balance == null && !tierProgress)) {
    return /<input\b[^>]*\btype=["']password["']/i.test(source)
      ? { ok: false, reason: 'login-needed', error: t('Delta 要求重新登录。') }
      : { ok: false, reason: 'missing-account-data', error: t('没读到 Delta 账户数据，请确认页面已加载。') };
  }
  const awards = onCertificates ? awardsFrom(source) : null;
  const warnings = [];
  if (!onCertificates && account.balance == null) warnings.push(t('没读到 Delta 里程余额。'));
  if (onCertificates && !awards) warnings.push(t('没读到完整的 Delta 证书列表，保留上次的数据。'));
  if (!onCertificates && !tierProgress) warnings.push(t('没读到 Delta MQD 进度。'));
  const { origin, pathname } = new URL(url);
  return { ok: true, record: {
    program: DELTA.id,
    programName: DELTA.name,
    accountKey: `${DELTA.id}:${memberSuffix}`,
    account: withMemberNumber({ memberSuffix, tier: account.tier, status: null }, account.memberNumber),
    points: { balance: account.balance, lastActivity: null, expiresAt: null, expiresInferred: false },
    ...(tierProgress && { tierProgress }),
    awards: finalizeAwards(awards || []),
    sourcePage: awards ? 'awards' : 'overview',
    noAwards: Boolean(awards) && !awards.length,
    url: `${origin}${pathname}`,
    title: onCertificates ? 'Certificates, eCredits & Vouchers' : 'My SkyMiles',
    capturedAt,
    warnings,
  } };
}

// SkyMiles never expire: https://www.delta.com/us/en/skymiles/program-resources/program-rules
// Medallion (MQD, Dec 31): https://www.delta.com/us/en/skymiles/medallion-program/how-to-qualify
// Companion Certificate (its deadline is for completing travel): https://www.delta.com/us/en/booking-information/companion-certificates
export const delta = {
  id: DELTA.id,
  name: DELTA.name,
  site: 'delta.com',
  origins: DELTA.origins,
  openUrl: DELTA.overviewUrl,
  isSiteUrl: isDeltaUrl,
  isAccountPage: (url) => isDeltaOverview(url) || isDeltaCertificates(url),
  pages: [
    { page: 'overview', label: 'My SkyMiles', url: DELTA.overviewUrl, matches: isDeltaOverview },
    // Delta's certificate wallet can stay unrendered in an inactive tab: read in front, unless every
    // stored account turned its award list off.
    { page: 'awards', label: 'Certificates, eCredits & Vouchers', url: DELTA.certificatesUrl, matches: isDeltaCertificates, requiresOverviewMember: true,
      parts: ['awards'], foreground: true },
  ],
  readOptions: deltaReadOptions,
  signedIn: deltaSignedIn,
  parse: parseDeltaPage,
  balanceWord: '里程', // as written in Chinese, for what the popup translates itself
  get balanceLabel() { return t(this.balanceWord); },
  pointsNeverExpire: true,
};
