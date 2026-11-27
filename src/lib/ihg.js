// IHG One Rewards account management. The signed-in pages share the member header.
// Free Nights also has a legacy layout with indexed certificate fields. A certificate that shows both a
// book-by and a stay-by date is reminded by the earlier one; both windows are in its details (hover).
// Tier progress (qualifying nights and points) is on Earning Summary: Silver counts nights only, Gold
// and up nights or points.
import { compatibleMemberSuffix, numericMemberNumber, numericMemberSuffix, preferMemberSuffix, withMemberNumber } from './member-suffix.js';
import { finalizeAwards } from './awards.js';
import { addMonths, findDate, todayISO } from './dates.js';
import { htmlElements, htmlToLines, htmlWithinClass, stripNonContent } from './text.js';
import { t } from './i18n.js';
import { onDomain, urlOf } from './url.js';

const ACCOUNT = 'https://www.ihg.com/rewardsclub/us/en/account-mgmt';
export const IHG = {
  id: 'ihg',
  name: 'IHG One Rewards',
  overviewUrl: `${ACCOUNT}/home`,
  walletUrl: `${ACCOUNT}/wallet`,
  freeNightsUrl: `${ACCOUNT}/freenights`,
  activityUrl: `${ACCOUNT}/activity`,
  progressUrl: `${ACCOUNT}/earningsummary`,
  origins: ['https://*.ihg.com/*'],
};

export const isIhgUrl = (url) => onDomain(url, 'ihg.com');

const accountPage = (url) => isIhgUrl(url)
  ? /^\/rewardsclub\/[a-z]{2}\/[a-z]{2}\/account-mgmt\/(home|wallet|freenights|activity|earningsummary)\/?$/i.exec(urlOf(url).pathname)?.[1].toLowerCase()
  : null;
export const isIhgOverviewPage = (url) => accountPage(url) === 'home';
export const isIhgAwardsPage = (url) => ['wallet', 'freenights'].includes(accountPage(url));
export const isIhgActivityPage = (url) => accountPage(url) === 'activity';
export const isIhgProgressPage = (url) => accountPage(url) === 'earningsummary';

const NUMBER = '(?:\\d{1,3}(?:[, ]\\d{3})+|\\d+)';
const TIER = '(club|(?:silver|gold|platinum|diamond) elite)';
const TIER_TEXT = new RegExp(`^${TIER}(?: member)?$`, 'i');
const MEMBER = /^(?:ihg (?:one rewards )?)?(?:member(?:ship)?\s*(?:#|number)|one rewards\s*(?:#|number))\s*:?\s*/i;
const EMPTY_WALLET = /\b(?:you (?:don['’]t|do not) (?:currently )?have any (?:available )?(?:free nights?|rewards)|no (?:available |active )?(?:free nights?|rewards) (?:available|yet|at this time)|you have 0 free night(?:s|\(s\))? available)\b/i;
const EMPTY_FREE_NIGHTS = /^if you earn free nights, you['’]ll find them here\.?$/i;
const OLD_COUNT = '[data-testid="availableFreeNightsValueSID"]';
const QUALIFYING_NIGHTS = 'memberStatusSummaryQualifyingNightsSID';
const QUALIFYING_POINTS = 'memberStatusSummaryQualifyingPointsSID';

export const ihgSignedIn = {
  selector: '[aria-label="Page header" i], a[href*="/account-mgmt/home"]',
  text: '^\\s*account home\\s*$|\\bmember\\s*#\\s*\\d',
};

export function ihgReadOptions(url) {
  const options = { expand: false, signedOut: 'input[type="password"]' };
  if (isIhgAwardsPage(url)) return {
    ...options,
    ready: { selector: `[data-testid^="freeNightOfferName"], ${OLD_COUNT}:not(:empty), [data-testid="bookingNullStateTitleSID"]`, text: EMPTY_WALLET.source },
  };
  if (isIhgActivityPage(url)) return {
    ...options,
    ready: { selector: 'tr[data-testid^="activityComponentSID"]', text: 'no (?:recent |account )?activity|you have no transactions' },
  };
  if (isIhgProgressPage(url)) return {
    ...options,
    ready: { selector: `[data-testid="${QUALIFYING_NIGHTS}"], [data-testid="${QUALIFYING_POINTS}"]`,
      selectorText: `^status qualifying (?:nights|points)\\s*${NUMBER}$` },
  };
  return { ...options, ready: { text: `\\byour points\\s*${NUMBER}\\b|\\bmember\\s*#\\s*\\d` } };
}

export const isIhgElite = (tier) => /^(?:silver|gold|platinum|diamond) elite$/i.test(tier || '');

const namedTier = (value) => /^club$/i.test(value) ? 'Club Member' : value.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const wholeNumber = (value) => new RegExp(`^${NUMBER}$`).test(value || '') ? Number(value.replace(/[, ]/g, '')) : null;
const textOf = (html) => htmlToLines(html).join(' ');

function memberHeader(source) {
  const header = htmlElements(source, /\saria-label=["']page header["']/i).next().value?.contents;
  const lines = htmlToLines(header || source);
  let memberSuffix = null;
  let memberNumber = null;
  let tier = null;
  let balance = null;
  for (const [i, line] of lines.entries()) {
    if (!memberSuffix && MEMBER.test(line)) {
      const value = line.replace(MEMBER, '') || lines[i + 1];
      memberSuffix = numericMemberSuffix(value);
      memberNumber = numericMemberNumber(value);
      if (memberSuffix) {
        const badge = lines.slice(Math.max(i - 3, 0), i).findLast((text) => TIER_TEXT.test(text))?.match(TIER_TEXT);
        if (badge) tier = namedTier(badge[1]);
      }
    }
    const points = line.match(/^your points\s*:?\s*(.*)$/i);
    if (balance == null && points) balance = wholeNumber(points[1] || lines[i + 1]);
  }
  // The older Free Nights page combines the tier and number in a single badge.
  if (!memberSuffix) {
    const legacy = new RegExp(`^${TIER}(?: member)?\\s+(\\d{6,14})$`, 'i');
    const badge = textOf(htmlWithinClass(source, 't1-t5-body')).match(legacy) || lines.map((line) => line.match(legacy)).find(Boolean);
    if (badge) {
      tier = namedTier(badge[1]);
      memberSuffix = numericMemberSuffix(badge[2]);
      memberNumber = numericMemberNumber(badge[2]);
    }
  }
  return { memberSuffix, memberNumber, tier, balance: balance ?? wholeNumber(textOf(htmlWithinClass(source, 'user-points')).replace(/\s+points$/i, '')) };
}

function shownDate(lines, label) {
  const index = lines.findIndex((line) => label.test(line));
  if (index < 0) return null;
  return findDate(lines[index].replace(label, '').trim() || lines[index + 1]);
}

function progressFromSummary(source, today) {
  const measure = (id, unit) => {
    const field = htmlElements(source, new RegExp(`\\sdata-testid=["']${id}["']`, 'i')).next().value;
    return wholeNumber(textOf(field?.contents).replace(new RegExp(`^status qualifying ${unit}\\s*:?\\s*`, 'i'), ''));
  };
  const nights = measure(QUALIFYING_NIGHTS, 'nights');
  const qualifyingPoints = measure(QUALIFYING_POINTS, 'points');
  if (nights == null && qualifyingPoints == null) return null;
  return { year: Number(today.slice(0, 4)), ...(nights != null && { nights }), ...(qualifyingPoints != null && { qualifyingPoints }) };
}

function latestActivity(source, lines, today) {
  const shown = shownDate(lines, /^(?:(?:last|most recent) (?:earn or redeem|qualifying points|points) (?:activity|transaction)(?: date| was| on)?)\s*:?\s*/i);
  if (shown && shown <= today) return shown;

  let latest = null;
  const points = new RegExp(`^[+−-]?\\s*(${NUMBER})\\s+points?$`, 'i');
  for (const row of htmlElements(source, /\sdata-testid=["']activityComponentSID[^"']*["']/i)) {
    const amount = htmlElements(row.contents, /\sdata-testid=["']amountActivitySID[^"']*["']/i).next().value;
    const value = textOf(amount?.contents).match(points)?.[1];
    if (!wholeNumber(value) || /\b(?:expired|expiry|expiration|refund|reversal|free night certificate)\b/i.test(textOf(row.contents))) continue;
    const posted = htmlElements(row.contents, /\sdata-testid=["']dateActivitySID[^"']*["']/i).next().value;
    const date = findDate(textOf(posted?.contents));
    if (date && date <= today && (!latest || date > latest)) latest = date;
  }
  return latest;
}

const LEGACY_FIELDS = /\sdata-testid=["'](freeNightOfferName|freeNightTitleValue|bookingStartDate|bookingEndDate|stayStartDate|stayEndDate)(?:_XSVP_)?(?:SID)?(?:\[(\d+)\]|(\d+))["']/i;

function freeNightEntry({ label, bookFrom, bookBy, stayFrom, stayBy }) {
  const expiresAt = [bookBy, stayBy].filter(Boolean).sort()[0] ?? null;
  const window = (from, to) => (from ? t('{from} 至 {to}', { from, to }) : to);
  const details = [bookBy && t('预订窗口 {window}', { window: window(bookFrom, bookBy) }),
    stayBy && t('住宿窗口 {window}', { window: window(stayFrom, stayBy) })].filter(Boolean);
  return { label, expiresAt, expiresText: expiresAt, details,
    deadlineLabel: bookBy && (!stayBy || bookBy < stayBy) ? '预订截止' : stayBy ? '住宿截止' : null };
}

function freeNightRewards(source) {
  // The wallet has other sections for in-stay or partner rewards. Only the booking section
  // can explicitly confirm an empty Free Nights list here.
  const booking = htmlElements(source, /\sdata-testid=["']bookingWrapperWalletBodySID["']/i).next().value;
  const empty = booking && htmlElements(booking.contents, /\sdata-testid=["']bookingNullStateTitleSID["']/i).next().value;
  if (empty && EMPTY_FREE_NIGHTS.test(textOf(empty.contents))) return [];

  const countElement = htmlElements(source, /\sdata-testid=["']availableFreeNightsValueSID["']/i).next().value;
  const total = wholeNumber(textOf(countElement?.contents));
  const byId = new Map();
  for (const element of htmlElements(source, LEGACY_FIELDS)) {
    const [, name, bracketedId, numericId] = element.html.match(LEGACY_FIELDS);
    const id = bracketedId ?? numericId;
    const field = name.toLowerCase();
    const fields = byId.get(id) || {};
    const value = textOf(element.contents);
    if (fields[field] != null && fields[field] !== value) return null;
    fields[field] = value;
    byId.set(id, fields);
  }

  const rewards = [];
  for (const fields of byId.values()) {
    const count = wholeNumber(fields.freenighttitlevalue) ?? 1;
    if (count === 0) continue;
    const label = fields.freenightoffername;
    if (!label || count > 100) return null;
    const award = freeNightEntry({ label, bookFrom: findDate(fields.bookingstartdate), bookBy: findDate(fields.bookingenddate),
      stayFrom: findDate(fields.staystartdate), stayBy: findDate(fields.stayenddate) });
    for (let i = 0; i < count; i += 1) rewards.push(award);
  }
  if (total != null) return total === rewards.length ? rewards : null;
  return rewards.length || htmlToLines(booking?.contents || source).some((line) => EMPTY_WALLET.test(line)) ? rewards : null;
}

export function parseIhgPage({ html, url, today = todayISO(), capturedAt = new Date().toISOString(), overviewMember, overviewTier }) {
  const page = accountPage(url);
  if (!page) return { ok: false, reason: 'not-account-page', error: t('请打开 IHG 的 My Account。') };
  const source = stripNonContent(html);
  const lines = htmlToLines(source);
  const header = memberHeader(source);
  // The modern wallet does not repeat the member number. The background visits it in the
  // same tab right after My Account and supplies the member from that signed-in page.
  const signedIn = [...htmlElements(source, /^<(?:a|button)\b/i)].some((element) => /^sign out$/i.test(textOf(element.contents)));
  const observedMember = header.memberSuffix || (page !== 'home' && signedIn ? overviewMember : null);
  if (!observedMember) {
    return /<input\b[^>]*\btype=["']password["']/i.test(source)
      ? { ok: false, reason: 'login-needed', error: t('IHG 要求重新登录。') }
      : { ok: false, reason: 'missing-account-data', error: t('没读到 IHG 会员号，请确认账户页已加载。') };
  }
  if (overviewMember && !compatibleMemberSuffix(overviewMember, observedMember)) {
    return { ok: false, reason: 'member-mismatch', error: t('IHG 页面上的会员号与总览不同，已跳过。') };
  }
  const memberSuffix = preferMemberSuffix(observedMember, overviewMember);
  const tier = header.tier || (overviewMember ? overviewTier ?? null : null);

  const onAwards = isIhgAwardsPage(url);
  const awards = onAwards ? freeNightRewards(source) : null;
  const tierProgress = page === 'earningsummary' ? progressFromSummary(source, today) : null;
  const shownExpiry = tier === 'Club Member' ? shownDate(lines, /^(?:points? (?:expiry|expiration)(?: date)?|(?:your )?points (?:will )?expires?(?: on)?)\s*:?\s*/i) : null;
  const lastActivity = page === 'activity' && tier === 'Club Member' ? latestActivity(source, lines, today) : null;
  const inferredExpiry = !shownExpiry && lastActivity ? addMonths(lastActivity, 12) : null;
  const warnings = [];
  if (page === 'home' && header.balance == null) warnings.push(t('没读到 IHG 积分余额。'));
  if (page === 'home' && !tier) warnings.push(t('没读到 IHG 会籍。'));
  if (onAwards && !awards) warnings.push(t('没读到完整的 IHG 免房券列表，保留上次的券。'));
  if (awards?.some((award) => !award.expiresAt)) warnings.push(t('有 IHG 免房券未显示截止日。'));
  if (page === 'earningsummary' && !tierProgress) warnings.push(t('Earning Summary 没读到 IHG 会籍进度。'));
  if (page === 'activity' && !lastActivity && !shownExpiry) warnings.push(t('没找到可用于推算有效期的 IHG 积分交易。'));

  const { origin, pathname } = new URL(url);
  return { ok: true, record: {
    program: IHG.id,
    programName: IHG.name,
    accountKey: `${IHG.id}:${memberSuffix}`,
    account: withMemberNumber({ memberSuffix, tier, status: null }, header.memberNumber),
    points: { balance: header.balance, expiresAt: shownExpiry || inferredExpiry, expiresInferred: Boolean(inferredExpiry), lastActivity },
    ...(tierProgress && { tierProgress }),
    awards: finalizeAwards(awards || []),
    sourcePage: awards ? 'awards' : page === 'activity' ? 'activity' : 'overview',
    noAwards: Boolean(awards) && !awards.length,
    url: `${origin}${pathname}`,
    title: 'IHG Account Management',
    capturedAt,
    warnings,
  } };
}

// Points: never expire while elite; a Club member's after 12 months without earning or redeeming
// (a credit card free night is not activity). https://www.ihg.com/content/us/en/customer-care/member-tc
export const ihg = {
  id: IHG.id,
  name: IHG.name,
  site: 'ihg.com',
  origins: IHG.origins,
  openUrl: IHG.overviewUrl,
  isSiteUrl: isIhgUrl,
  isAccountPage: (url) => isIhgOverviewPage(url) || isIhgAwardsPage(url) || isIhgActivityPage(url) || isIhgProgressPage(url),
  pages: [
    { page: 'overview', label: 'Overview', url: IHG.overviewUrl, matches: isIhgOverviewPage },
    { page: 'awards', label: 'Free Nights', url: IHG.freeNightsUrl, matches: isIhgAwardsPage, requiresOverviewMember: true, parts: ['awards'] },
    { page: 'progress', label: 'Earning Summary', url: IHG.progressUrl, matches: isIhgProgressPage, requiresOverviewMember: true,
      parts: ['progress'] },
    { page: 'activity', label: 'Account Activity', url: IHG.activityUrl, matches: isIhgActivityPage, requiresOverviewMember: true,
      parts: ['points'], shouldVisit: (record) => record?.account?.tier === 'Club Member' && !record.points?.expiresAt },
  ],
  readOptions: ihgReadOptions,
  signedIn: ihgSignedIn,
  parse: parseIhgPage,
  pointsNeverExpire: isIhgElite,
  get pointsNeverExpireLabel() { return t('精英会籍期间不过期'); },
  inferredNote: (date) => t('Club 会员最近一次赚分或兑分 {date} + 12 个月。使用信用卡免房券不计入。', { date }),
  get inactivityRule() { return t('Club 会员连续 12 个月没有赚分或兑分，积分才会过期'); },
  get pointsNote() { return t('Club 会员连续 12 个月没有赚分或兑分，积分才会过期。精英会员在保有精英会籍期间积分不过期。'); },
};
