// Bilt Rewards page parser.
//
// Checked against the live site (www.bilt.com) in November 2026:
//   - every signed-in page carries the account menu, hidden until opened, with two links:
//     <a href="/account/status-tracker">Your Status Gold</a> and
//     <a href="/rewards/activity">Your Points 58,240</a>;
//   - Wallet (/wallet) shows the Bilt Cash balance as "Redeem your Bilt Cash" followed by "$212.40"
//     ("$0.00" until it loads). The selected card's panel ("Bilt Palladium Card •••• 1234" ...
//     "Your card multipliers") ends with "Recent activity": date / merchant / amount rows. Only
//     those dates are read; balances, payments, merchants and amounts are never kept;
//   - Rewards Activity (/rewards/activity) lists the last 14 days, newest first, grouped under
//     date headings ("Yesterday", "November 17, 2026"), with rows such as
//     "Transferred Bilt Points" / "-10,000 pts" and "Earn Bilt Cash" / "+$4.80".
//   In a background tab Bilt never loads transactions (neither list above), nor the Member ID
//   below, so Bilt is read only in a foreground tab; see `foregroundRead` in programs.js;
//   - Account settings › Personal information (/account/personal-information) is the one page with
//     the account's number: "Member ID" followed by ten digits (<span title="Member ID"> then a
//     <span> with the number). It also shows the name, date of birth and masked phone and email:
//     only the "Member ID …" text leaves the page (snapshotReadyText), and only its last five
//     digits are kept, like every program's member number. Read first, it says whose account the
//     other pages belong to (the overview member of programs.js). Account settings open over
//     another page: at times the site answers this address with
//     /rewards/neighborhood?openAccountSettings=%2Faccount%2Fpersonal-information, and about a
//     second after that page loads it opens the settings and moves the address back here
//     (isBiltProfileWaypoint; a run waits for it, see `via` in programs.js).
//
// Bilt Points: the Bilt Rewards terms ("Account inactivity") remove points after 18 months with
// none of: rent payments through the account, purchases with a co-branded card, redeeming points,
// or taking part in a Bilt sweepstakes. So the expiry is inferred, like Hyatt's, from the latest
// such activity seen: a Bilt card purchase on Wallet, or on Rewards Activity any points going out
// (redeemed or transferred) and points earned on card transactions or rent. Points from partners
// (dining, Lyft, referrals) do not count. The later date of the two pages wins.
//
// Bilt Cash: since Oct 2026 each amount expires at the end of the month 12 months after it was
// earned; the website shows no per-batch dates, so only the balance is kept.

import { addMonths, findDate } from './dates.js';
import { memberSuffixOf } from './member-suffix.js';
import { tierTicks } from './tiers.js';
import { htmlToLines, stripNonContent } from './text.js';
import { t } from './i18n.js';
import { onDomain, urlOf } from './url.js';

export const BILT = {
  id: 'bilt',
  name: 'Bilt Rewards',
  profileUrl: 'https://www.bilt.com/account/personal-information',
  statusUrl: 'https://www.bilt.com/account/status-tracker',
  walletUrl: 'https://www.bilt.com/wallet',
  activityUrl: 'https://www.bilt.com/rewards/activity',
  origins: ['https://www.bilt.com/*'],
  inactivityMonths: 18,
};

const TIERS = ['Platinum', 'Gold', 'Silver', 'Blue'];

export const isBiltUrl = (url) => onDomain(url, 'bilt.com');

const pathIs = (url, re) => isBiltUrl(url) && re.test(urlOf(url).pathname);
export const isBiltWalletPage = (url) => pathIs(url, /^\/wallet\/?$/i);
export const isBiltStatusPage = (url) => pathIs(url, /^\/account\/status-tracker\/?$/i);
export const isBiltProfilePage = (url) => pathIs(url, /^\/account\/personal-information\/?$/i);
// The address Personal information is sometimes sent to first (see the header), on any page.
export function isBiltProfileWaypoint(url) {
  const target = isBiltUrl(url) && urlOf(url).searchParams.get('openAccountSettings');
  return Boolean(target) && /^\/account\/personal-information\/?$/i.test(target);
}
// The label and the number as the page's text has them ("Member ID\n1234567890"): readPage waits
// for it and returns only this match from the profile page.
export const BILT_MEMBER_ID = 'member id\\s+\\d{6,}';
export const isBiltActivityPage = (url) => pathIs(url, /^\/rewards\/activity\/?$/i);

// Text of the first <a> whose href is exactly `href`.
function linkText(source, href) {
  const escaped = href.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const m = new RegExp(`<a\\b[^>]*\\shref\\s*=\\s*["']${escaped}["'][^>]*>([\\s\\S]*?)<\\/a>`, 'i').exec(source);
  return m ? htmlToLines(m[1]).join(' ') : null;
}

const amount = (text) => Number(String(text).replace(/[,\s]/g, ''));

// The tracker shows this year's totals above the two scales. Limit the read to that
// section so menu points, milestone labels and the "more points" gap cannot count as earned.
function statusProgress(lines, day) {
  const text = lines.join('\n');
  const section = text.split(/\bview progress\b/i)[0];
  const start = section.search(/\bprogress to\b/i);
  if (start < 0) return null;
  const validity = section.slice(0, start).match(/\b(blue|silver|gold|platinum)\s+good through\s+([a-z]+\.?\s+\d{1,2},?\s+\d{4})\b/i);
  const through = validity && findDate(validity[2]);
  const heldStatus = through ? { tier: TIERS.find((t) => t.toLowerCase() === validity[1].toLowerCase()), through } : null;
  const chart = section.slice(start);
  const points = chart.match(/(?:^|\n)([\d,]+)\s+points\b/i);
  const spend = chart.match(/(?:^|\n)\$\s*([\d,]+(?:\.\d{1,2})?)\s+spend\b/i);
  // Some renditions draw the labels in SVG (omitted from the snapshot). The tracker also
  // states both shortfalls in text, with the exact target tier.
  const gap = chart.match(/\b(?:maintain|earn|achieve|reach)\s+(silver|gold|platinum)\s+status by earning\s+([\d,]+)\s+more points or spending\s+\$([\d,.]+)\s+more in eligible spend/i);
  const fromGap = (measure, remaining) => {
    if (!gap || !amount(remaining)) return null;
    const target = tierTicks(BILT.id, measure).find((tick) => tick.name.toLowerCase() === gap[1].toLowerCase());
    if (!target) return null;
    const total = target.at - amount(remaining);
    return total >= 0 ? Math.round(total * 100) / 100 : null;
  };
  const qualifyingPoints = points ? amount(points[1]) : fromGap('qualifyingPoints', gap?.[2]);
  const eligibleSpend = spend ? amount(spend[1]) : fromGap('eligibleSpend', gap?.[3]);
  if (qualifyingPoints == null && eligibleSpend == null) return null;
  const maintain = chart.match(/^progress to maintain\s+(silver|gold|platinum)\b/i);
  return { year: Number(day.slice(0, 4)), heldStatus, maintainTier: maintain ? TIERS.find((t) => t.toLowerCase() === maintain[1].toLowerCase()) : null,
    ...(qualifyingPoints != null && { qualifyingPoints }), ...(eligibleSpend != null && { eligibleSpend }) };
}

function biltCashFrom(lines) {
  const i = lines.findIndex((l) => /^(?:redeem your )?bilt cash(?: balance)?$/i.test(l));
  if (i === -1) return null;
  const m = (lines[i + 1] || '').match(/^\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)$/);
  return m ? { amount: amount(m[1]), currency: 'USD' } : null;
}

// Earning rows that come from a co-branded card purchase or a rent payment, e.g.
// "2X Points on All Transactions" / "+240 pts". Partner earning (dining, Lyft, referrals) is not here.
const QUALIFYING_EARN = /\btransactions?\b|\bpurchases?\b|\brent\b|\bbilt (?:card|mastercard|palladium|obsidian|blue)\b|\bsweepstakes?\b/i;

// Latest date of a row that keeps the account active (see the header). Pending rows carry no points.
function lastPointsActivity(lines, today) {
  let day = null;
  let latest = null;
  for (const [i, line] of lines.entries()) {
    day = dayOf(line, today) ?? day;
    const pts = line.match(/^([+\-−])\s?(\d[\d,]*) pts?$/i);
    if (!pts || !day || !amount(pts[2])) continue;
    const qualifies = pts[1] !== '+' || QUALIFYING_EARN.test(lines[i - 1] || '');
    if (qualifies && (!latest || day > latest)) latest = day;
  }
  return latest;
}

// The day a date line names: "Today", "Yesterday" (both pages use them for the newest rows) or
// "November 17, 2026"; null for any other line.
const MONTH_DAY_YEAR = /^[a-z]+ \d{1,2}, \d{4}$/i;
function dayOf(line, today) {
  if (/^today$/i.test(line)) return today || null;
  if (/^yesterday$/i.test(line)) return today ? addDays(today, -1) : null;
  return MONTH_DAY_YEAR.test(line) ? findDate(line) : null;
}

// Latest purchase date in the Bilt card's "Recent activity" on Wallet. Only a Bilt card's panel
// counts (other linked cards share the carousel); payments, refunds and credits are not purchases,
// and a pending one ("Pending" between the merchant and the amount) counts once it posts.
function lastCardPurchase(lines, today) {
  const start = lines.findIndex((l) => /^bilt (?:palladium |obsidian |blue )?(?:card|mastercard)\b/i.test(l));
  if (start === -1) return { panel: false, latest: null };
  const end = lines.findIndex((l, i) => i > start && /^your card multipliers$/i.test(l));
  const recent = lines.findIndex((l, i) => i > start && (end === -1 || i < end) && /^recent activity\b/i.test(l));
  if (recent === -1) return { panel: true, latest: null };
  let latest = null;
  for (let i = recent + 1; i < (end === -1 ? lines.length : end); i += 1) {
    const date = dayOf(lines[i], today);
    if (!date) continue;
    const [merchant = '', price = ''] = [lines[i + 1], lines[i + 2]];
    const purchase = /^\$\s?\d/.test(price) && !/payment|refund|credit|return|reversal|adjustment/i.test(merchant);
    if (purchase && (!latest || date > latest)) latest = date;
  }
  return { panel: true, latest };
}

function addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

const pagePath = (url) => {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return null;
  }
};

// Personal information: the Member ID and nothing else (see the header). The record only says
// whose account this is; its balance and dates stay as stored until Wallet is read.
function parseProfilePage({ textMatches = [], url, title, capturedAt }) {
  const number = textMatches.map((text) => String(text).match(/member id\s+(\d{6,})/i)?.[1]).find(Boolean);
  if (!number) {
    return { ok: false, reason: 'no-member',
      error: t('没读到 Bilt 的 Member ID（Account settings › Personal information）。确认已经登录 bilt.com、页面加载完了，再试一次。') };
  }
  const memberSuffix = memberSuffixOf(number);
  return {
    ok: true,
    diagnostics: { strategy: 'member-id' },
    record: {
      program: BILT.id,
      programName: BILT.name,
      accountKey: `${BILT.id}:${memberSuffix}`,
      account: { memberSuffix, tier: null, status: null },
      points: { balance: null, lastActivity: null, expiresAt: null, expiresInferred: false },
      awards: [],
      sourcePage: 'other',
      noAwards: false,
      url: pagePath(url),
      title: String(title || '').slice(0, 200),
      capturedAt,
      warnings: [],
    },
  };
}

/**
 * Parses one captured Bilt page.
 * `ready` / `waitedMs` come from readPage: whether the page showed its data before the wait ran out.
 * overviewMember: the Member ID's ending read on Personal information first in the same run.
 * @param {{html?: string, textMatches?: string[], url: string, title?: string, capturedAt: string, today: string, ready?: boolean,
 *   waitedMs?: number, overviewMember?: string}} page
 */
export function parseBiltPage({ html, textMatches, url = '', title = '', capturedAt = new Date().toISOString(), today, ready, waitedMs,
  overviewMember = null }) {
  if (isBiltProfilePage(url)) return parseProfilePage({ textMatches, url, title, capturedAt });
  if (!html || !String(html).trim()) return { ok: false, error: t('页面是空的，等它加载完再试。') };
  const source = stripNonContent(html);
  const day = today || capturedAt.slice(0, 10);

  const pointsText = linkText(source, '/rewards/activity') || '';
  const pointsMatch = pointsText.match(/^your points\s*(\d[\d,]*)$/i);
  const balance = pointsMatch ? amount(pointsMatch[1]) : null;
  const statusText = linkText(source, '/account/status-tracker') || '';
  const tier = TIERS.find((t) => new RegExp(`^your status\\s*${t}$`, 'i').test(statusText)) || null;
  const lines = htmlToLines(source);
  const onStatus = isBiltStatusPage(url);
  const tierProgress = onStatus ? statusProgress(lines, day) : null;
  const onWallet = isBiltWalletPage(url);
  const onActivity = isBiltActivityPage(url);
  // Wallet shows "$0.00" until the Bilt Cash balance arrives, so a zero is only trusted once the
  // page reported ready (readPage waits for a non-zero amount; a real $0 never gets there).
  const shownCash = onWallet ? biltCashFrom(lines) : null;
  const cashUnsure = Boolean(shownCash && shownCash.amount === 0 && ready === false);
  const cash = cashUnsure ? null : shownCash;
  const card = onWallet ? lastCardPurchase(lines, day) : { panel: false, latest: null };
  const lastActivity = onActivity ? lastPointsActivity(lines, day) : card.latest;
  // The activity list is enough on its own: its points rows only show when signed in.
  const activityListed = onActivity && lines.some((l) => /^[+\-−]\s?\d[\d,]* pts?$/i.test(l));
  // What the page had when it was read, for the messages below.
  const seen = t('等了 {s} 秒，页头积分{points}，活动行{rows}', { s: Math.round((waitedMs || 0) / 1000),
    points: balance == null ? t('没有') : t('有'), rows: activityListed ? t('有') : t('没有') });
  // Rewards Activity is the second page, after Wallet has confirmed the account: if its list never
  // rendered, keep the stored activity date instead of failing the whole capture.
  if (balance == null && !tier && !activityListed && !onActivity && !tierProgress) {
    return { ok: false, error: t('没识别到 Bilt 账户信息。确认已经登录 bilt.com、页面加载完了，再试一次。') };
  }

  const warnings = [];
  if (balance == null && !onActivity) warnings.push(t('没读到 Bilt 积分余额。'));
  if (activityListed && !lastActivity) warnings.push(t('最近 14 天没有算作账户活动的积分记录（用卡消费、交房租、兑换或转出积分），积分过期日沿用上次的推算。'));
  if (onActivity && !activityListed) warnings.push(t('Rewards Activity 页面没加载出活动记录（{seen}），积分过期日沿用上次的推算。', { seen }));
  if (cashUnsure) warnings.push(t('Bilt Cash 一直显示 $0.00，像是没加载完，保留上次的余额。如果你的 Bilt Cash 确实是 $0，可以忽略这条。'));
  else if (onWallet && !cash) warnings.push(t('Wallet 页面上没读到 Bilt Cash 余额。'));
  if (card.panel && !card.latest) {
    warnings.push(t('Wallet 上没看到 Bilt 卡最近的消费（等了 {s} 秒），积分过期日沿用上次的推算。后台刷新时 Bilt 不加载交易记录，点 Bilt 卡片上的刷新图标会在前台读。', { s: Math.round((waitedMs || 0) / 1000) }));
  }
  if (onStatus && !tierProgress) warnings.push(t('Status Tracker 没读到今年的会籍进度。'));
  if (!onWallet && !onActivity && !onStatus) warnings.push(t('这个页面不是 Bilt 的 Wallet 或 Rewards Activity，只更新了等级和积分。'));
  const memberSuffix = overviewMember || null;

  return {
    ok: true,
    diagnostics: { strategy: 'menu-links', lineCount: lines.length },
    record: {
      program: BILT.id,
      programName: BILT.name,
      // Only Personal information shows the number: these pages take it from that read.
      accountKey: `${BILT.id}:${memberSuffix || 'default'}`,
      account: { memberSuffix, tier, status: null },
      points: {
        balance,
        lastActivity,
        expiresAt: lastActivity ? addMonths(lastActivity, BILT.inactivityMonths) : null,
        expiresInferred: Boolean(lastActivity),
      },
      awards: [],
      ...(tierProgress && { tierProgress }),
      ...(cash && { credits: { biltCash: { balance: cash, capturedAt } } }),
      // Not 'activity': neither page sees every kind of activity, so the later date always wins.
      sourcePage: 'other',
      noAwards: false,
      url: pagePath(url),
      title: String(title || '').slice(0, 200),
      capturedAt,
      warnings,
    },
  };
}

// Status: https://support.biltrewards.com/hc/en-us/articles/5536520671117-How-do-you-earn-Bilt-Elite-Status
// Bilt Cash expires per amount, 12 months after the month it was earned (from October 2026), oldest
// first; bilt.com shows only the total, so it is kept as a balance with no reminder (expiryNote).
export const bilt = {
  id: BILT.id,
  name: BILT.name,
  site: 'bilt.com',
  origins: BILT.origins,
  openUrl: BILT.walletUrl,
  isSiteUrl: isBiltUrl,
  isAccountPage: (url) => isBiltProfilePage(url) || isBiltStatusPage(url) || isBiltWalletPage(url) || isBiltActivityPage(url),
  // A background tab never shows whose account it is: Personal information shows the "Member ID"
  // label there but never the number (checked November 2026: not in the page, its text or its
  // data, after 40 seconds). Nor does Bilt load transactions there (Wallet's card "Recent
  // activity", Rewards Activity). So Bilt is read only in a foreground tab, when the user asks
  // (and the user's tab is handed back after): a visit never reads it.
  foregroundRead: true,
  refreshOnVisit: false,
  // Only Personal information shows the Member ID, so it comes first and says whose account the
  // other pages are (requiresOverviewMember): several people's Bilt accounts stay apart.
  pages: [
    { page: 'profile', label: 'Personal information', url: BILT.profileUrl, matches: isBiltProfilePage, via: isBiltProfileWaypoint },
    // Wallet: Bilt Cash, and the card's recent purchases, which date the points' expiry.
    { page: 'wallet', label: 'Wallet', url: BILT.walletUrl, matches: isBiltWalletPage, requiresOverviewMember: true, parts: ['biltCash', 'points'] },
    { page: 'status', label: 'Status Tracker', url: BILT.statusUrl, matches: isBiltStatusPage, requiresOverviewMember: true, parts: ['progress'] },
    { page: 'activity', label: 'Rewards Activity', url: BILT.activityUrl, matches: isBiltActivityPage, requiresOverviewMember: true, parts: ['points'] },
  ],
  // Wait for both the account menu's points value and the page's own content: the activity list
  // briefly shows an empty state while loading, and the menu values arrive separately.
  // Nothing is expanded or clicked: Wallet also shows card payments.
  readOptions(url) {
    // Personal information also shows the name, date of birth, phone and email: only the Member ID
    // text comes back from it.
    if (isBiltProfilePage(url)) return { ready: { text: BILT_MEMBER_ID }, snapshotReadyText: true, expand: false };
    const menu = { selector: 'a[href="/rewards/activity"]', selectorText: '^your points\\s*\\d', all: true };
    if (isBiltStatusPage(url)) return { ready: { text: 'progress to[\\s\\S]*?(?:\\d[\\d,]*\\s+points\\b[\\s\\S]*?\\$[\\d,.]+\\s+spend\\b|spending\\s+\\$[\\d,.]+\\s+more in eligible spend)' }, expand: false };
    if (isBiltActivityPage(url)) return { ready: { ...menu, text: '[+\\-−]\\s?\\d[\\d,]* pts' }, expand: false };
    // Wallet loads in steps: "$0.00" is a placeholder until the Bilt Cash balance arrives, and the
    // Bilt card's "Recent activity" dates come about half a second after that. Wait for a non-zero
    // amount and, when the card panel has a Recent activity list, for its first date: "Today",
    // "Yesterday" or "November 18, 2026" (the newest rows have the first two, checked November 2026).
    const cash = '(?=[\\s\\S]*redeem your bilt cash\\s*\\$\\s?(?!0+(?:\\.0+)?(?![\\d.,]))\\d)';
    const recent = '(?:(?![\\s\\S]*recent activity)|(?=[\\s\\S]*recent activity\\s+view all\\s+(?:[a-z]+ \\d{1,2}, \\d{4}|today|yesterday)\\b))';
    return { ready: { ...menu, text: `^${cash}${recent}` }, expand: false };
  },
  signedIn: { selector: 'a[href="/rewards/activity"], a[href="/account/status-tracker"]' },
  parse: parseBiltPage,
  tracksAwards: false,
  // Bilt Cash expires batch by batch, but bilt.com shows only the total: the card says where the
  // dates are (expiryNote) instead of reminding of none.
  balances: [{ key: 'biltCash', label: 'Bilt Cash', money: true, expiryNote: {
    get text() { return t('到期日在 App 里'); },
    get tip() { return t('Bilt Cash 每笔在获得后第 12 个月的月底到期。bilt.com 网页只显示总额，不列每笔的到期日（Bilt App 的 Wallet 里有），所以插件不提醒 Bilt Cash 到期，请在 App 里查看。'); },
  } }],
  inferredNote: (date) => t('最近一次账户活动 {date} + 18 个月。只算交房租、Bilt 卡消费、兑换或转出积分、Bilt 抽奖；合作方送的积分不算。', { date }),
  get inactivityRule() { return t('连续 18 个月没有账户活动（交房租、Bilt 卡消费、兑换或转出积分），积分才会过期'); },
  get pointsNote() { return t('Bilt 不显示积分过期日：条款写的是 18 个月没有账户活动积分作废。点卡片上的刷新图标会按最近的消费、转点和兑换推算。'); },
};
