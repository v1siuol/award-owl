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
//   In a background tab Bilt never loads transactions (neither list above), so one-click reads
//   Bilt in a foreground tab; see `foregroundRead` in programs.js.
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
import { htmlToLines, stripNonContent } from './text.js';

export const BILT = {
  id: 'bilt',
  name: 'Bilt Rewards',
  walletUrl: 'https://www.bilt.com/wallet',
  activityUrl: 'https://www.bilt.com/rewards/activity',
  origins: ['https://www.bilt.com/*'],
  inactivityMonths: 18,
};

const TIERS = ['Platinum', 'Gold', 'Silver', 'Blue'];

export function isBiltUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)bilt\.com$/i.test(u.hostname);
  } catch {
    return false;
  }
}

const pathIs = (url, re) => {
  try {
    return isBiltUrl(url) && re.test(new URL(url).pathname);
  } catch {
    return false;
  }
};
export const isBiltWalletPage = (url) => pathIs(url, /^\/wallet\/?$/i);
export const isBiltActivityPage = (url) => pathIs(url, /^\/rewards\/activity\/?$/i);

// Text of the first <a> whose href is exactly `href`.
function linkText(source, href) {
  const escaped = href.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const m = new RegExp(`<a\\b[^>]*\\shref\\s*=\\s*["']${escaped}["'][^>]*>([\\s\\S]*?)<\\/a>`, 'i').exec(source);
  return m ? htmlToLines(m[1]).join(' ') : null;
}

const amount = (text) => Number(String(text).replace(/[,\s]/g, ''));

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
    if (/^today$/i.test(line)) day = today;
    else if (/^yesterday$/i.test(line)) day = today ? addDays(today, -1) : null;
    else {
      const date = MONTH_DAY_YEAR.test(line) ? findDate(line) : null;
      if (date) day = date;
    }
    const pts = line.match(/^([+\-−])\s?(\d[\d,]*) pts?$/i);
    if (!pts || !day || !amount(pts[2])) continue;
    const qualifies = pts[1] !== '+' || QUALIFYING_EARN.test(lines[i - 1] || '');
    if (qualifies && (!latest || day > latest)) latest = day;
  }
  return latest;
}

// Latest purchase date in the Bilt card's "Recent activity" on Wallet. Only a Bilt card's panel
// counts (other linked cards share the carousel); payments, refunds and credits are not purchases.
const MONTH_DAY_YEAR = /^[a-z]+ \d{1,2}, \d{4}$/i;
function lastCardPurchase(lines) {
  const start = lines.findIndex((l) => /^bilt (?:palladium |obsidian |blue )?(?:card|mastercard)\b/i.test(l));
  if (start === -1) return { panel: false, latest: null };
  const end = lines.findIndex((l, i) => i > start && /^your card multipliers$/i.test(l));
  const recent = lines.findIndex((l, i) => i > start && (end === -1 || i < end) && /^recent activity\b/i.test(l));
  if (recent === -1) return { panel: true, latest: null };
  let latest = null;
  for (let i = recent + 1; i < (end === -1 ? lines.length : end); i += 1) {
    if (!MONTH_DAY_YEAR.test(lines[i])) continue;
    const [merchant = '', price = ''] = [lines[i + 1], lines[i + 2]];
    const purchase = /^\$\s?\d/.test(price) && !/payment|refund|credit|return|reversal|adjustment/i.test(merchant);
    const date = purchase ? findDate(lines[i]) : null;
    if (date && (!latest || date > latest)) latest = date;
  }
  return { panel: true, latest };
}

function addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * Parses one captured Bilt page.
 * `ready` / `waitedMs` come from readPage: whether the page showed its data before the wait ran out.
 * @param {{html: string, url: string, title?: string, capturedAt: string, today: string, ready?: boolean, waitedMs?: number}} page
 */
export function parseBiltPage({ html, url = '', title = '', capturedAt = new Date().toISOString(), today, ready, waitedMs }) {
  if (!html || !String(html).trim()) return { ok: false, error: '页面是空的，等它加载完再试。' };
  const source = stripNonContent(html);
  const day = today || capturedAt.slice(0, 10);

  const pointsText = linkText(source, '/rewards/activity') || '';
  const pointsMatch = pointsText.match(/^your points\s*(\d[\d,]*)$/i);
  const balance = pointsMatch ? amount(pointsMatch[1]) : null;
  const statusText = linkText(source, '/account/status-tracker') || '';
  const tier = TIERS.find((t) => new RegExp(`^your status\\s*${t}$`, 'i').test(statusText)) || null;
  const lines = htmlToLines(source);
  const onWallet = isBiltWalletPage(url);
  const onActivity = isBiltActivityPage(url);
  // Wallet shows "$0.00" until the Bilt Cash balance arrives, so a zero is only trusted once the
  // page reported ready (readPage waits for a non-zero amount; a real $0 never gets there).
  const shownCash = onWallet ? biltCashFrom(lines) : null;
  const cashUnsure = Boolean(shownCash && shownCash.amount === 0 && ready === false);
  const cash = cashUnsure ? null : shownCash;
  const card = onWallet ? lastCardPurchase(lines) : { panel: false, latest: null };
  const lastActivity = onActivity ? lastPointsActivity(lines, day) : card.latest;
  // The activity list is enough on its own: its points rows only show when signed in.
  const activityListed = onActivity && lines.some((l) => /^[+\-−]\s?\d[\d,]* pts?$/i.test(l));
  // What the page had when it was read, for the messages below.
  const seen = `等了 ${Math.round((waitedMs || 0) / 1000)} 秒，页头积分${balance == null ? '没有' : '有'}，活动行${activityListed ? '有' : '没有'}`;
  // Rewards Activity is the second page, after Wallet has confirmed the account: if its list never
  // rendered, keep the stored activity date instead of failing the whole capture.
  if (balance == null && !tier && !activityListed && !onActivity) {
    return { ok: false, error: '没识别到 Bilt 账户信息。确认已经登录 bilt.com、页面加载完了，再试一次。' };
  }

  const warnings = [];
  if (balance == null && !onActivity) warnings.push('没读到 Bilt 积分余额。');
  if (activityListed && !lastActivity) warnings.push('最近 14 天没有算作账户活动的积分记录（用卡消费、交房租、兑换或转出积分），积分过期日沿用上次的推算。');
  if (onActivity && !activityListed) warnings.push(`Rewards Activity 页面没加载出活动记录（${seen}），积分过期日沿用上次的推算。`);
  if (cashUnsure) warnings.push('Bilt Cash 一直显示 $0.00，像是没加载完，保留上次的余额。如果你的 Bilt Cash 确实是 $0，可以忽略这条。');
  else if (onWallet && !cash) warnings.push('Wallet 页面上没读到 Bilt Cash 余额。');
  if (card.panel && !card.latest) {
    warnings.push(`Wallet 上没看到 Bilt 卡最近的消费（等了 ${Math.round((waitedMs || 0) / 1000)} 秒），积分过期日沿用上次的推算。后台刷新时 Bilt 不加载交易记录，点 Bilt 卡片上的刷新图标会在前台读。`);
  }
  if (!onWallet && !onActivity) warnings.push('这个页面不是 Bilt 的 Wallet 或 Rewards Activity，只更新了等级和积分。');

  return {
    ok: true,
    diagnostics: { strategy: 'menu-links', lineCount: lines.length },
    record: {
      program: BILT.id,
      programName: BILT.name,
      accountKey: `${BILT.id}:default`, // the pages show no member number
      account: { memberSuffix: null, tier, status: null },
      points: {
        balance,
        lastActivity,
        expiresAt: lastActivity ? addMonths(lastActivity, BILT.inactivityMonths) : null,
        expiresInferred: Boolean(lastActivity),
      },
      awards: [],
      ...(cash && { credits: { biltCash: { balance: cash, capturedAt } } }),
      // Not 'activity': neither page sees every kind of activity, so the later date always wins.
      sourcePage: 'other',
      noAwards: false,
      url: (() => {
        try {
          const u = new URL(url);
          return `${u.origin}${u.pathname}`;
        } catch {
          return null;
        }
      })(),
      title: String(title || '').slice(0, 200),
      capturedAt,
      warnings,
    },
  };
}
