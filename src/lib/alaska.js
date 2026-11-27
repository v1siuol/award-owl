// Alaska Airlines Atmos Rewards: from Account Overview the redeemable points, status, member ending
// and this year's Status Points; from Wallet the funds balance, travel credits, upgrade certificates
// and discount / companion fares (redemption codes and payment cards are never kept). A list that
// did not load in full keeps the last one.

import { memberNumberOf, memberSuffixOf, withMemberNumber } from './member-suffix.js';
import { finalizeAwards } from './awards.js';
import { findDate, todayISO } from './dates.js';
import { decodeEntities, htmlElements, htmlToLines, htmlWithinClass, stripNonContent } from './text.js';
import { t } from './i18n.js';
import { pathOn } from './url.js';

const SITE = 'https://www.alaskaair.com';
const ACCOUNT = '/atmosrewards/account/';
export const ALASKA = {
  id: 'alaska',
  name: 'Alaska Airlines',
  overviewUrl: `${SITE}${ACCOUNT}overview`,
  walletUrl: `${SITE}${ACCOUNT}wallet`,
  origins: [`${SITE}/*`],
};

export const isAlaskaUrl = (url) => pathOn(url, SITE) != null;

const accountPath = (url) => (pathOn(url, SITE) ?? '').replace(/\/$/, '');
export const isAlaskaOverview = (url) => accountPath(url) === `${ACCOUNT}overview`;
export const isAlaskaWallet = (url) => [`${ACCOUNT}wallet`, '/account/wallet'].includes(accountPath(url));

const MEMBER_NUMBER = '\\d{6,14}';
export const alaskaSignedIn = {
  selector: 'borealis-header[guestinfo]',
  attribute: 'guestinfo',
  text: `"loyalty_number"\\s*:\\s*(?:"${MEMBER_NUMBER}"|${MEMBER_NUMBER}(?=\\s*[,}]))`,
};

export function alaskaReadOptions(url) {
  const signedOut = 'input[type="password"]';
  if (isAlaskaWallet(url)) {
    return { signedOut, ready: { selector: 'main.wallet .wallet-balance', text: 'discounts and companion fares', all: true },
      expand: true, expandSelector: '#show-more-button', expandField: 'awards' };
  }
  return { signedOut, ready: { selector: 'main:has(.guest-information-container):has(.available-points .display-md):has(.points-header .points-value)' },
    expand: false };
}

const NUMBER = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)';
const WHOLE_NUMBER = new RegExp(`^${NUMBER}$`);
const asNumber = (text) => Number(text.replace(/,/g, ''));
const numeric = (text) => WHOLE_NUMBER.test(text) ? asNumber(text) : null;
const textIn = (html, name) => htmlToLines(htmlWithinClass(html ?? '', name));
const TIERS = ['Member', 'Silver', 'Gold', 'Platinum', 'Titanium'];

function tierName(value) {
  const text = String(value || '').replace(/[™®]/g, '').trim();
  const match = text.match(/^(?:atmos(?: rewards)?\s+)?(member|silver|gold|platinum|titanium)(?:\s+status)?$/i);
  const tier = match && TIERS.find((name) => name.toLowerCase() === match[1].toLowerCase());
  return tier ? `Atmos ${tier}` : null;
}

function guestInfo(html) {
  const info = html.match(/<borealis-header\b[^>]*\bguestinfo=(["'])(.*?)\1/i)?.[2];
  if (!info) return {};
  try {
    return JSON.parse(decodeEntities(info)) || {};
  } catch {
    return {};
  }
}

function readAccount(source, main) {
  const guest = guestInfo(source);
  const lines = textIn(main, 'guest-information-container');
  const memberLabel = new RegExp(`^rewards no\\.?\\s*#?\\s*(${MEMBER_NUMBER})$`, 'i');
  const member = lines.map((line) => line.match(memberLabel)?.[1]).find(Boolean) || String(guest.loyalty_number ?? '');
  const memberSuffix = new RegExp(`^${MEMBER_NUMBER}$`).test(member) ? memberSuffixOf(member) : null;
  const tier = lines.map(tierName).find(Boolean) || tierName(guest.loyalty_tier);
  const balance = numeric(textIn(htmlWithinClass(main, 'points-header'), 'points-value')[0]) ?? numeric(String(guest.loyalty_points ?? ''));
  return { memberSuffix, memberNumber: memberSuffix && memberNumberOf(member), tier, balance };
}

function readProgress(main, today) {
  const lines = textIn(main, 'available-points');
  const label = lines.findIndex((line) => /^status points earned this year$/i.test(line));
  const statusPoints = label >= 0 ? lines.slice(label + 1).map(numeric).find((value) => value != null) : null;
  return statusPoints == null ? null : { year: Number(today.slice(0, 4)), statusPoints };
}

const US_DOLLARS = new RegExp(`(?:^|\\s)(?:US)?\\$\\s*(${NUMBER}(?:\\.\\d{2})?)(?=$|\\s)`, 'i');
const dollars = (text) => {
  const value = text.match(US_DOLLARS)?.[1];
  return value != null ? asNumber(value) : null;
};
const TR = /^<tr\b/i;
const TD = /^<td\b/i;
const TH = /^<th\b/i;
const cellText = (chapter, tag) => [...htmlElements(chapter, tag)].map(({ contents }) => htmlToLines(contents).join(' '));

function readFunds(html) {
  const wallet = htmlElements(html, /^<main\b[^>]*\bclass=["'][^"']*\bwallet\b/i).next().value?.contents;
  if (!wallet) return { balance: null, awards: null };
  const balance = dollars(textIn(wallet, 'wallet-balance').join(' '));
  const rows = [...htmlElements(wallet, /^<tr\b[^>]*\bclass=["'][^"']*\bcertificate\b/i)];
  const empty = balance === 0 && htmlToLines(wallet).some((line) => /^you don['’]t have any available credits or certificates yet\.?$/i.test(line));
  if (empty && !rows.length) return { balance, awards: [] };
  if (!rows.length || balance == null) return { balance, awards: null };
  const awards = [];
  for (const row of rows) {
    const [issued, expiration, , remaining] = cellText(row.contents, TD);
    const expiresAt = findDate(expiration);
    const amount = dollars(remaining || '');
    if (!findDate(issued) || amount == null || (!expiresAt && !/^none$/i.test(expiration || ''))) return { balance, awards: null };
    if (amount > 0) awards.push({
      label: 'Wallet Credit', type: 'alaska-wallet-credit', amount, currency: 'USD', expiresAt, expiresText: expiresAt,
    });
  }
  return { balance, awards };
}

function walletSection(source, title) {
  const headings = [...htmlElements(source, /^<auro-header\b/i)];
  const index = headings.findIndex((heading) => title.test(htmlToLines(heading.contents).join(' ')));
  if (index < 0) return null;
  const heading = headings[index].html;
  const start = source.indexOf(heading) + heading.length;
  const next = headings[index + 1]?.html;
  return source.slice(start, next ? source.indexOf(next, start) : source.length);
}

const CLOSED = /^(?:status\s*:?\s*)?(?:used|expired|redeemed|void|unavailable)$/i;

function readCertificates(source, { title, emptyTestId, upgrade = false }) {
  const section = walletSection(source, title);
  if (section == null) return null;
  const expiry = cellText(section, TH).findIndex((label) => /^(?:expiration(?: date)?|expiry(?: date)?|expires(?: on)?|valid through)$/i.test(label));
  if (expiry < 0) return section.includes(`data-testid="${emptyTestId}"`) ? [] : null;

  const rows = [...htmlElements(section, TR)].map(({ contents }) => cellText(contents, TD)).filter((cells) => cells.length);
  if (!rows.length) return null;
  const awards = [];
  for (const cells of rows) {
    if (cells.some((cell) => CLOSED.test(cell))) continue;
    const expiresAt = findDate(cells[expiry]);
    if (!expiresAt) return null;
    const description = cells.filter((_, index) => index !== expiry).join(' ');
    const companion = /\bcompanion fare\b/i.test(description);
    const global = /\bglobal companion award\b/i.test(description);
    const label = upgrade ? 'Upgrade Certificate' : global ? 'Global Companion Award' : companion ? 'Companion Fare' : 'Discount Code';
    const type = upgrade ? 'alaska-upgrade' : global || companion ? 'alaska-companion' : 'alaska-discount';
    awards.push({ label, type, expiresAt, expiresText: expiresAt, ...(!upgrade && { deadlineLabel: '预订截止' }) });
  }
  return awards;
}

// Not yet checked live with money or certificates in the Wallet: the funds rows and the upgrade and
// discount / companion sections are read as the empty Wallet and the fixture lay them out. Check
// the fields on an account that has a balance and some certificates.
function readWallet(source) {
  const funds = readFunds(source);
  const upgrade = readCertificates(source, { title: /^upgrade certificates$/i, emptyTestId: 'no-vouchers', upgrade: true });
  const discount = readCertificates(source, { title: /^discounts and companion fares$/i, emptyTestId: 'no-discounts' });
  const pagination = new RegExp(`\\bshowing\\s+(${NUMBER})\\s*(?:/|of)\\s*(${NUMBER})\\b`, 'gi');
  const incomplete = [...htmlToLines(source).join(' ').matchAll(pagination)].some((match) => asNumber(match[1]) < asNumber(match[2]));
  const awards = !incomplete && funds.awards && upgrade && discount ? finalizeAwards([...funds.awards, ...upgrade, ...discount]) : null;
  const balance = funds.balance === 0 && !funds.awards ? null : funds.balance;
  return { balance, awards };
}

export function parseAlaskaPage({ html, url, capturedAt = new Date().toISOString(), today = todayISO(), overviewMember }) {
  const onWallet = isAlaskaWallet(url);
  if (!onWallet && !isAlaskaOverview(url)) return { ok: false, reason: 'not-account-page', error: t('请打开 Atmos Rewards 账户总览。') };
  const source = stripNonContent(html);
  const main = htmlElements(source, /^<main\b/i).next().value?.contents || source;
  const { memberSuffix, memberNumber, tier, balance } = readAccount(source, main);
  if (!memberSuffix) {
    return /<input\b[^>]*\btype=["']password["']/i.test(source)
      ? { ok: false, reason: 'login-needed', error: t('Alaska Airlines 要求重新登录。') }
      : { ok: false, reason: 'missing-account-data', error: t('没读到 Atmos Rewards 会员号，请确认账户页已加载。') };
  }
  if (overviewMember && memberSuffix !== overviewMember) {
    return { ok: false, reason: 'member-mismatch', error: t('Alaska Airlines 页面上的会员号与本次抓取的账户不同。') };
  }
  const tierProgress = onWallet ? null : readProgress(main, today);
  const wallet = onWallet ? readWallet(source) : null;
  const walletBalance = wallet?.balance;
  const awards = wallet?.awards;
  const warnings = [];
  if (!onWallet && balance == null) warnings.push(t('没读到 Atmos Rewards 可兑换积分。'));
  if (!onWallet && !tierProgress) warnings.push(t('没读到本资格年度的 Status Points。'));
  if (onWallet && !awards) warnings.push(t('没读到完整的 Alaska Wallet 权益列表，保留上次的数据。'));
  const { origin, pathname } = new URL(url);
  return { ok: true, record: {
    program: ALASKA.id,
    programName: ALASKA.name,
    accountKey: `${ALASKA.id}:${memberSuffix}`,
    account: withMemberNumber({ memberSuffix, tier, status: null }, memberNumber),
    points: { balance: onWallet ? null : balance, lastActivity: null, expiresAt: null, expiresInferred: false },
    ...(tierProgress && { tierProgress }),
    // A 0 gets here only with the Wallet's own empty message or its full list (readWallet): it is the page's word.
    ...(walletBalance != null && { credits: { alaskaWallet: { balance: { amount: walletBalance, currency: 'USD' }, capturedAt,
      ...(walletBalance === 0 && { zeroConfirmed: true }) } } }),
    awards: awards || [],
    sourcePage: awards ? 'awards' : 'overview',
    noAwards: Boolean(awards) && awards.length === 0,
    url: origin + pathname,
    title: onWallet ? 'Wallet' : 'Account Overview',
    capturedAt,
    warnings,
  } };
}

// Atmos Rewards status (Status Points, Dec 31): https://news.alaskaair.com/loyalty/atmos-rewards-2026-expanded-status-earning-bew-partnerships-and-exclusive-perks-announced/
// Discount and companion fares: https://www.alaskaair.com/shared/tips/AboutDiscountCodes.aspx
export const alaska = {
  id: ALASKA.id,
  name: ALASKA.name,
  site: 'alaskaair.com',
  origins: ALASKA.origins,
  openUrl: ALASKA.overviewUrl,
  isSiteUrl: isAlaskaUrl,
  isAccountPage: (url) => isAlaskaOverview(url) || isAlaskaWallet(url),
  pages: [
    { page: 'overview', label: 'Atmos Rewards Account Overview', url: ALASKA.overviewUrl, matches: isAlaskaOverview },
    // Wallet holds both the Wallet balance and the certificates and credits listed.
    { page: 'awards', label: 'Wallet', url: ALASKA.walletUrl, matches: isAlaskaWallet, requiresOverviewMember: true, parts: ['alaskaWallet', 'awards'] },
  ],
  readOptions: alaskaReadOptions,
  signedIn: alaskaSignedIn,
  parse: parseAlaskaPage,
  pointsNeverExpire: true,
  balances: [{ key: 'alaskaWallet', get label() { return t('Wallet 可用余额'); }, get changeLabel() { return t('Wallet 余额'); }, money: true }],
};
