// Air Canada Aeroplan, from the My Aeroplan dashboard (checked November 2026; structure in
// test/fixtures/outlines/aeroplan-*.txt): the points balance, status and this year's Status
// Qualifying Credits (SQC) from Status; the newest points transaction from Activity, which dates
// the points' expiry; the eUpgrade credits and their expiry dates from eUpgrades › Transactions.
// The member number is shown only in the header's account menu, which every read opens.
// Names, booking references and transaction details are never kept.

import { memberNumberOf, memberSuffixOf, withMemberNumber } from './member-suffix.js';
import { addMonths, findDate, todayISO } from './dates.js';
import { htmlElements, htmlToLines, htmlWithinClass, stripNonContent } from './text.js';
import { t } from './i18n.js';
import { pathOn } from './url.js';

const SITE = 'https://www.aircanada.com';
const DASHBOARD = '/aeroplan/member/dashboard';
export const AEROPLAN = {
  id: 'aeroplan',
  name: 'Air Canada Aeroplan',
  overviewUrl: `${SITE}${DASHBOARD}`,
  activityUrl: `${SITE}${DASHBOARD}/activity`,
  eUpgradesUrl: `${SITE}${DASHBOARD}/eupgrades/transactions`,
  origins: [`${SITE}/*`],
  inactivityMonths: 18,
};

export const isAeroplanUrl = (url) => pathOn(url, SITE) != null;

const dashboardPath = (url) => (pathOn(url, SITE) ?? '').replace(/\/$/, '');
export const isAeroplanOverview = (url) => dashboardPath(url) === DASHBOARD;
export const isAeroplanActivity = (url) => dashboardPath(url) === `${DASHBOARD}/activity`;
export const isAeroplanEUpgrades = (url) => dashboardPath(url) === `${DASHBOARD}/eupgrades/transactions`;
export const isAeroplanAccountPage = (url) => isAeroplanOverview(url) || isAeroplanActivity(url) || isAeroplanEUpgrades(url);

// The header's account button, signed in: the member's first name and points ("Sam 12,345 pts").
// Signed out, the site sends the dashboard through "/aeroplan/member/" to its public Aeroplan page,
// whose header has "Join Aeroplan / Sign in" (…-not-logged-in). The address says nothing alone:
// signed in, those pages stay up about 4 seconds before going on to the dashboard, the header not
// yet drawn; it is drawn signed in or signed out, never one then the other (checked November 2026).
const MENU_BUTTON = '.ac-account-menu-logged-in-button';
export const aeroplanSignedIn = { selector: MENU_BUTTON, text: '\\d[\\d,]*\\s*pts\\b', signedOut: '.ac-account-menu-button-not-logged-in' };

// The account menu, opened for the member number and closed after the read.
const MENU = {
  selector: MENU_BUTTON, text: '\\bpts\\b', waitFor: '.ac-account-menu-dialog',
  content: { selector: '.ac-account-menu-dialog-user-info .ac-button-text' }, close: '.ac-account-menu-dialog .ac-dialog-close-button',
};
// eUpgrades › Transactions: the balance's accordion lists the credits by expiry date once opened.
// A member with no credits may have no accordion to open (not checked live).
const CREDITS = {
  selector: '.eupgrade-tab-next-expiring-accordion button.ac-accordion-header-button', text: 'credits? available',
  waitFor: '.eupgrade-tab-next-expiring-accordion button[aria-expanded="true"]', optional: true,
};

export function aeroplanReadOptions(url) {
  const base = { expand: false, signedOut: 'input[type="password"]' };
  // The eUpgrades accordion first: the account menu's panel would cover it.
  if (isAeroplanEUpgrades(url)) return { ...base, ready: { selector: '.eupgrade-tab-credit-balance-number' }, open: [CREDITS, MENU] };
  // The list shows the last 6 months; an empty one has no rows to wait for (its message was not
  // seen live), so such a read waits out the ready time.
  if (isAeroplanActivity(url)) return { ...base, ready: { selector: '.points-transaction-container .date-block' }, open: [MENU] };
  return { ...base, ready: { selector: '.points-info .points-info-amount h2' }, open: [MENU] };
}

export const AEROPLAN_ANCHORS = [
  ['menu', MENU_BUTTON], ['member', MENU.content.selector], ['tier', '.loyalty-info-container h2'], ['balances', '.points-info-amount'],
  ['transactions', '.points-transaction-container .date-block'], ['eupgrades', '.eupgrade-tab-credit-balance-number'],
  ['eupgrade-expiry', '.eupgrade-tab-expiring-credit-item'],
].map(([id, selector]) => ({ id, selector }));

const NUMBER = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)';
const WHOLE = new RegExp(`^${NUMBER}$`);
const count = (text) => (WHOLE.test(text ?? '') ? Number(text.replace(/,/g, '')) : null);
const linesIn = (html, name) => htmlToLines(htmlWithinClass(html ?? '', name) ?? '');
const elementsWithClass = (html, name) => [...htmlElements(html, new RegExp(`\\sclass=["'][^"']*\\b${name}\\b[^"']*["']`, 'i'))];

const TIER = /^aeroplan\s*(?:elite\s*)?(?:®\s*)?(25k|35k|50k|75k|super elite|member)(?:\s+status)?$/i;
const ELITE = /^Aeroplan (?:25K|35K|50K|75K|Super Elite)$/;
export const isAeroplanElite = (tier) => ELITE.test(tier || '');

function tierName(text) {
  const level = String(text || '').replace(/[™®]/g, '').replace(/\s+/g, ' ').trim().match(TIER)?.[1];
  if (!level) return null;
  return /^\d/.test(level) ? `Aeroplan ${level.toUpperCase()}` : `Aeroplan ${level.replace(/\b\w/g, (c) => c.toUpperCase())}`;
}

// The account menu: the member number ("123 456 789"), "Aeroplan 25K valid until:" and the points.
function readMenu(source) {
  const dialog = htmlWithinClass(source, 'ac-account-menu-dialog-body') ?? '';
  const number = linesIn(htmlWithinClass(dialog, 'ac-account-menu-dialog-user-info'), 'ac-button-text')[0]?.replace(/\s+/g, '');
  const member = /^\d{9}$/.test(number || '') ? number : null;
  const rows = elementsWithClass(dialog, 'ac-account-menu-dialog-info-row').map(({ contents }) => htmlToLines(contents));
  const tierRow = rows.find(([label]) => /\bvalid until\s*:?$/i.test(label || ''));
  const pointsRow = rows.find(([label]) => /^aeroplan points\s*:?$/i.test(label || ''));
  return {
    member,
    tier: tierName(tierRow?.[0]?.replace(/\s*valid until\s*:?$/i, '')),
    points: count(pointsRow?.[1]?.match(new RegExp(`^(${NUMBER})\\s*pts$`, 'i'))?.[1]),
  };
}

// The Status banner: "Aeroplan 25K / through Dec 31, 2026", then "0 pts" and "0 SQC".
function readBanner(main) {
  const [tierLine] = linesIn(main, 'loyalty-info-container');
  const amounts = Object.fromEntries(elementsWithClass(main, 'points-info-amount').map(({ contents }) => {
    const [value, unit] = htmlToLines(contents);
    return [String(unit || '').toLowerCase(), count(value)];
  }));
  return { tier: tierName(tierLine), points: amounts.pts ?? null, sqc: amounts.sqc ?? null };
}

// The newest transaction on Activity (the last 6 months): any earning, redeeming or transfer keeps
// the points 18 months. Each row's date is "Nov" / "17" / "2026".
function lastActivity(main) {
  const dates = elementsWithClass(main, 'date-block').map(({ contents }) => findDate(htmlToLines(contents).join(' '))).filter(Boolean);
  return { last: dates.sort().at(-1) ?? null };
}

// The eUpgrade credits as the card's passes, one entry per expiry date, like United Club passes:
// "5 credits available", and once the accordion is open one row per batch: "5 credits", "Expires",
// "Jan 5, 2027" (every batch is listed, not only those expiring soon: checked November 2026). Null
// when the batches do not add up to the count (the list did not open, or only part of it showed):
// the batches last read are kept.
function readEUpgrades(main, capturedAt) {
  const available = count(linesIn(main, 'eupgrade-tab-credit-balance-number')[0]);
  if (available === 0) return { entries: [], capturedAt };
  const list = htmlWithinClass(main, 'eupgrade-tab-expiring-credits-list');
  if (available == null || list == null) return null;
  const totals = new Map();
  for (const { contents } of elementsWithClass(list, 'eupgrade-tab-expiring-credit-item')) {
    const quantity = count(linesIn(contents, 'eupgrade-tab-expiring-credit-amount').join(' ').match(new RegExp(`^(${NUMBER})\\s+credits?$`, 'i'))?.[1]);
    const expiresAt = findDate(linesIn(contents, 'eupgrade-tab-expiring-credit-expiry').join(' '));
    if (!quantity || !expiresAt) return null;
    totals.set(expiresAt, (totals.get(expiresAt) || 0) + quantity);
  }
  if ([...totals.values()].reduce((sum, n) => sum + n, 0) !== available) return null;
  const entries = [...totals].map(([expiresAt, quantity]) => ({
    id: `aeroplan-eupgrade|${expiresAt}`, type: 'aeroplan-eupgrade', label: 'eUpgrade', expiresAt, quantity,
  }));
  return { entries, capturedAt };
}

export function parseAeroplanPage({ html, url, capturedAt = new Date().toISOString(), today = todayISO(), overviewMember }) {
  const onActivity = isAeroplanActivity(url);
  const onEUpgrades = isAeroplanEUpgrades(url);
  if (!isAeroplanAccountPage(url)) return { ok: false, reason: 'not-account-page', error: t('请打开 My Aeroplan 页面。') };
  const source = stripNonContent(html);
  const main = htmlElements(source, /^<main\b/i).next().value?.contents || source;
  const menu = readMenu(source);
  if (!menu.member) {
    return /<input\b[^>]*\btype=["']password["']/i.test(source)
      ? { ok: false, reason: 'login-needed', error: t('Air Canada 要求重新登录。') }
      : { ok: false, reason: 'missing-account-data', error: t('没读到 Aeroplan 会员号，请确认账户菜单能打开。') };
  }
  const memberSuffix = memberSuffixOf(menu.member);
  if (overviewMember && memberSuffix !== overviewMember) {
    return { ok: false, reason: 'member-mismatch', error: t('Air Canada 页面上的 Aeroplan 会员号与本次抓取的账户不同。') };
  }
  const onOverview = !onActivity && !onEUpgrades;
  const banner = onOverview ? readBanner(main) : {};
  const tier = banner.tier || menu.tier;
  const balance = onOverview ? banner.points ?? menu.points : menu.points;
  const activity = onActivity ? lastActivity(main) : null;
  const eUpgrades = onEUpgrades ? readEUpgrades(main, capturedAt) : null;
  const warnings = [];
  if (onOverview && balance == null) warnings.push(t('没读到 Aeroplan 积分余额。'));
  if (onOverview && banner.sqc == null) warnings.push(t('没读到今年的 SQC。'));
  if (onActivity && !activity.last) warnings.push(t('Aeroplan 最近 6 个月没有积分记录，推算不了积分过期日。'));
  if (onEUpgrades && !eUpgrades) warnings.push(t('没读到完整的 eUpgrade 升舱券列表，保留上次的数据。'));
  const last = activity?.last ?? null;
  const { origin, pathname } = new URL(url);
  return { ok: true, record: {
    program: AEROPLAN.id,
    programName: AEROPLAN.name,
    accountKey: `${AEROPLAN.id}:${memberSuffix}`,
    account: withMemberNumber({ memberSuffix, tier, status: null }, memberNumberOf(menu.member)),
    points: {
      balance,
      lastActivity: last,
      expiresAt: last ? addMonths(last, AEROPLAN.inactivityMonths) : null,
      expiresInferred: Boolean(last),
    },
    ...(banner.sqc != null && { tierProgress: { year: Number(today.slice(0, 4)), sqc: banner.sqc } }),
    ...(eUpgrades && { credits: { eUpgrades } }),
    awards: [],
    sourcePage: onActivity ? 'activity' : onEUpgrades ? 'other' : 'overview',
    noAwards: false,
    url: origin + pathname,
    title: onActivity ? 'Activity' : onEUpgrades ? 'eUpgrades' : 'Status',
    capturedAt,
    warnings,
  } };
}

// Points expire after 18 months without earning, redeeming, donating, transferring or converting,
// except for Aeroplan Elite members and primary Aeroplan credit cardholders (TD, CIBC, Amex):
// https://www.aircanada.com/ca/en/aco/home/aeroplan/your-aeroplan/inactivity-policy.html
// Status (SQC, calendar year; Super Elite 125,000): https://www.aircanada.com/elite2026
// eUpgrade credits: https://www.aircanada.com/ca/en/aco/home/aeroplan/status/eupgrades.html
export const aeroplan = {
  id: AEROPLAN.id,
  name: AEROPLAN.name,
  site: 'aircanada.com',
  origins: AEROPLAN.origins,
  openUrl: AEROPLAN.overviewUrl,
  isSiteUrl: isAeroplanUrl,
  isAccountPage: isAeroplanAccountPage,
  pages: [
    { page: 'overview', label: 'My Aeroplan', url: AEROPLAN.overviewUrl, matches: isAeroplanOverview },
    // Activity dates the points' expiry, which an Elite member's points don't have.
    { page: 'activity', label: 'Activity', url: AEROPLAN.activityUrl, matches: isAeroplanActivity, requiresOverviewMember: true,
      parts: ['points'], shouldVisit: (record) => !isAeroplanElite(record?.account?.tier) },
    // The eUpgrade credits are the card's list (credits.eUpgrades: passes by expiry date, no balance of their own).
    { page: 'eupgrades', label: 'eUpgrades', url: AEROPLAN.eUpgradesUrl, matches: isAeroplanEUpgrades, requiresOverviewMember: true,
      parts: ['awards'] },
  ],
  readOptions: aeroplanReadOptions,
  signedIn: aeroplanSignedIn,
  anchors: AEROPLAN_ANCHORS,
  parse: parseAeroplanPage,
  tracksAwards: false,
  pointsNeverExpire: isAeroplanElite,
  get pointsNeverExpireLabel() { return t('精英会籍期间不过期'); },
  inferredNote: (date) => t('最近一次积分活动 {date} + 18 个月。持有 Aeroplan 联名信用卡（主卡）的会员积分不过期。', { date }),
  get inactivityRule() { return t('连续 18 个月没有赚分、用分或转分，积分才会过期'); },
  get pointsNote() { return t('Aeroplan 不显示积分过期日：连续 18 个月没有积分活动才清零，精英会员和联名卡主卡持卡人不过期。点卡片上的刷新图标会按 Activity 里最近的记录推算。'); },
};
