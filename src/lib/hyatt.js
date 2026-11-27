// World of Hyatt page parser.
//
// Hyatt's signed-in profile pages mark key values with `data-locator="..."` attributes
// (type, points-balance, status, member-number, description, expiration). We read those
// first and fall back to plain-text heuristics when they are missing.
//
// Checked against the live site in November 2026:
//   - every /profile/<locale>/... page has the account header: type, points-label,
//     points-balance, status ("Member since <date>") and member-number;
//   - Account Activity rows are <div data-js="past-activity-card">, each with a date
//     ("Oct 14, 2026" or a stay range "Sep 12 - Sep 14, 2026"), a label ("Points" or
//     "Night Redeemed") and a value ("500", "-25,000", "0");
//   - an account with no awards shows "There are no awards currently available on your account."
// Award cards themselves could not be checked (that account had none).

import { memberNumberOf, memberSuffixOf, withMemberNumber } from './member-suffix.js';
import { classifyAward, awardCategory, finalizeAwards, firstInteger } from './awards.js';
import { addMonths, findDate, lastDateIn } from './dates.js';
import { htmlToLines, stripNonContent } from './text.js';
import { t } from './i18n.js';
import { onDomain, urlOf } from './url.js';

export { classifyAward, awardCategory };

export const HYATT = {
  id: 'hyatt',
  name: 'World of Hyatt',
  awardsUrl: 'https://www.hyatt.com/profile/en-US/awards',
  activityUrl: 'https://www.hyatt.com/profile/en-US/account-activity',
  overviewUrl: 'https://www.hyatt.com/profile/en-US/account-overview',
  origins: ['https://*.hyatt.com/*'], // optional host permission for one-click and automatic captures
  inactivityMonths: 24,
};

const TIERS = ['Lifetime Globalist', 'Globalist', 'Explorist', 'Discoverist'];
const EXPIRY_WORDS = /\b(expires?|expiration|expiry|exp\.|valid (?:through|thru|until)|use by)\b/i;
const AWARD_WORDS = /\b(award|free night|certificate|upgrade|club access|guest of hono(?:u)?r|parking)\b/i;
const SEGMENT_LIMIT = 3000; // max HTML characters read after a data-locator tag

export const isHyattUrl = (url) => onDomain(url, 'hyatt.com');

export const isAwardsPage = (url) => /\/profile\/[^/]+\/awards\b/i.test(urlOf(url)?.pathname ?? '');

export const isActivityPage = (url) => /\/profile\/[^/]+\/account-activity\b/i.test(urlOf(url)?.pathname ?? '');

export const isAccountOverviewPage = (url) => /\/profile\/[^/]+\/account-overview\b/i.test(urlOf(url)?.pathname ?? '');

// "YOUR YEAR-TO-DATE PROGRESS" on Account Overview: two data-locator="pointBox" boxes,
// "12 Qualifying Nights" and "3,100 Base Points" (checked on the live site, November 2026).
function yearProgressFrom(locators, capturedAt) {
  const text = locators.filter((l) => l.name === 'pointbox').map((l) => l.lines.join(' ')).join(' ');
  const nights = text.match(/(\d[\d,]*)\s+qualifying nights?\b/i);
  if (!nights) return null;
  const basePoints = text.match(/(\d[\d,]*)\s+base points?\b/i);
  return {
    nights: firstInteger(nights[1]),
    ...(basePoints && { basePoints: firstInteger(basePoints[1]) }),
    year: Number(localYear(capturedAt)),
  };
}

const localYear = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso).slice(0, 4) : String(d.getFullYear());
};

const NO_AWARDS_TEXT = /no awards currently available|you (?:don't|do not) have any (?:current )?awards|没有(?:可用的)?奖励/i;

// Every element with a data-locator attribute, plus the text lines that follow its
// opening tag up to the next data-locator element.
export function extractLocators(html) {
  const source = stripNonContent(html);
  const tagRe = /<[a-z][\w-]*\b[^>]*?\sdata-locator\s*=\s*(["'])(.*?)\1[^>]*>/gi;
  const hits = [...source.matchAll(tagRe)].map((m) => ({
    name: m[2].trim().toLowerCase(),
    start: m.index,
    end: m.index + m[0].length,
  }));
  return hits.map((hit, i) => {
    const next = i + 1 < hits.length ? hits[i + 1].start : source.length;
    const lines = htmlToLines(source.slice(hit.end, Math.min(next, hit.end + SEGMENT_LIMIT)));
    return { name: hit.name, lines, text: lines.join(' ') };
  });
}

// Prefer a date written after an expiry word ("Issued Jan 2 · Expires Jul 1" -> Jul 1).
function expiryDateIn(text) {
  const m = EXPIRY_WORDS.exec(text);
  return (m && findDate(text.slice(m.index))) || findDate(text);
}

function awardsFromLocators(locators) {
  const awards = [];
  let current = null;
  for (const loc of locators) {
    if (loc.name === 'description' && loc.lines.length) {
      current = { label: loc.lines[0], details: loc.lines.slice(1, 4), expiresAt: null, expiresText: null, hasExpiration: false };
      awards.push(current);
    } else if (loc.name === 'expiration' && current && !current.hasExpiration) {
      current.hasExpiration = true;
      const head = loc.lines.slice(0, 3);
      const dated = head.find((line) => expiryDateIn(line));
      current.expiresAt = dated ? expiryDateIn(dated) : null;
      current.expiresText = dated || head[0] || null;
    }
  }
  // Some cards may put "Expires ..." in the description block instead.
  for (const award of awards) {
    if (award.expiresAt) continue;
    const line = award.details.find((d) => EXPIRY_WORDS.test(d) && findDate(d));
    if (line) {
      award.expiresAt = expiryDateIn(line);
      award.expiresText = line;
    }
  }
  return awards;
}

const isHeading = (line) => /^(my )?awards?$/i.test(line) || /^current rewards$/i.test(line);

function awardsFromText(lines) {
  const awards = [];
  const usedLabels = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!EXPIRY_WORDS.test(line)) continue;
    const next = lines[i + 1];
    const date = expiryDateIn(line) || (next && !EXPIRY_WORDS.test(next) ? findDate(next) : null);
    if (!date) continue;

    let label = null;
    const before = line.slice(0, EXPIRY_WORDS.exec(line).index).replace(/[\s·|,:–—-]+$/, '').trim();
    if (AWARD_WORDS.test(before)) label = before;
    for (let j = i - 1; !label && j >= Math.max(0, i - 3); j -= 1) {
      if (EXPIRY_WORDS.test(lines[j])) break; // belongs to the previous award
      if (usedLabels.has(j) || isHeading(lines[j]) || lines[j].length > 120) continue;
      if (AWARD_WORDS.test(lines[j])) {
        label = lines[j];
        usedLabels.add(j);
      }
    }
    if (label) awards.push({ label, details: [], expiresAt: date, expiresText: line });
  }
  return awards;
}

function matchTier(text, allowMember) {
  const s = String(text || '');
  const hit = TIERS.find((t) => new RegExp(`\\b${t}\\b`, 'i').test(s));
  if (hit) return hit;
  return allowMember && /^\s*member\s*$/i.test(s) ? 'Member' : null;
}

function balanceFromText(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    const inline = lines[i].match(/^(?:current|available|total)\s+points(?: balance)?:?\s*([\d,]+)$/i);
    if (inline) return firstInteger(inline[1]);
    if (/^(?:current|available|total)?\s*points(?: balance)?:?$/i.test(lines[i]) && /^[\d,]+$/.test(lines[i + 1] || '')) {
      return firstInteger(lines[i + 1]);
    }
  }
  return null;
}

function accountFrom(locators, lines) {
  const first = (name) => locators.find((l) => l.name === name && l.lines.length);
  const tier =
    locators.filter((l) => l.name === 'type').map((l) => matchTier(l.lines[0], true)).find(Boolean) ||
    lines.map((l) => matchTier(l, false)).find(Boolean) ||
    null;
  const balanceLoc = first('points-balance');
  const memberLoc = first('member-number');
  const memberId = memberLoc?.text.match(/^(?:[•*·x-]{2,}|…)\s*([a-z0-9]{4,5})$/i)?.[1] ??
    memberLoc?.text.match(/\b(?=[a-z0-9]*\d)[a-z0-9]{6,}\b/i)?.[0];
  const statusLoc = first('status');
  return {
    tier,
    balance: balanceLoc ? firstInteger(balanceLoc.lines[0]) : balanceFromText(lines),
    memberSuffix: memberSuffixOf(memberId),
    memberNumber: memberNumberOf(memberId), // shown whole: for the card's copy button
    status: statusLoc ? statusLoc.lines[0] : null,
  };
}

// Only rows that moved points count as activity. A free-night redemption ("Night Redeemed 1")
// or an award stay that earned 0 points is left out, so the inferred date errs early, never late.
// Not yet handled: gifting an award also counts as activity under the World of Hyatt terms
// ("Loss of Points" › Inactivity, item 4), but moves no points. How such a row looks in Account
// Activity has not been seen; once it has, count it here.
const POINTS_LABEL = /^(?:base |bonus )?points?$|^积分$|^積分$/i;
const SIGNED_AMOUNT = /^[+\-−]?\s*\d[\d,]*$/;
const EXPLICIT_CHANGE = /^[+\-−]\s*\d[\d,]*$/; // "+1,250" / "-25,000": a sign means a points change
const POINTS_IN_LINE = /([+\-−]?\s*\d[\d,]*)\s*(?:base\s+|bonus\s+)?points?\b/i;
const NOT_ACTIVITY = /member since|since \w+ \d|enrolled|joined|birthday|会员始于|注册于/i;
const CARD_RE = /<[a-z][\w-]*\b[^>]*\sdata-js\s*=\s*(["'])past-activity-card\1[^>]*>/gi;
const CARD_LIMIT = 6000; // max HTML characters read per activity card

const amountOf = (text) => {
  const n = Number(String(text).replace(/[\s,]/g, '').replace('−', '-'));
  return Number.isFinite(n) ? n : null;
};

// One activity row as lines, e.g. ["Bonus", "Reward Bonus", "Oct 14, 2026", "Points", "500"].
// Hyatt renders every card twice (mobile + desktop), so only the first date and amount are used.
function activityRow(lines, today) {
  const dateLine = lines.find((l) => !NOT_ACTIVITY.test(l) && findDate(l));
  const date = dateLine ? lastDateIn(dateLine) : null;
  let points = null;
  for (let i = 0; i < lines.length && points == null; i += 1) {
    if (POINTS_LABEL.test(lines[i]) && SIGNED_AMOUNT.test(lines[i + 1] || '')) points = amountOf(lines[i + 1]);
    else if (EXPLICIT_CHANGE.test(lines[i])) points = amountOf(lines[i]);
    else if (!findDate(lines[i])) {
      const inline = lines[i].match(POINTS_IN_LINE);
      if (inline) points = amountOf(inline[1]);
    }
  }
  return { date: date && date <= today ? date : null, points };
}

function latestOf(rows) {
  return rows.filter((r) => r.date && r.points).map((r) => r.date).sort().pop() || null;
}

// Account Activity page: rows are data-js="past-activity-card" elements.
function activityFromCards(html, today) {
  const source = stripNonContent(html);
  const starts = [...source.matchAll(CARD_RE)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const rows = starts.map((card, i) => {
    const stop = Math.min(i + 1 < starts.length ? starts[i + 1].start : source.length, card.end + CARD_LIMIT);
    return activityRow(htmlToLines(source.slice(card.end, stop)), today);
  });
  return { cards: rows.length, lastActivity: latestOf(rows) };
}

// Fallback when the cards are gone (Hyatt changed the markup): a date line followed within
// three lines by a points amount, either "500 points" or a "Points" label line plus a number.
function activityFromText(lines, today) {
  const rows = [];
  lines.forEach((line, i) => {
    if (EXPIRY_WORDS.test(line) || NOT_ACTIVITY.test(line) || !findDate(line)) return;
    const next = lines.slice(i + 1, i + 5);
    const end = next.findIndex((l) => findDate(l));
    rows.push(activityRow([line, ...(end === -1 ? next : next.slice(0, end))], today));
  });
  return latestOf(rows);
}

function withoutQuery(url) {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return null;
  }
}

/**
 * Parses one captured Hyatt page.
 * @param {{html: string, url: string, title?: string, capturedAt: string, today: string}} page
 */
export function parseHyattPage({ html, url = '', title = '', capturedAt = new Date().toISOString(), today }) {
  const day = today || capturedAt.slice(0, 10);
  if (!html || !String(html).trim()) return { ok: false, error: t('页面是空的，等它加载完再试。') };

  const locators = extractLocators(html);
  const lines = htmlToLines(html);
  const account = accountFrom(locators, lines);
  const onAwardsPage = isAwardsPage(url);
  const onActivityPage = isActivityPage(url);
  const onOverviewPage = isAccountOverviewPage(url);
  const tierProgress = onOverviewPage ? yearProgressFrom(locators, capturedAt) : null;

  let strategy = 'none';
  let rawAwards = [];
  let noAwards = false;
  if (onAwardsPage) {
    rawAwards = awardsFromLocators(locators);
    if (rawAwards.length) strategy = 'locator';
    else {
      rawAwards = awardsFromText(lines);
      if (rawAwards.length) strategy = 'text';
      else noAwards = lines.some((l) => NO_AWARDS_TEXT.test(l));
    }
  }
  const awards = finalizeAwards(rawAwards);

  // Points activity is only read on the Account Activity page. Other profile pages carry dates
  // next to numbers too ("Member since May 3, 2019" right by the balance) that are not activity.
  let activityCards = 0;
  let lastActivity = null;
  if (onActivityPage) {
    const fromCards = activityFromCards(html, day);
    activityCards = fromCards.cards;
    lastActivity = activityCards ? fromCards.lastActivity : activityFromText(lines, day);
  }
  const points = {
    balance: account.balance,
    lastActivity,
    expiresAt: lastActivity ? addMonths(lastActivity, HYATT.inactivityMonths) : null,
    expiresInferred: Boolean(lastActivity),
  };

  const diagnostics = {
    locatorCount: locators.length,
    locatorNames: [...new Set(locators.map((l) => l.name))].slice(0, 30),
    strategy,
    activityCards,
    lineCount: lines.length,
  };

  if (!awards.length && points.balance == null && !account.tier) {
    return { ok: false, error: t('没识别到任何账户信息。确认已经登录、页面加载完了，再试一次。'), diagnostics };
  }

  const warnings = [];
  if (onAwardsPage && !awards.length && !noAwards) warnings.push(t('My Awards 页面上没识别到券：可能列表还没加载完，或者 Hyatt 改了页面结构。'));
  if (strategy === 'text') warnings.push(t('页面里没有预期的 data-locator 结构，改用文字兜底解析，请核对结果。'));
  if (onActivityPage && !activityCards) warnings.push(t('Account Activity 页面上没找到活动记录卡片，改用文字兜底推算，请核对积分过期日。'));
  if (onActivityPage && !lastActivity) warnings.push(t('没在 Account Activity 页面上找到赚分或用分的记录，推算不了积分过期日。'));
  if (points.expiresAt && points.expiresAt < day && points.balance > 0) {
    warnings.push(t('推算出的积分过期日 {date} 已经过了，但账户里还有积分，推算可能不对。', { date: points.expiresAt }));
  }
  if (onOverviewPage && !tierProgress) warnings.push(t('Account Overview 页面上没读到今年的房晚。'));
  if (!onAwardsPage && !onActivityPage && !onOverviewPage) warnings.push(t('这个页面不是 My Awards、Account Activity 或 Account Overview，只更新了会籍和积分。'));
  if (points.balance == null) warnings.push(t('没读到积分余额。'));
  if (!account.memberSuffix) warnings.push(t('没读到会员号；如果你管理多个 Hyatt 账号，它们会被记到同一条记录里。'));

  return {
    ok: true,
    diagnostics,
    record: {
      program: HYATT.id,
      programName: HYATT.name,
      accountKey: `${HYATT.id}:${account.memberSuffix || 'default'}`,
      account: withMemberNumber({ memberSuffix: account.memberSuffix, tier: account.tier, status: account.status }, account.memberNumber),
      points,
      awards,
      sourcePage: onAwardsPage ? 'awards' : onActivityPage ? 'activity' : onOverviewPage ? 'overview' : 'other',
      ...(tierProgress && { tierProgress }),
      noAwards,
      url: withoutQuery(url),
      title: String(title || '').slice(0, 200),
      capturedAt,
      warnings,
    },
  };
}

// Points: World of Hyatt terms, "Loss of Points" › (a) Inactivity: 24 months without earning or
// redeeming. A free night redemption alone does not count; holding a Hyatt credit card keeps points
// (AwardOwl can't tell whether the member has one, so it still infers and reminds).
export const hyatt = {
  id: HYATT.id,
  name: HYATT.name,
  site: 'hyatt.com',
  origins: HYATT.origins,
  openUrl: HYATT.awardsUrl,
  isSiteUrl: isHyattUrl,
  isAccountPage: (url) => isAwardsPage(url) || isActivityPage(url) || isAccountOverviewPage(url),
  pages: [
    { page: 'awards', label: 'My Awards', url: HYATT.awardsUrl, matches: isAwardsPage },
    // Every profile page carries the balance: Account Activity is read for the points' expiry.
    { page: 'activity', label: 'Account Activity', url: HYATT.activityUrl, matches: isActivityPage, parts: ['points'] },
    { page: 'overview', label: 'Account Overview', url: HYATT.overviewUrl, matches: isAccountOverviewPage, parts: ['progress'] },
  ],
  // The account header renders before the lists, so wait for the list itself or its empty message.
  readOptions(url) {
    if (isAwardsPage(url)) {
      return {
        ready: {
          selector: '[data-locator="description"], [data-locator="expiration"]',
          text: "no awards currently available|you (?:don't|do not) have any (?:current )?awards|no (?:current |available )?awards",
        },
        maxClicks: 8,
        expandField: 'awards',
      };
    }
    if (isActivityPage(url)) {
      // The activity list pages with "Load more"; a few pages are enough to find the latest points row.
      return { ready: { selector: '[data-js="past-activity-card"]', text: 'no (?:recent |account )?activity' },
        maxClicks: 3, expandField: 'activity' };
    }
    // Year-to-date nights render after the header.
    if (isAccountOverviewPage(url)) return { ready: { selector: '[data-locator="pointBox"]' }, expand: false };
    return { ready: { selector: '[data-locator="points-balance"], [data-locator="type"]' } };
  },
  signedIn: { selector: '[data-locator="points-balance"], [data-locator="account-panel"]' },
  anchors: ['points-balance', 'type', 'description', 'expiration', 'pointBox', 'account-panel']
    .map((name) => ({ id: name.toLowerCase(), selector: `[data-locator="${name}"]` }))
    .concat({ id: 'activity-card', selector: '[data-js="past-activity-card"]' }),
  parse: parseHyattPage,
  inferredNote: (date) => t('最后一次赚分或用分 {date} + 24 个月。只用免房券、0 积分的入住不算。', { date }),
  get inactivityRule() { return t('连续 24 个月没有赚分或用分，积分才会过期'); },
  get pointsNote() { return t('Hyatt 不显示积分过期日：连续 24 个月没有赚分或用分才清零。点卡片上的刷新图标会去 Account Activity 推算。'); },
};
