// Marriott Bonvoy page parser.
//
// Checked against the live site in November 2026 (My Account overview,
// https://www.marriott.com/loyalty/myAccount/default.mi):
//   - the points widget (data-testid="account-WalletWidget") has the balance in
//     .wallet_widget_points-balance-value and the points expiry right above it in
//     .points-subheader ("Expires Nov 12, 2027"). Its tooltip (data-content) says
//     "The date of your last Qualifying Activity was Nov 12, 2025. ..."
//   - the member header (data-testid="membersnapshotribbon-v2") starts with the tier as a
//     heading, then the member number in .member-id-copy;
//   - Free Night Awards are only in the page after the widget's "Awards" button is clicked:
//     a modal (id="gift-cards-modal") with one .nights-info block per award, e.g.
//     "Free Night Award valued up to 50K pts: Boundless Anniversary" / "Expires: Jul 12, 2027".
// Unlike Hyatt, Marriott shows the points expiry, so nothing is inferred.

import { memberNumberOf, memberSuffixOf, withMemberNumber } from './member-suffix.js';
import { finalizeAwards } from './awards.js';
import { findDate } from './dates.js';
import { tierNights } from './tiers.js';
import { decodeEntities, htmlToLines, stripNonContent } from './text.js';
import { t } from './i18n.js';
import { onDomain, urlOf } from './url.js';

export const MARRIOTT = {
  id: 'marriott',
  name: 'Marriott Bonvoy',
  overviewUrl: 'https://www.marriott.com/loyalty/myAccount/default.mi',
  origins: ['https://*.marriott.com/*'],
};

const TIERS = ['Ambassador Elite', 'Titanium Elite', 'Platinum Elite', 'Gold Elite', 'Silver Elite', 'Member'];
const SEGMENT_LIMIT = 4000;
const POINTS_CLASS = 'wallet_widget_points-balance-value';
const POINTS_NUMBER = '\\d{1,3}(?:[,\\s]\\d{3})+|\\d+';
export const MARRIOTT_BALANCE_MISSING = '没读到积分余额。'; // as written in Chinese: t() it where it is used
export const MARRIOTT_POINTS_BALANCE = {
  selector: `[data-testid="account-WalletWidget"] .${POINTS_CLASS}`,
  text: `^(${POINTS_NUMBER})$`,
  fallbackSelector: '[aria-label="account-logged-in-panel"] h3, [aria-label="account-logged-in-panel"] [role="heading"]',
  fallbackText: `^(${POINTS_NUMBER})\\s*points?$`,
  openFallback: 'button[data-testid="common-static-SignInDrawer"].rememberedBtn',
  closeFallback: '[aria-label="account-logged-in-panel"] [data-testid="close-icon"]',
};

export const isMarriottUrl = (url) => onDomain(url, 'marriott.com');

export const isOverviewPage = (url) => isMarriottUrl(url) && /^\/loyalty\/myAccount\/default(?:\.mi)?\/?$/i.test(urlOf(url).pathname);

// Text lines that follow the first opening tag matching `attrRe`, up to `limit` HTML characters.
function linesAfter(source, attrRe, limit = SEGMENT_LIMIT) {
  const tag = new RegExp(`<[a-z][\\w-]*\\b[^>]*${attrRe.source}[^>]*>`, 'i').exec(source);
  if (!tag) return null;
  const start = tag.index + tag[0].length;
  return htmlToLines(source.slice(start, start + limit));
}

const CLASS = (name) => new RegExp(`\\sclass\\s*=\\s*["'](?:[^"']*\\s)?${name}(?:\\s[^"']*)?["']`);
const ATTR = (name, value) => new RegExp(`\\s${name}\\s*=\\s*["']${value}["']`);

function balanceFromHtml(source) {
  const element = new RegExp(`<([a-z][\\w-]*)\\b[^>]*${CLASS(POINTS_CLASS).source}[^>]*>([\\s\\S]*?)<\\/\\1\\s*>`, 'i').exec(source);
  const text = element ? htmlToLines(element[2]).join(' ').normalize('NFKC') : '';
  const match = text.match(new RegExp(MARRIOTT_POINTS_BALANCE.text));
  return match ? Number(match[1].replace(/[,\s]/g, '')) : null;
}

function awardsFromModal(source) {
  const open = new RegExp(`<[a-z][\\w-]*\\b[^>]*${ATTR('id', 'gift-cards-modal').source}[^>]*>`, 'i').exec(source);
  if (!open) return null; // the Awards panel was never opened
  const modal = source.slice(open.index, open.index + 60000);
  const blocks = [...modal.matchAll(new RegExp(`<[a-z][\\w-]*\\b[^>]*${CLASS('nights-info').source}[^>]*>`, 'gi'))];
  const raw = [];
  // The name and "Expires: date" are inline spans, so they usually share one line:
  // "Free Night Award valued up to 50K pts: X Expires: Jul 12, 2027". A name on its own line
  // followed by an "Expires" line also works.
  const fromLines = (lines) => {
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^(.*?)\s*\bexpires?\b:?\s*(.*)$/i);
      if (!m) continue;
      const label = m[1] || (lines[i - 1] && !/\bexpires?\b/i.test(lines[i - 1]) ? lines[i - 1] : null);
      if (!label) continue;
      const expiresText = `Expires: ${m[2]}`.trim();
      raw.push({ label: label.replace(/:(?=\S)/, ': '), expiresAt: findDate(m[2]), expiresText });
    }
  };
  if (blocks.length) {
    blocks.forEach((b, i) => {
      const end = i + 1 < blocks.length ? blocks[i + 1].index : b.index + 1500;
      fromLines(htmlToLines(modal.slice(b.index, end)).slice(0, 3));
    });
  } else {
    fromLines(htmlToLines(modal)); // markup changed: any "label / Expires: date" pair in the panel
  }
  if (raw.length) return raw;
  // No award in the panel is an empty list only when the panel says so: each of its sections (Free
  // Night Awards, Suite Night Awards, ...: id="…_body") shows Marriott's empty message
  // (data-testid="empty-awards-instruction", seen live November 2026). A panel opened before its
  // rows came in shows neither, and keeps the list last read.
  const empties = modal.match(new RegExp(ATTR('data-testid', 'empty-awards-instruction').source, 'gi'))?.length ?? 0;
  const sections = modal.match(/\bid=["'][\w-]+_body["']/gi)?.length ?? 0;
  return empties && empties >= sections ? [] : null;
}

/**
 * Parses one captured Marriott page.
 * @param {{html: string, url: string, title?: string, capturedAt: string, today: string, pointsBalance?: number | null}} page
 */
export function parseMarriottPage({ html, url = '', title = '', capturedAt = new Date().toISOString(), pointsBalance }) {
  if (!html || !String(html).trim()) return { ok: false, error: t('页面是空的，等它加载完再试。') };
  const source = stripNonContent(html);

  const balance = pointsBalance === undefined ? balanceFromHtml(source) : pointsBalance;
  const expiryLines = linesAfter(source, CLASS('points-subheader'), 400);
  const expiresAt = expiryLines && /expire/i.test(expiryLines[0]) ? findDate(expiryLines[0]) : null;
  const tooltip = decodeEntities(source).match(/last Qualifying Activity was ([^."]+)/i);
  const lastActivity = tooltip ? findDate(tooltip[1]) : null;

  // Tier: the first heading of the member header. Fallback: the page's section for the
  // member's own tier ("Platinum Elite Exclusive Benefits" / "View Platinum Elite Benefits"),
  // never the benefits carousel that lists every tier.
  const ribbon = linesAfter(source, /\sdata-testid\s*=\s*["']membersnapshotribbon[^"']*["']/) || [];
  const tierIn = (line) => TIERS.find((t) => new RegExp(`(^|\\b(?:lifetime)\\s+)${t}$`, 'i').test(line.trim())) || null;
  const ownSection = htmlToLines(source)
    .map((l) => l.match(/^(?:view\s+)?((?:lifetime\s+)?(?:silver|gold|platinum|titanium|ambassador)\s+elite)\s+(?:exclusive\s+)?benefits$/i))
    .find(Boolean);
  const tier = ribbon.slice(0, 10).map(tierIn).find(Boolean) || (ownSection ? tierIn(ownSection[1]) : null);
  const memberLines = linesAfter(source, CLASS('member-id-copy'), 600) || [];
  const memberId = memberLines.join(' ').match(/\b\d{6,}\b/)?.[0];
  const memberSuffix = memberSuffixOf(memberId);

  // Nights this year. The header number ("38" / "Nights This Year") counts up from 0 over a few
  // seconds, and barely moves in a background tab, so it is never read. The Nights Detail panel
  // (in the page even while closed) states the gap instead: "Stay 37 more nights by December 31
  // to reach Titanium Elite." or "Continue as Platinum Elite / Stay 12 more nights by December 31."
  // Nights = that tier's threshold minus the gap.
  const pageText = htmlToLines(source).join(' ');
  const TIER = '((?:silver|gold|platinum|titanium|ambassador) elite)';
  const toReach = pageText.match(new RegExp(`stay (\\d+) more nights? by december 31,? to reach ${TIER}`, 'i'));
  const toKeep = pageText.match(new RegExp(`continue as ${TIER}\\.?\\s+stay (\\d+) more nights? by december 31`, 'i'));
  const [gapNights, gapTier] = toReach ? [toReach[1], toReach[2]] : toKeep ? [toKeep[2], toKeep[1]] : [];
  const threshold = gapTier ? tierNights(MARRIOTT.id, gapTier) : null;
  const tierProgress = threshold != null && Number(gapNights) <= threshold
    ? { nights: threshold - Number(gapNights), year: new Date(capturedAt).getFullYear() }
    : null;

  const rawAwards = awardsFromModal(source);
  const awards = finalizeAwards(rawAwards || []);
  const onOverview = isOverviewPage(url);

  const diagnostics = {
    strategy: rawAwards ? 'awards-panel' : 'none',
    awardsPanel: Boolean(rawAwards),
    ribbonLines: ribbon.length,
    lineCount: htmlToLines(source).length,
  };
  if (balance == null && !tier && !awards.length) {
    return { ok: false, error: t('没识别到任何账户信息。确认已经登录 marriott.com、页面加载完了，再试一次。'), diagnostics };
  }

  const warnings = [];
  if (onOverview && !rawAwards) {
    warnings.push(ATTR('id', 'gift-cards-modal').test(source) ? t('Awards 面板里的券还没加载出来，券列表保持上次的结果。')
      : t('没打开 Awards 面板，券列表保持上次的结果。'));
  }
  if (!onOverview) warnings.push(t('这个页面不是 Marriott 的 My Account 总览页，只更新了会籍和积分。'));
  if (balance == null) warnings.push(t(MARRIOTT_BALANCE_MISSING));
  if (balance != null && !expiresAt) warnings.push(t('没读到积分过期日。'));
  // Only the first header line, digits masked: the second one is the full member number.
  if (!tier) warnings.push(t('没读到会籍（页头{header}）。', { header: ribbon.length
    ? t('第一行是「{line}」', { line: ribbon[0].replace(/\d/g, '#').slice(0, 40) }) : t('没找到') }));
  if (onOverview && !tierProgress) warnings.push(t('没读到今年的房晚（页面上没有「Stay N more nights」这句）。'));
  if (!memberSuffix) warnings.push(t('没读到会员号；如果你管理多个 Marriott 账号，它们会被记到同一条记录里。'));

  return {
    ok: true,
    diagnostics,
    record: {
      program: MARRIOTT.id,
      programName: MARRIOTT.name,
      accountKey: `${MARRIOTT.id}:${memberSuffix || 'default'}`,
      account: withMemberNumber({ memberSuffix, tier, status: null }, memberNumberOf(memberId)),
      points: { balance, lastActivity, expiresAt, expiresInferred: false },
      awards,
      sourcePage: rawAwards ? 'awards' : 'other',
      ...(tierProgress && { tierProgress }),
      noAwards: Boolean(rawAwards) && !awards.length,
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

// Points: 24 months without qualifying activity; Marriott shows the date itself (.points-subheader).
export const marriott = {
  id: MARRIOTT.id,
  name: MARRIOTT.name,
  site: 'marriott.com',
  origins: MARRIOTT.origins,
  openUrl: MARRIOTT.overviewUrl,
  isSiteUrl: isMarriottUrl,
  isAccountPage: isOverviewPage,
  pages: [{ page: 'awards', label: 'My Account', url: MARRIOTT.overviewUrl, matches: isOverviewPage }],
  readOptions(url) {
    const ready = { selector: MARRIOTT_POINTS_BALANCE.selector };
    if (!isOverviewPage(url)) return { ready, expand: false };
    // The award list is only rendered after the points widget's "Awards" button opens its panel.
    return {
      ready,
      pointsBalance: MARRIOTT_POINTS_BALANCE,
      expand: false,
      open: [{ selector: '[data-testid="account-WalletWidget"] button', text: '^awards\\s*\\d*$', waitFor: '#gift-cards-modal',
        requireVisible: true, field: 'awards', close: '.popup-close' }],
    };
  },
  signedIn: { selector: `${MARRIOTT_POINTS_BALANCE.selector}, [data-testid="common-static-SignInDrawer"]` },
  anchors: [
    { id: 'wallet', selector: '[data-testid="account-WalletWidget"]' },
    { id: 'ribbon', selector: '[data-testid^="membersnapshotribbon"]' },
  ],
  parse: parseMarriottPage,
  openTabBalance: { get note() { return t('本次积分来自你已打开的 Marriott 账户页。'); }, get replacesWarning() { return t(MARRIOTT_BALANCE_MISSING); } },
  get pointsNote() { return t('Marriott 的 My Account 页面会直接显示积分过期日；点卡片上的刷新图标读一次。'); },
  get inactivityRule() { return t('连续 24 个月没有积分活动（入住或用分），积分才会过期'); },
};
