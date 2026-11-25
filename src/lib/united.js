// United MileagePlus (My United, checked live November 2026): redeemable miles, the visible Premier
// status, Wallet's Future Flight Credits and Travel Certificates (amount left and deadline), and the
// current year's PQP / PQF, plus PlusPoints batches and United Club passes when the account shows
// them. A run checks the member number on the overview before it opens TravelBank, whose total and
// dated amounts become entries with reminders (united-credits.js).

import { compatibleMemberSuffix, memberNumberOf, memberSuffixOf, preferMemberSuffix, withMemberNumber } from './member-suffix.js';
import { htmlToLines, htmlWithinClass, stripNonContent } from './text.js';
import { readUnitedTravelBank, readUnitedWalletCredits, UNITED_TRAVEL_BANK_BALANCE_CLASS, UNITED_TRAVEL_BANK_TABLE_CLASS, UNITED_WALLET_CLASS } from './united-credits.js';
import {
  CLUB_PASSES_CLASS, CLUB_PASSES_HEADING, PLUS_POINTS_CLASS, PLUS_POINTS_HEADING, PREMIER_PROGRESS_CLASS, PREMIER_YEAR_CLASS,
  readClubPasses, readPlusPoints, readPremierProgress,
} from './united-benefits.js';
import { t } from './i18n.js';

export const UNITED = {
  id: 'united',
  name: 'United MileagePlus',
  overviewUrl: 'https://www.united.com/en/us/myunited',
  travelBankUrl: 'https://www.united.com/en/us/account/travelbank',
  plusPointsUrl: 'https://www.united.com/en/us/mileageplus/exchangepluspoints',
  origins: ['https://www.united.com/*'],
};

const MILES = '(\\d{1,3}(?:[,\\s]\\d{3})+|\\d+)';
const MILES_CLASS = 'MileageBalance__totalMiles--';
const MEMBER_CLASS = 'accountSummary__mpNumber--';
const STATUS_CLASS = 'accountSummary__statusLevelMobile--';
const BADGE_CLASS = 'AccountSummaryDetails-Badge-badge__badge--';
const BALANCE = '(?:(?:(?:available|redeemable|current)(?: award)?|award|mileageplus®?) miles|(?:mileage(?:plus®?)?|miles|award miles) balance|miles available)';
const SIGN_IN = /sign in for the best experience|email or mileageplus®? number/i;
const balanceOnly = new RegExp(`^${MILES}$`);
const milesBalance = new RegExp(`^${BALANCE}\\s*:?\\s*${MILES}(?: miles)?$|^${MILES}\\s*${BALANCE}$`, 'i');
const balanceLabel = new RegExp(`^${BALANCE}:?$`, 'i');
const milesAmount = new RegExp(`^${MILES}\\s*miles$`, 'i');
const MEMBER = /^(?:mileageplus®?\s*(?:number|#)|member(?:ship)?\s*(?:number|#))\s*:?\s*(.*)$/i;
const memberNumber = /^(?:([a-z]{2}\d{6}|\d{9,11})|[•*x]{2,}\s*([a-z0-9]{4,5}))$/i;
const STATUS = /^(?:mileageplus®? member|general member|premier®? (?:silver|gold|platinum|1k)|global services)$/i;

const classSelector = (fragments) => fragments.map((fragment) => `[class*="${fragment}"]`).join(', ');
const travelBankRead = {
  ready: { selector: classSelector([UNITED_TRAVEL_BANK_BALANCE_CLASS]), selectorText: '\\$\\s*\\d', text: SIGN_IN.source },
  snapshotSelector: classSelector([UNITED_TRAVEL_BANK_BALANCE_CLASS, UNITED_TRAVEL_BANK_TABLE_CLASS]),
  expand: false,
};
export const UNITED_SIGNED_IN_SELECTOR = '#loginButton[aria-label^="Hi,"]';

// Everything My United shows that AwardOwl keeps: miles, Wallet credits, PlusPoints, Club passes
// and Premier progress, besides the member number, status and badge.
const OVERVIEW_CLASSES = [MEMBER_CLASS, STATUS_CLASS, BADGE_CLASS, MILES_CLASS, UNITED_WALLET_CLASS, PLUS_POINTS_CLASS,
  CLUB_PASSES_CLASS, PREMIER_PROGRESS_CLASS, PREMIER_YEAR_CLASS];

export function unitedReadOptions(url) {
  if (isUnitedTravelBankPage(url)) return travelBankRead;
  if (isUnitedPlusPointsPage(url)) {
    return {
      ready: { text: `Available(?: PlusPoints)?\\s*:?\\s*\\d|PlusPoints balance|you have no PlusPoints|${SIGN_IN.source}` },
      snapshotHeadings: [PLUS_POINTS_HEADING],
      expand: false,
    };
  }
  return {
    ready: { selector: classSelector([MILES_CLASS]), selectorText: balanceOnly.source, text: SIGN_IN.source },
    snapshotSelector: classSelector(OVERVIEW_CLASSES),
    snapshotHeadings: [PLUS_POINTS_HEADING, CLUB_PASSES_HEADING],
    expand: false,
  };
}

export function isUnitedUrl(url) {
  try {
    const page = new URL(url);
    return page.protocol === 'https:' && page.hostname === 'www.united.com';
  } catch {
    return false;
  }
}

export function isUnitedAccountPage(url) {
  return isUnitedUrl(url) && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/[a-z]{2}\/)?(?:myunited|account)(?:\/summary)?\/?$/i.test(new URL(url).pathname);
}

export function isUnitedTravelBankPage(url) {
  return isUnitedUrl(url) && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/[a-z]{2}\/)?account\/travelbank\/?$/i.test(new URL(url).pathname);
}

export function isUnitedPlusPointsPage(url) {
  return isUnitedUrl(url) && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/[a-z]{2}\/)?mileageplus\/exchangepluspoints\/?$/i.test(new URL(url).pathname);
}

export function needsPlusPointsPage(record) {
  const plusPoints = record?.credits?.plusPoints;
  if (plusPoints?.balance === 0 || (plusPoints?.balance != null && plusPoints.entries?.length)) return false;
  return Boolean(plusPoints || /platinum|1k|global services/i.test(record?.account?.tier || ''));
}

const classText = (source, fragment) => htmlToLines(htmlWithinClass(source, fragment)).join(' ');
const parseMiles = (text) => Number(text.replace(/[,\s]/g, ''));

function readMiles(lines, memberHeader) {
  for (const [i, line] of lines.entries()) {
    const explicit = line.match(milesBalance);
    if (explicit) return parseMiles(explicit[1] || explicit[2]);
    if (balanceLabel.test(line)) {
      const amount = [lines[i + 1], lines[i - 1]].map((value) => value?.match(milesAmount) || value?.match(balanceOnly)).find(Boolean);
      if (amount) return parseMiles(amount[1]);
    }
  }
  if (!memberHeader) return null;
  // The account summary also displays a standalone "12,345 miles" balance near the member header.
  const amount = lines.slice(0, 18).map((line, index) => {
    const label = lines[index - 1] || '';
    return /lifetime|million miler|qualifying|earned/i.test(label) ? null : line.match(milesAmount);
  }).find(Boolean);
  return amount ? parseMiles(amount[1]) : null;
}

export function parseUnitedPage({ html, url, title = '', capturedAt = new Date().toISOString(), overviewMember, sections = {} }) {
  const source = stripNonContent(html);
  if (isUnitedTravelBankPage(url)) return parseTravelBankPage(source, url, title, capturedAt, overviewMember);
  if (isUnitedPlusPointsPage(url)) {
    return parsePlusPointsPage(source, sections.plusPoints, url, title, capturedAt, overviewMember);
  }
  if (!isUnitedAccountPage(url)) return { ok: false, error: t('请打开 United 的 MileagePlus 账户总览。') };
  const main = source.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const lines = htmlToLines(main?.[1] || source);
  const mileageValue = classText(source, MILES_CLASS).match(balanceOnly);
  if (!mileageValue && SIGN_IN.test(lines.join(' '))) {
    return { ok: false, reason: 'login-needed', error: t('请先登录 United MileagePlus。') };
  }

  const header = [classText(source, MEMBER_CLASS), ...lines.slice(0, 18)];
  const shown = header.map((line, i) => {
    const labelled = line.match(MEMBER);
    const number = labelled ? labelled[1] || header[i + 1] : line;
    return number?.match(memberNumber);
  });
  const whole = shown.map((match) => memberNumberOf(match?.[1])).find(Boolean);
  const member = shown.map((match) => memberSuffixOf(match?.[1] ?? match?.[2])).reduce((current, suffix) => {
    if (!current) return suffix;
    return suffix && compatibleMemberSuffix(current, suffix) ? preferMemberSuffix(current, suffix) : current;
  }, null);
  const badge = source.match(/<[^>]*\bclass=["'][^"']*AccountSummaryDetails-Badge-badge__badge--[^"']*["'][^>]*>/i)?.[0];
  const badgeLabel = badge?.match(/\saria-label=["']([^"']*)["']/i)?.[1]?.trim().replace(/\s+Badge$/i, '');
  const tier = [classText(source, STATUS_CLASS), badgeLabel, ...header].find((line) => STATUS.test(line)) || null;
  const balance = mileageValue ? parseMiles(mileageValue[1]) : readMiles(lines, Boolean(member || tier));
  const sectionText = (kind, fragment) => sections[kind] || htmlToLines(htmlWithinClass(source, fragment)).join('\n');
  const wallet = readUnitedWalletCredits(source, capturedAt);
  const plusPoints = readPlusPoints(sectionText('plusPoints', PLUS_POINTS_CLASS), capturedAt);
  const clubPasses = readClubPasses(sectionText('clubPasses', CLUB_PASSES_CLASS), capturedAt);
  const premierProgress = readPremierProgress(source);
  if (balance == null && !member && !wallet && !plusPoints && !clubPasses && !premierProgress) {
    return { ok: false, reason: 'missing-balance', error: t('没读到 MileagePlus 里程余额。等账户总览加载完成后再抓取一次。') };
  }
  const warnings = member ? [] : [t('没读到 MileagePlus 会员号。')];
  if (balance == null) warnings.push(t('没读到 MileagePlus 里程余额。'));
  if (!wallet) warnings.push(t('Wallet 的旅行额度未能完整读取。'));
  const credits = { ...(wallet && { wallet }), ...(plusPoints && { plusPoints }), ...(clubPasses && { clubPasses }) };
  return {
    ok: true,
    diagnostics: { strategy: 'account-summary' },
    record: {
      ...accountCapture(url, title, capturedAt, member),
      account: withMemberNumber({ memberSuffix: member, tier, status: null }, whole),
      points: { balance, lastActivity: null, expiresAt: null, expiresInferred: false },
      ...(Object.keys(credits).length && { credits }),
      ...(premierProgress && { premierProgress }),
      warnings,
    },
  };
}

function parsePlusPointsPage(source, section, url, title, capturedAt, member) {
  if (!member) return { ok: false, reason: 'missing-member', error: t('请先核对 MileagePlus 账号。') };
  const lines = htmlToLines(source).join('\n');
  if (!section && SIGN_IN.test(lines)) {
    return { ok: false, reason: 'login-needed', error: t('请先登录 United MileagePlus。') };
  }
  const plusPoints = readPlusPoints(section || lines, capturedAt);
  if (!plusPoints) return { ok: false, reason: 'missing-balance', error: t('United 页面未显示可读取的 PlusPoints。') };
  return {
    ok: true,
    diagnostics: { strategy: 'plus-points' },
    record: {
      ...accountCapture(url, title, capturedAt, member),
      account: { memberSuffix: member },
      credits: { plusPoints },
      warnings: [],
    },
  };
}

function accountCapture(url, title, capturedAt, member) {
  const page = new URL(url);
  return {
    program: UNITED.id,
    programName: UNITED.name,
    accountKey: `united:${member || 'default'}`,
    awards: [],
    sourcePage: 'other',
    url: `${page.origin}${page.pathname}`,
    title: String(title).slice(0, 200),
    capturedAt,
  };
}

function parseTravelBankPage(source, url, title, capturedAt, member) {
  const travelBank = readUnitedTravelBank(source, capturedAt);
  if (!travelBank && SIGN_IN.test(htmlToLines(source).join(' '))) {
    return { ok: false, reason: 'login-needed', error: t('请先登录 United MileagePlus。') };
  }
  if (!member) return { ok: false, reason: 'missing-member', error: t('请先刷新一次 United，核对 MileagePlus 账号后再同步 TravelBank。') };
  if (!travelBank) return { ok: false, reason: 'missing-balance', error: t('没读到 TravelBank 余额。') };
  return {
    ok: true,
    diagnostics: { strategy: 'travel-bank' },
    record: {
      ...accountCapture(url, title, capturedAt, member),
      account: { memberSuffix: member },
      points: { balance: null },
      credits: { travelBank },
      warnings: travelBank.entries ? [] : [t('没读到 TravelBank 到期明细。')],
    },
  };
}
