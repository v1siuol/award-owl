// Cathay (Asia Miles), from Membership summary (checked November 2026; structure in
// test/fixtures/outlines/cathay-summary-2026-11.txt): the membership number, status, Asia Miles
// balance, Status Points and the date they reset. The site shows no miles expiry date: miles stay
// active while the member earns or uses some at least once every 18 months.
// Not read, as an account with no transactions or rewards shows no rows to check them against:
// Latest transactions (the last activity, which would date the miles' expiry) and My rewards (lounge
// and upgrade passes). Names are never kept.

import { memberNumberOf, memberSuffixOf, withMemberNumber } from './member-suffix.js';
import { findDate, todayISO } from './dates.js';
import { htmlElements, htmlToLines, stripNonContent } from './text.js';
import { t } from './i18n.js';
import { pathOn } from './url.js';

const SITE = 'https://www.cathaypacific.com';
const SUMMARY = '/membership/my-account/miles-and-points/membership-summary.html';
export const CATHAY = {
  id: 'cathay',
  name: 'Cathay Asia Miles',
  summaryUrl: `${SITE}/cx/en_US${SUMMARY}`,
  origins: [`${SITE}/*`],
};

export const isCathayUrl = (url) => pathOn(url, SITE) != null;

// Any English edition (/cx/en_US/, /cx/en_HK/…): the parser reads the English page's words.
export const isCathaySummary = (url) => new RegExp(`^/cx/en_[A-Z]{2}${SUMMARY.replace(/\./g, '\\.')}$`).test(pathOn(url, SITE) ?? '');

// The header's account panel, on every page: the membership number, kept in the page (hidden until
// the menu opens) once signed in. Its "Sign in / up" link is there signed in too, so it says nothing.
// Signed out, an account page goes to /cx/en_US/sign-in.html.
export const cathaySignedIn = { selector: '.headerLg__profileContainer .profileBox.sensitive-data', text: '^\\d{8,12}$' };

const SUMMARY_BOX = '#account-summary';
export function cathayReadOptions() {
  return {
    expand: false, signedOut: 'input[type="password"]',
    ready: { selector: `${SUMMARY_BOX}:has(.mpo_membership-box-value):has(.mpo_miles-details-cur-points b):has(.mpo_points-details-status-points b)` },
  };
}

export const CATHAY_ANCHORS = [
  ['summary', SUMMARY_BOX], ['member', '.mpo_membership-box-value'], ['status', '.mpo_membership-status'],
  ['miles', '.mpo_miles-details-cur-points'], ['status-points', '.mpo_points-details-status-points'],
  ['status-points-expiry', '.mpo_points-details-period-time'],
].map(([id, selector]) => ({ id, selector }));

const NUMBER = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)';
const WHOLE = new RegExp(`^${NUMBER}$`);
const count = (text) => (WHOLE.test(text ?? '') ? Number(text.replace(/,/g, '')) : null);
// The elements whose class list has `name` itself ("mpo_membership-box", not "mpo_membership-box-value").
const withClass = (html, name) => [...htmlElements(html, new RegExp(`\\sclass=["'](?:[^"']*\\s)?${name}(?:\\s[^"']*)?["']`, 'i'))];
const linesOf = (html, name) => htmlToLines(withClass(html, name)[0]?.contents ?? '');

// From 2027 the levels are Green, Silver, Gold, Diamond and Diamond Exec ("Green member").
const TIER = /^(green|silver|gold|diamond(?: exec)?)(?: member)?(?: status)?$/i;
function tierName(text) {
  const level = String(text || '').replace(/\s+/g, ' ').trim().match(TIER)?.[1];
  return level ? `Cathay ${level.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())}` : null;
}

export function parseCathayPage({ html, url, capturedAt = new Date().toISOString(), today = todayISO() }) {
  if (!isCathaySummary(url)) return { ok: false, reason: 'not-account-page', error: t('请打开国泰的 Membership summary 页面。') };
  const source = stripNonContent(html);
  const summary = htmlElements(source, /\sid=["']account-summary["']/i).next().value?.contents ?? '';
  // The number's box is the one whose value is a number; the status box has its own class.
  const number = withClass(summary, 'mpo_membership-box-value').map(({ contents }) => htmlToLines(contents).join(' ')).find((text) => /^\d{8,12}$/.test(text));
  if (!number) {
    return /<input\b[^>]*\btype=["']password["']/i.test(source)
      ? { ok: false, reason: 'login-needed', error: t('国泰要求重新登录。') }
      : { ok: false, reason: 'missing-account-data', error: t('没读到国泰会员号。') };
  }
  const memberSuffix = memberSuffixOf(number);
  const tier = tierName(linesOf(summary, 'mpo_membership-status')[0]);
  const balance = count(linesOf(summary, 'mpo_miles-details-cur-points')[0]);
  const statusPoints = count(linesOf(summary, 'mpo_points-details-status-points')[0]);
  // "Your Status Points will expire on 31 Dec 2026": the end of the membership year (from 2027 the
  // calendar year), when they go back to zero.
  const resetsOn = findDate(linesOf(summary, 'mpo_points-details-period-time').join(' '));
  const warnings = [];
  if (!tier) warnings.push(t('没读到国泰会籍等级。'));
  if (balance == null) warnings.push(t('没读到 Asia Miles 里程余额。'));
  if (statusPoints == null) warnings.push(t('没读到 Status Points。'));
  const { origin, pathname } = new URL(url);
  return { ok: true, record: {
    program: CATHAY.id,
    programName: CATHAY.name,
    accountKey: `${CATHAY.id}:${memberSuffix}`,
    account: withMemberNumber({ memberSuffix, tier, status: null }, memberNumberOf(number)),
    points: { balance, lastActivity: null, expiresAt: null, expiresInferred: false },
    ...(statusPoints != null && { tierProgress: {
      year: Number((resetsOn ?? today).slice(0, 4)), statusPoints, ...(resetsOn && { deadline: resetsOn }),
    } }),
    awards: [],
    sourcePage: 'overview',
    noAwards: false,
    url: origin + pathname,
    title: 'Membership summary',
    capturedAt,
    warnings,
  } };
}

// Asia Miles stay active while the member earns or uses miles at least once every 18 months; the
// site shows no expiry date: https://www.cathaypacific.com/cx/en_US/membership/my-account/miles-and-points/membership-summary.html
// Status (Status Points, calendar year from 2027; Diamond Exec 2,400):
// https://www.cathaypacific.com/cx/en_US/membership/programme-update/programme-transition-2026.html
export const cathay = {
  id: CATHAY.id,
  name: CATHAY.name,
  site: 'cathaypacific.com',
  origins: CATHAY.origins,
  openUrl: CATHAY.summaryUrl,
  isSiteUrl: isCathayUrl,
  isAccountPage: isCathaySummary,
  pages: [{ page: 'overview', label: 'Membership summary', url: CATHAY.summaryUrl, matches: isCathaySummary }],
  readOptions: cathayReadOptions,
  signedIn: cathaySignedIn,
  anchors: CATHAY_ANCHORS,
  parse: parseCathayPage,
  tracksAwards: false,
  balanceWord: '里程', // as written in Chinese, for what the popup translates itself
  get balanceLabel() { return t(this.balanceWord); },
  get inactivityRule() { return t('连续 18 个月没有赚里程或用里程，里程才会过期'); },
  get pointsNote() { return t('国泰不显示 Asia Miles 过期日：只要每 18 个月内赚过或用过一次里程，里程就一直有效。'); },
};
