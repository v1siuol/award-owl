import { localDateOf, quarterOf } from './dates.js';
import { htmlElements, htmlToLines } from './text.js';
import { t } from './i18n.js';

// Bank of America's Customized Cash Rewards cards (checked live, November 2026).
//
// A run reads the accounts overview, then each Customized Cash Rewards card's Rewards page, in its
// own tab: the sign-in is the browser's, shared by every tab. The Rewards page's own address shows
// whichever card the sign-in last looked at; right after a sign-in it shows none, and BoA sends
// the tab back to the overview. So each card's page is opened by the overview's link for that
// card (its `adx`), the way the card's own Rewards tab does: redirect.go?target=rewards&adx=…. The
// address is used for that run only and never kept.
const origin = 'https://secure.bankofamerica.com';
const OVERVIEW = '/accounts-home';
const REWARDS = '/customer/myrewards/points/landing.go';
const REDIRECT = '/myaccounts/brain/redirect.go';
const overviewUrl = `${origin}${OVERVIEW}/`;
const landing = origin + REWARDS;
const heading = 'h1, [role="heading"][aria-level="1"]';
const dialog = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
// Shown on every signed-in page, the overview and a card's pages alike.
const signOut = 'a[href*="/myaccounts/signoff/"]';
const card = /\bCustomized Cash Rewards\b[^\n]{0,80}?\s[-–]\s*(\d{4})\b/i;
const money = String.raw`\$\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?)`;
const spending = new RegExp(`${money}\\s+spent out of\\s+${money}`, 'i');
const dollars = (s) => Number(s.replaceAll(',', ''));
const failure = (reason, error) => ({ ok: false, reason, error });

function pathOf(url) {
  try {
    const page = new URL(url);
    return page.origin === origin ? page.pathname : null;
  } catch {
    return null;
  }
}

const isBoaUrl = (url) => pathOf(url) != null;
const isOverview = (url) => pathOf(url)?.replace(/\/$/, '') === OVERVIEW;
const isRewards = (url) => pathOf(url) === REWARDS;
// The address a card's links go through on their way to its pages.
const isRedirect = (url) => pathOf(url) === REDIRECT;
const isAccountPage = (url) => isOverview(url) || isRewards(url);

// The overview lists each account as a link to its details (a card may be listed twice, in the
// list and in the menu, by the same address): "Customized Cash Rewards Visa Signature - 1234".
const cardLinks = {
  selector: `a[href*="${REDIRECT}"]`,
  label: String.raw`^Customized Cash Rewards\b[^\n]{0,80}?\s[-–]\s*\d{4}$`,
  href: String.raw`^${origin.replaceAll('.', '\\.')}${REDIRECT.replaceAll('.', '\\.')}\?(?:[^#]*&)?adx=[^&#]+`,
};
const adxOf = (href) => {
  try {
    return new URL(href).searchParams.get('adx') || null;
  } catch {
    return null;
  }
};
export const boaRewardsUrl = (adx) => `${origin}${REDIRECT}?${new URLSearchParams({ target: 'rewards', adx, source: 'adc' })}`;

// The overview's Customized Cash Rewards cards, by ending: { cards: Map(ending -> adx) }, or
// { ambiguous } when two cards share an ending.
function overviewCards(links = []) {
  const cards = new Map();
  for (const { label, href } of links) {
    const suffix = label.match(card)?.[1];
    const adx = adxOf(href);
    if (!suffix || !adx) continue;
    if (cards.has(suffix) && cards.get(suffix) !== adx) return { ambiguous: true };
    cards.set(suffix, adx);
  }
  return { cards };
}

const recordOf = (memberSuffix, capturedAt, sourcePage, extra = {}) => ({
  program: 'boa', programName: 'BofA Customized Cash Rewards', accountKey: `boa:${memberSuffix}`, account: { memberSuffix },
  capturedAt, sourcePage, url: landing, awards: [], ...extra,
});

// The overview: a record for each Customized Cash Rewards card (its ending), whose Rewards page the
// run reads next (boaRewardsReads).
function parseOverview({ links, anchors, capturedAt }) {
  const { cards, ambiguous } = overviewCards(links);
  if (ambiguous) return failure('ambiguous-card', t('有两张 Customized Cash Rewards 卡尾号相同，分不清，本次未保存。'));
  if (!cards.size) {
    return anchors?.['signed-in']
      ? failure('no-card', t('账户总览里没有 Customized Cash Rewards 卡。'))
      : failure('no-data', t('还没读到 BofA 账户总览，请确认已登录。'));
  }
  // groupAt: the cards of one sign-in, shown as one card (programs.js groupsCards).
  return { ok: true, records: [...cards.keys()].map((suffix) => recordOf(suffix, capturedAt, 'overview', { groupAt: capturedAt })) };
}

// A card's Rewards page. followCard: the ending the overview listed for it, when a run reads it.
function parseRewards({ html = '', sections = {}, capturedAt, followCard }) {
  const endings = new Set();
  for (const { contents } of htmlElements(html, /^<h1\b|(?=.*\brole="heading")(?=.*\baria-level="1")/i)) {
    const suffix = htmlToLines(contents).join(' ').match(card)?.[1] || contents.match(/aria-label="([^"]+)"/i)?.[1].match(card)?.[1];
    if (suffix) endings.add(suffix);
  }
  if (endings.size !== 1) return failure('no-card', t('请打开一张 Customized Cash Rewards 卡的 Rewards 页。'));
  const [memberSuffix] = endings;
  if (followCard && memberSuffix !== followCard) return failure('card-mismatch', t('打开的 Rewards 页不是账户总览里的那张卡，本次未保存。'));
  const choice = sections.choice?.replace(/^Choice category\s*:?\s*/i, '').split(/\s*(?:Change category|Category details|Selection history)\b/i)[0].trim();
  const category = choice && choice.length <= 100 ? choice : null;
  const panels = [...htmlElements(html, /^<dialog\b|\srole="(?:alert)?dialog"|\saria-modal="true"/i)]
    .map(({ contents }) => htmlToLines(contents).join(' ')).filter((text) => /net purchases in choice category/i.test(text));
  const panel = panels.length === 1 ? panels[0] : '';
  const amounts = panel.match(spending);
  const period = panel.match(/quarter starting on\s+(.{1,32}?)\s+quarter ending on/i)?.[1];
  const day = period && /\b\d{4}\b/.test(period) ? localDateOf(period) : localDateOf(capturedAt);
  const progress = amounts && day && dollars(amounts[2]) > 0
    ? { spent: dollars(amounts[1]), cap: dollars(amounts[2]), quarter: quarterOf(day), capturedAt } : null;
  const balance = sections.rewards?.match(new RegExp(money));
  if (!category && !progress && !balance) return failure('no-data', t('这张卡的奖励信息尚未加载。'));
  return { ok: true, record: recordOf(memberSuffix, capturedAt, 'rewards', {
    ...(!progress && { warnings: [t('尚未读到本季消费进度，上次读到的进度会保留。')] }),
    ...(category && { boaChoiceCategory: category }), ...(progress && { boaSpending: progress }),
    ...(balance && { credits: { boaRewards: { balance: { amount: dollars(balance[1]), currency: 'USD' }, capturedAt } } }),
  }) };
}

function parse({ url, capturedAt = new Date().toISOString(), ...read }) {
  if (isOverview(url)) return parseOverview({ ...read, capturedAt });
  if (isRewards(url)) return parseRewards({ ...read, capturedAt });
  return failure('not-account-page', t('请打开 BofA 的账户总览或一张 Customized Cash Rewards 卡的 Rewards 页。'));
}

// The run's follow-up (programs.js followUp): each card's Rewards page, by the overview's link.
export function boaRewardsReads({ read }) {
  const { cards } = overviewCards(read?.links);
  const pages = [...(cards || [])].map(([suffix, adx]) => ({ url: boaRewardsUrl(adx), card: suffix }));
  return pages.length ? { pages, back: null } : null;
}

// The overview is ready once its accounts are listed: links to an account's details (the menus
// link to redirect.go for many other things from the start).
const accountLink = `${cardLinks.selector}[href*="target=acctdetails" i]`;

function readOptions(url) {
  if (isOverview(url)) {
    return {
      ready: { selector: accountLink }, expand: false, signedOut: 'input[type="password"]',
      snapshotSelector: 'title', snapshotLinks: cardLinks, anchors: [{ id: 'signed-in', selector: signOut }],
    };
  }
  return {
    ready: { selector: heading, selectorText: '\\S' }, expand: false, snapshotSelector: heading + ', ' + dialog,
    snapshotHeadings: [
      { id: 'choice', title: '^Choice category$', content: 'Choice category\\s*:?\\s+[A-Za-z]' },
      { id: 'rewards', title: '^Total available rewards$', content: money },
    ],
    open: [{ selector: 'button, [role="button"], a', text: '^See spending progress$', waitFor: dialog,
      panelTitle: 'net purchases in choice category|spending progress',
      content: { text: spending.source }, requireVisible: true, optional: true,
      close: 'button, [role="button"], a', closeText: '^close(?: dialog)?$' }],
  };
}

export const boa = {
  id: 'boa', name: 'BofA Customized Cash Rewards', site: 'secure.bankofamerica.com', origins: [origin + '/*'],
  // Signed out, BoA sends the overview to its sign-in, and back to the overview after it.
  openUrl: overviewUrl, isSiteUrl: isBoaUrl, isAccountPage,
  // matches: the cards' Rewards pages too, which the follow-up reads (a read counts only a program's
  // pages as account pages).
  pages: [{ page: 'overview', label: 'Accounts overview', url: overviewUrl, matches: isAccountPage }],
  // open: the spending progress panel is opened on each card's page, as on a page read by itself.
  // Each card's Rewards page is the only one with its Cash Rewards, as well as its quarter.
  followUp: { page: 'rewards', label: 'Customized Cash Rewards', pick: boaRewardsReads, matches: isRewards, via: isRedirect, open: true,
    parts: ['quarterly', 'boaRewards'] },
  signedIn: { selector: signOut, text: '^log\\s*out$' },
  readOptions,
  parse, tracksAwards: false, tracksPoints: false, groupsCards: true,
  balances: [{ key: 'boaRewards', label: 'Cash Rewards', exportType: 'boa-cash-rewards', money: true }],
};
