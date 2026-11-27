// My Account renders a preview under rewards-available. "See all" reveals the Current
// rewards dialog. In November 2026, the tested account showed Total Points and omitted
// the rewards section when it had no rewards. Points use the date the page states; otherwise the
// latest confirmed qualifying activity + 24 months. Redemption codes are never kept or exported.
// Tier progress: nights, stays and eligible spend from the overview (Diamond Reserve also needs the
// spend on top of nights or stays).

import { numericMemberNumber, numericMemberSuffix, withMemberNumber } from './member-suffix.js';
import { finalizeAwards } from './awards.js';
import { addMonths, findDate, todayISO } from './dates.js';
import { htmlElements, htmlToLines, stripNonContent } from './text.js';
import { t } from './i18n.js';
import { onDomain, urlOf } from './url.js';

const ACCOUNT_PATH = '/hilton-honors/guest/my-account';
export const HILTON = {
  id: 'hilton',
  name: 'Hilton Honors',
  overviewUrl: `https://www.hilton.com/en${ACCOUNT_PATH}/`,
  origins: ['https://*.hilton.com/*'],
};

export const isHiltonUrl = (url) => onDomain(url, 'hilton.com');

const ACCOUNT_PAGE = new RegExp(`^(?:/[a-z]{2}(?:-[a-z]{2})?)?${ACCOUNT_PATH}/?$`, 'i');
export const isHiltonAccountPage = (url) => isHiltonUrl(url) && ACCOUNT_PAGE.test(urlOf(url).pathname);

const testId = (id) => `[data-testid="${id}"]`;
const elementWithTestId = (source, id) => htmlElements(source, new RegExp(`\\sdata-testid=["']${id}["']`, 'i')).next().value;
const AVAILABLE = testId('rewards-available');
const MEMBER_INFO = 'memberInfoBlock';
const POINTS_VALUE = 'honorsPointsBlock';
const TIER_TRACKER = 'newTierTrackerWrap';
const OVERVIEW_SECTIONS = [TIER_TRACKER, 'usePointsWrapper'];
const COMPLETE_OVERVIEW = `main:has(${testId(MEMBER_INFO)} ${testId(POINTS_VALUE)} > span:not(:empty))${OVERVIEW_SECTIONS.map((id) => `:has(${testId(id)})`).join('')}`;
const CURRENT_CARD = '[data-testid^="award-card-"]:not(#tab-panel-usedRewards *, [data-testid="rewards-used"] *)';
const SEE_ALL = /^see all(?:\s+(?:current\s+|free night\s+)?rewards)?(?:\s*\(\d+\))?$/i;
const EMPTY_REWARDS = /\b(?:no (?:current |available |active )?(?:free night )?rewards(?: are)?(?: (?:currently )?available)?|you (?:don['’]t|do not) (?:currently )?have any (?:current |available |active )?(?:free night )?rewards)\b/i;
const REWARDS_TITLE = /^current rewards\b/i;
const POINTS_LABEL = '(?:total points|points balance|available points|(?:hilton )?honors points)';
const POINTS_NUMBER = '(?:\\d{1,3}(?:[, ]\\d{3})+|\\d+)';
const NUMBER_AND_POINTS = `${POINTS_NUMBER}\\s+(?:hilton honors )?points`;
const BALANCE_VALUE = new RegExp(`^(${POINTS_NUMBER})(?:\\s+points)?$`, 'i');
const SIGN_IN_FORM = /<input\b[^>]*\btype=["']password["']/i;
const MEMBER_LABEL = /^(?:your )?(?:(?:hilton )?honors\s*(?:#|(?:account |member(?:ship)? )?(?:number|no\.?))|(?:member(?:ship)?|account)\s*(?:#|number))\s*:?\s*/i;
const TIER = '(lifetime diamond|diamond reserve|diamond|gold|silver|member)';
const BARE_TIER = new RegExp(`^${TIER}(?: elite)?$`, 'i');
const OWN_TIER = new RegExp(`^(?:your (?:hilton honors )?|current )?(?:tier|status)\\s*:?\\s+${TIER}(?: (?:elite|status|member))*$|^(?:you are (?:an? )?|hilton honors )${TIER}(?: (?:elite|status|member))*$|^${TIER}(?: elite)? (?:member|status)$`, 'i');

export const hiltonSignedIn = {
  selector: `${AVAILABLE}, ${testId(MEMBER_INFO)}, header a[href*="${ACCOUNT_PATH}"], header button`,
  text: `current rewards|available rewards|${POINTS_LABEL}|\\b${NUMBER_AND_POINTS}\\b`,
};

export function hiltonReadOptions(url) {
  if (!isHiltonAccountPage(url)) return { expand: false };
  return {
    ready: { selector: `${AVAILABLE}, ${COMPLETE_OVERVIEW}`, text: `\\b(?:${POINTS_LABEL}|${NUMBER_AND_POINTS})\\b`, all: true },
    signedOut: 'input[type="password"]',
    expand: false,
    open: [{
      selector: `${AVAILABLE} button`,
      text: SEE_ALL.source,
      optional: true,
      field: 'awards',
      waitFor: '[role="dialog"], dialog[open]',
      panelTitle: REWARDS_TITLE.source,
      titleSelector: '[data-osc-product="osc-dialog-title"], h1, h2, h3, [role="heading"]',
      content: { selector: CURRENT_CARD, text: EMPTY_REWARDS.source },
      close: 'button',
      closeText: '^close(?: (?:dialog|modal|rewards))?$',
    }],
  };
}

function memberFrom(lines) {
  for (const [i, line] of lines.entries()) {
    if (!MEMBER_LABEL.test(line)) continue;
    const value = line.replace(MEMBER_LABEL, '') || lines[i + 1] || '';
    const suffix = numericMemberSuffix(value);
    if (suffix) return { suffix, number: numericMemberNumber(value), index: i };
  }
  return null;
}

function accountTier(lines, memberIndex) {
  for (const [i, line] of lines.entries()) {
    const text = /^(?:(?:your|current) (?:hilton honors )?)?(?:tier|status):?$/i.test(line)
      ? `${line} ${lines[i + 1] || ''}` : line;
    const nearMember = memberIndex >= 0 && Math.abs(i - memberIndex) <= 2;
    const match = text.match(OWN_TIER) || (nearMember ? text.match(BARE_TIER) : null);
    const tier = match?.slice(1).find(Boolean);
    if (tier) return tier.toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
  }
  return null;
}

function balanceValue(text) {
  const match = text.match(BALANCE_VALUE);
  return match ? Number(match[1].replace(/[, ]/g, '')) : null;
}

function balanceFrom(lines, memberIndex) {
  const label = new RegExp(`^${POINTS_LABEL}\\s*:?\\s*`, 'i');
  const valueFirst = new RegExp(`^(${POINTS_NUMBER})\\s+${POINTS_LABEL}$`, 'i');
  for (const [i, line] of lines.entries()) {
    const value = label.test(line) ? line.replace(label, '') || lines[i + 1] : line.match(valueFirst)?.[1];
    const balance = balanceValue(value || '');
    if (balance != null) return balance;
  }
  if (memberIndex >= 0) {
    const shortBalance = new RegExp(`^(${POINTS_NUMBER})\\s+points$`, 'i');
    for (const line of lines.slice(Math.max(0, memberIndex - 3), memberIndex + 5)) {
      const match = line.match(shortBalance);
      if (match) return Number(match[1].replace(/[, ]/g, ''));
    }
  }
  return null;
}

function progressFrom(source, today) {
  const tracker = elementWithTestId(source, TIER_TRACKER);
  if (!tracker) return null;
  const values = {};
  const usd = new RegExp(`^\\$\\s*(${POINTS_NUMBER}(?:\\.\\d{1,2})?)(k)?$`, 'i');
  for (const row of htmlElements(tracker.contents, /\sdata-testid=["']tier-tracker["']/i)) {
    const unit = htmlToLines(elementWithTestId(row.contents, 'units-text')?.contents).join(' ').toLowerCase();
    const value = htmlToLines(elementWithTestId(row.contents, 'progress-text')?.contents).join(' ');
    if (unit === 'nights' || unit === 'stays') {
      const count = balanceValue(value);
      if (count != null) values[unit] = count;
    } else if (unit === 'spend' || unit === 'eligible spend') {
      const match = value.match(usd);
      if (match) values.eligibleSpend = Number(match[1].replace(/[, ]/g, '')) * (match[2] ? 1000 : 1);
    }
  }
  return Object.keys(values).length ? { year: Number(today.slice(0, 4)), ...values } : null;
}

function dateAfterLabel(lines, label) {
  for (const [i, line] of lines.entries()) {
    if (!label.test(line)) continue;
    const rest = line.replace(label, '').trim();
    const date = findDate(rest || lines[i + 1]);
    if (date) return date;
  }
  return null;
}

function lastEligibleActivity(source, lines, today) {
  const shown = dateAfterLabel(lines, /^(?:(?:your )?last|latest|most recent) (?:qualifying|eligible) (?:points |account )?activity(?: date)?(?: was| on)?\s*:?\s*/i);
  if (shown && shown <= today) return shown;

  // Qualify actual activity rows. A generic date near a points amount (a promotion, a
  // redemption or a certificate) is insufficient under Hilton's inactivity policy.
  let latest = null;
  for (const section of htmlElements(source, /\s(?:id|data-testid)=["'](?:recent[-_]activity|(?:points|account)[-_]activity)["']/i)) {
    for (const row of htmlElements(section.contents, /^(?:<tr\b|.*\sdata-testid=["']activity-(?:row|card)-[^"']+["'])/i)) {
      const text = htmlToLines(row.contents).join(' ');
      if (!/\+\s*[1-9][\d,]*\s*(?:hilton honors )?points\b/i.test(text) ||
          /\b(?:transfers?|transferred|pool(?:ed|ing)?|refund|reversal|adjustment|expired)\b/i.test(text)) continue;
      const date = findDate(text);
      if (date && date <= today && (!latest || date > latest)) latest = date;
    }
  }
  return latest;
}

// Not yet checked live with rewards: the account tested had none, so the Current rewards dialog
// (free nights and their dates) is read as the fixture lays it out. Check it on an account that
// holds some.
function currentRewards(source, completeOverview) {
  // Used reward cards can remain on the overview after the current rewards section disappears.
  for (const used of htmlElements(source, /\s(?:data-testid=["']rewards-used["']|id=["']tab-panel-usedRewards["'])/i)) {
    source = source.replace(used.html, '');
  }
  const available = elementWithTestId(source, 'rewards-available');
  const dialog = [...htmlElements(source, /^(?:<dialog\b|.*\srole=["']dialog["'])/i)].find((element) =>
    htmlToLines(element.contents).some((line) => REWARDS_TITLE.test(line)));
  if (!dialog && !available) {
    const currentMarkup = /\s(?:data-testid=["']award-card-|id=["']tab-panel-currentRewards["'])/i;
    return completeOverview && !currentMarkup.test(source) ? [] : null;
  }
  if (!dialog && (htmlToLines(available.contents).some((line) => SEE_ALL.test(line)) ||
      /\saria-label=["']see all\b/i.test(available.html))) return null;

  const list = (dialog || available).contents;
  const awards = [];
  const cards = [...htmlElements(list, /\sdata-testid=["']award-card-[^"']+["']/i)];
  for (const card of cards) {
    const lines = htmlToLines(card.contents);
    if (!lines.some((line) => /\bfree night\b/i.test(line))) return null;
    const expiresAt = dateAfterLabel(lines, /^(?:valid (?:until|through)|expires?(?: on)?|expiration date)\s*:?\s*/i);
    awards.push({ label: 'Hilton Free Night Reward', expiresAt, expiresText: expiresAt, details: [] });
  }
  return cards.length || htmlToLines(list).some((line) => EMPTY_REWARDS.test(line)) ? finalizeAwards(awards) : null;
}

export function parseHiltonPage({ html, url, ready = true, capturedAt = new Date().toISOString(), today = todayISO() }) {
  if (!isHiltonAccountPage(url)) return { ok: false, reason: 'not-account-page', error: t('请打开 Hilton Honors 的 My Account 页面。') };
  const source = stripNonContent(html);
  const lines = htmlToLines(source);
  const member = memberFrom(lines);
  const memberIndex = member?.index ?? -1;
  const memberSuffix = member?.suffix ?? null;
  const memberInfo = elementWithTestId(source, MEMBER_INFO)?.contents || '';
  const points = elementWithTestId(memberInfo, POINTS_VALUE);
  const dashboardBalance = points ? balanceValue(htmlToLines(points.contents).join(' ')) : null;
  const balance = dashboardBalance ?? balanceFrom(lines, memberIndex);
  const tier = accountTier(lines, memberIndex);
  const tierProgress = progressFrom(source, today);
  const completeOverview = ready && memberSuffix && dashboardBalance != null &&
    OVERVIEW_SECTIONS.every((id) => elementWithTestId(source, id));
  const awards = currentRewards(source, completeOverview);
  if (balance == null && !memberSuffix && !awards?.length && !(tier && awards)) {
    return SIGN_IN_FORM.test(source)
      ? { ok: false, reason: 'login-needed', error: t('Hilton 要求重新登录。') }
      : { ok: false, reason: 'missing-account-data', error: t('没读到 Hilton 账户数据。请确认 My Account 已加载。') };
  }

  const shownExpiry = dateAfterLabel(lines, /^(?:points? (?:expiry|expiration)(?: date)?|(?:your |hilton honors )?points (?:will )?expires?(?: on)?)\s*:?\s*/i);
  const lastActivity = lastEligibleActivity(source, lines, today);
  const inferred = !shownExpiry && lastActivity ? addMonths(lastActivity, 24) : null;
  const warnings = [];
  if (balance == null) warnings.push(t('没读到 Hilton 积分余额。'));
  if (!tier) warnings.push(t('没读到 Hilton 会籍。'));
  if (!awards) warnings.push(t('没读到完整的 Current rewards 列表，保留上次的券。'));
  if (awards?.some((award) => !award.expiresAt)) warnings.push(t('有 Hilton 免房券未显示到期日。'));
  const pageUrl = new URL(url);
  return {
    ok: true,
    record: {
      program: HILTON.id,
      programName: HILTON.name,
      accountKey: `${HILTON.id}:${memberSuffix || 'default'}`,
      account: withMemberNumber({ memberSuffix, tier, status: null }, member?.number),
      points: { balance, lastActivity, expiresAt: shownExpiry || inferred, expiresInferred: Boolean(inferred) },
      ...(tierProgress && { tierProgress }),
      awards: awards || [],
      sourcePage: awards ? 'awards' : 'overview',
      noAwards: Boolean(awards) && awards.length === 0,
      url: `${pageUrl.origin}${pageUrl.pathname}`,
      title: 'My Account',
      capturedAt,
      warnings,
    },
  };
}

// Points: 24 months without qualifying activity (eligible stays, earning or buying points, donating
// through Hilton's programs). https://www.hilton.com/en/hilton-honors/terms/
export const hilton = {
  id: HILTON.id,
  name: HILTON.name,
  site: 'hilton.com',
  origins: HILTON.origins,
  openUrl: HILTON.overviewUrl,
  isSiteUrl: isHiltonUrl,
  isAccountPage: isHiltonAccountPage,
  pages: [{ page: 'overview', label: 'My Account', url: HILTON.overviewUrl, matches: isHiltonAccountPage }],
  readOptions: hiltonReadOptions,
  signedIn: hiltonSignedIn,
  anchors: [['member', 'memberInfoBlock'], ['points', 'honorsPointsBlock'], ['tier-tracker', 'newTierTrackerWrap'],
    ['rewards', 'rewards-available']].map(([id, testId]) => ({ id, selector: `[data-testid="${testId}"]` })),
  parse: parseHiltonPage,
  inferredNote: (date) => t('最近一次可确认的合格活动 {date} + 24 个月。', { date }),
  get inactivityRule() { return t('连续 24 个月没有合格活动，积分才会过期'); },
  get pointsNote() { return t('连续 24 个月没有合格活动，积分才会过期。已显示的到期日优先，其次按账户页可确认的活动推算。'); },
};
