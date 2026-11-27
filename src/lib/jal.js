// JAL Mileage Bank, from two pages (checked November 2026; structure in
// test/fixtures/outlines/jal-*.txt):
// - Mileage Statement (www121.jal.co.jp, the Americas' JmbWeb/AR): the balance, and the miles that
//   expire at the end of each month for the next three years (a hidden form the page's "Mileage
//   Balance Details by Expiration Date" link posts: expMlg / expMlgDate, in the same order). The
//   earliest month with miles is the points' expiry, with how many expire then.
// - Mileage (www.jal.co.jp/en-us/mileage.html), drawn by the page's scripts once signed in: the
//   FLY ON status ("-" for none) and this calendar year's FLY ON Points.
// Neither page shows the JMB number (only the member's name, which is never kept), so the account
// is the program's one account (jal:default).
// Opened by its address, Mileage Statement goes through JAL's sign-in host (jallogin.jal.co.jp)
// and back with a one-time code; signed out, it stays there on the sign-in page.
// Not read: Life Status Points and the JGC star grade, and FLY ON's flight counts.

import { todayISO } from './dates.js';
import { htmlElements, htmlToLines, htmlWithinClass, stripNonContent } from './text.js';
import { t } from './i18n.js';
import { urlOf } from './url.js';

const SITE = 'https://www.jal.co.jp';
const MEMBER_SITE = 'https://www121.jal.co.jp';
const LOGIN_SITE = 'https://jallogin.jal.co.jp';
export const JAL = {
  id: 'jal',
  name: 'JAL Mileage Bank',
  mileageUrl: `${SITE}/en-us/mileage.html`,
  statementUrl: `${MEMBER_SITE}/JmbWeb/AR/CnfMlg_en.do`,
  origins: [`${SITE}/*`, `${MEMBER_SITE}/*`, `${LOGIN_SITE}/*`],
  // Reads happen on the first two; the sign-in host is only passed through.
  visitOrigins: [`${SITE}/*`, `${MEMBER_SITE}/*`],
};

export const isJalUrl = (url) => [SITE, MEMBER_SITE, LOGIN_SITE].includes(urlOf(url)?.origin);
// Any English edition of Mileage (/en-us/, /en-jp/…): the status is read in English.
export const isJalMileage = (url) => urlOf(url)?.origin === SITE && /^\/en-[a-z]{2}\/mileage\.html$/.test(urlOf(url).pathname);
export const isJalStatement = (url) => urlOf(url)?.origin === MEMBER_SITE && /^\/JmbWeb\/[A-Z]{2}\/CnfMlg_en\.do$/.test(urlOf(url).pathname);
export const isJalAccountPage = (url) => isJalMileage(url) || isJalStatement(url);
// The sign-in host Mileage Statement passes through on its way, signed in (page.via).
export const isJalSignInHop = (url) => urlOf(url)?.origin === LOGIN_SITE;

// Signed in, Mileage's dashboard shows the miles (its scripts add it only then) and Mileage
// Statement its balance; signed out, Mileage Statement goes to the sign-in page.
const DASHBOARD_MILES = '.p-dashboard [id$="_mileBalance"]';
const STATEMENT_MILES = '.balancemile em.inPara';
export const jalSignedIn = { selector: `${DASHBOARD_MILES}, ${STATEMENT_MILES}`, text: '^\\d[\\d,]*$' };

export function jalReadOptions(url) {
  const base = { expand: false, signedOut: 'input[type="password"]' };
  if (isJalStatement(url)) return { ...base, ready: { selector: STATEMENT_MILES } };
  return { ...base, ready: { selector: DASHBOARD_MILES, selectorText: '^\\s*\\d[\\d,]*\\s*$' } };
}

export const JAL_ANCHORS = [
  ['dashboard-miles', DASHBOARD_MILES], ['flyon-status', '#JS_fopCurrentJmbStatusText'], ['flyon-points', '#JS_fopFlyonPoint'],
  ['flyon-year', '#JS_fopTermDate'], ['statement-miles', STATEMENT_MILES], ['expiry-table', '.termmile'],
  ['expiry-miles', 'form[name="mlgDetails"] input[name="expMlg"]'], ['expiry-dates', 'form[name="mlgDetails"] input[name="expMlgDate"]'],
].map(([id, selector]) => ({ id, selector }));

const NUMBER = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)';
const WHOLE = new RegExp(`^${NUMBER}$`);
const count = (text) => (WHOLE.test(text ?? '') ? Number(text.replace(/,/g, '')) : null);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The text of the element whose id is `id`, or ends in `_${suffix}` (the dashboard numbers its ids:
// "JS_123_mileBalance").
const textOfId = (html, id) => htmlToLines(htmlElements(html, new RegExp(`\\sid=["']${id}["']`, 'i')).next().value?.contents ?? '').join(' ');
const byId = (html, id) => textOfId(html, escape(id));
const byIdSuffix = (html, suffix) => textOfId(html, `[^"']*_${escape(suffix)}`);
const attribute = (tag, name) => tag.match(new RegExp(`\\s${name}=["']([^"']*)["']`, 'i'))?.[1] ?? null;
const hasPassword = (html) => /<input\b[^>]*\btype=["']password["']/i.test(html);

// FLY ON status: "-" for none, else "JMB Crystal", "JGC Sapphire", "JGC Premier", "JMB Diamond"…
// (the site writes them in capitals elsewhere: "JMB/JGC CRYSTAL"). The base membership is "JMB".
const STATUS = /^(JMB|JGC)\s+(crystal|sapphire|premier|diamond)(?:\s+(?:member|status))?$/i;
function tierName(text) {
  const shown = String(text || '').replace(/\s+/g, ' ').trim();
  if (/^[-–—]?$/.test(shown)) return shown ? 'JMB' : null;
  const [, program, level] = shown.match(STATUS) ?? [];
  return program ? `${program.toUpperCase()} ${level[0].toUpperCase()}${level.slice(1).toLowerCase()}` : null;
}

// Mileage: the FLY ON status and this year's FLY ON Points ("Total accrued January-December 2026").
function parseMileage(source, today) {
  const balance = count(byIdSuffix(source, 'mileBalance'));
  if (balance == null) {
    return hasPassword(source) || !/\sclass=["'][^"']*\bp-dashboard\b/i.test(source)
      ? { error: { ok: false, reason: 'login-needed', error: t('JAL 要求重新登录。') } }
      : { error: { ok: false, reason: 'missing-account-data', error: t('没读到 JAL 里程余额。') } };
  }
  const statusText = byId(source, 'JS_fopCurrentJmbStatusText');
  const tier = tierName(statusText);
  const flyOnPoints = count(byId(source, 'JS_fopFlyonPoint')) ?? count(byIdSuffix(source, 'flyonPoint'));
  const year = Number(byId(source, 'JS_fopTermDate').match(/\b(20\d\d)\s*$/)?.[1] ?? today.slice(0, 4));
  const warnings = [];
  if (!tier) warnings.push(t('没读到 JAL FLY ON 会籍。'));
  if (flyOnPoints == null) warnings.push(t('没读到今年的 FLY ON Points。'));
  return {
    tier, balance, warnings, sourcePage: 'overview', title: 'Mileage',
    ...(flyOnPoints != null && { tierProgress: { year, flyOnPoints } }),
  };
}

// Mileage Statement: "Current Mileage Balance (as of Nov 27, 2026) 1,234 miles", and the hidden
// form behind "Mileage Balance by Expiration Date": one expMlg (miles) and one expMlgDate
// ("2026/11/30") per month, this month first, 37 of each (checked November 2026).
function parseStatement(source) {
  const balance = count(htmlToLines(htmlWithinClass(htmlWithinClass(source, 'balancemile') ?? '', 'inPara') ?? '')[0]);
  if (balance == null) {
    return hasPassword(source)
      ? { error: { ok: false, reason: 'login-needed', error: t('JAL 要求重新登录。') } }
      : { error: { ok: false, reason: 'missing-account-data', error: t('没读到 JAL 里程余额。') } };
  }
  const form = htmlElements(source, /\sname=["']mlgDetails["']/i).next().value?.contents ?? '';
  const inputs = (name) => [...form.matchAll(/<input\b[^>]*>/gi)].map(([tag]) => tag)
    .filter((tag) => attribute(tag, 'name') === name).map((tag) => attribute(tag, 'value')?.trim() ?? '');
  const miles = inputs('expMlg');
  const dates = inputs('expMlgDate');
  const batches = miles.length && miles.length === dates.length
    ? miles.map((amount, i) => {
      const [, y, m, d] = dates[i].match(/^(\d{4})\/(\d{2})\/(\d{2})$/) ?? [];
      return { miles: count(amount), date: y ? `${y}-${m}-${d}` : null };
    })
    : null;
  const warnings = [];
  const readable = batches?.every(({ miles: n, date }) => n != null && date);
  if (!readable) warnings.push(t('没读到 JAL 里程的过期明细。'));
  const next = readable ? batches.find(({ miles: n }) => n > 0) : null;
  return {
    balance, warnings, sourcePage: 'other', title: 'Mileage Statement',
    expiry: next ? { expiresAt: next.date, expiringBalance: next.miles } : null,
  };
}

export function parseJalPage({ html, url, capturedAt = new Date().toISOString(), today = todayISO() }) {
  if (!isJalAccountPage(url)) return { ok: false, reason: 'not-account-page', error: t('请打开 JAL 的 Mileage Statement 页面。') };
  const source = stripNonContent(html);
  const read = isJalStatement(url) ? parseStatement(source) : parseMileage(source, today);
  if (read.error) return read.error;
  const { origin, pathname } = new URL(url);
  return { ok: true, record: {
    program: JAL.id,
    programName: JAL.name,
    accountKey: `${JAL.id}:default`,
    account: { memberSuffix: null, tier: read.tier ?? null, status: null },
    points: {
      balance: read.balance, lastActivity: null, expiresAt: read.expiry?.expiresAt ?? null, expiresInferred: false,
      ...(read.expiry && { expiringBalance: read.expiry.expiringBalance }),
    },
    ...(read.tierProgress && { tierProgress: read.tierProgress }),
    awards: [],
    sourcePage: read.sourcePage,
    noAwards: false,
    url: origin + pathname,
    title: read.title,
    capturedAt,
    warnings: read.warnings,
  } };
}

// JAL miles expire at the end of the 36th month after the month they were earned; Mileage Statement
// lists them by month, 37 months from this one (checked November 2026: 2026/11/30 to 2029/11/30).
// FLY ON status (FLY ON Points earned January to December decide the next year's level):
// https://www.jal.co.jp/jp/en/jalmile/flyon/status_conditions.html
export const jal = {
  id: JAL.id,
  name: JAL.name,
  site: 'jal.co.jp',
  origins: JAL.origins,
  visitOrigins: JAL.visitOrigins,
  openUrl: JAL.mileageUrl,
  isSiteUrl: isJalUrl,
  isAccountPage: isJalAccountPage,
  pages: [
    // First: signed out, it stays on JAL's sign-in page, which says so plainly.
    { page: 'overview', label: 'Mileage Statement', url: JAL.statementUrl, matches: isJalStatement, via: isJalSignInHop },
    { page: 'status', label: 'Mileage', url: JAL.mileageUrl, matches: isJalMileage },
  ],
  readOptions: jalReadOptions,
  signedIn: jalSignedIn,
  anchors: JAL_ANCHORS,
  parse: parseJalPage,
  tracksAwards: false,
  balanceWord: '里程', // as written in Chinese, for what the popup translates itself
  get balanceLabel() { return t(this.balanceWord); },
  get pointsNote() { return t('JAL 里程在获得月份起第 36 个月的月底过期。读取 Mileage Statement 后会显示最早一批的过期日和里程数。'); },
};
