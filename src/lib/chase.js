import { CHASE_BENEFITS_ORIGIN, chaseBenefitsReadOptions, chaseBenefitsUrl, hasHotelCredit, hotelCreditDue, isChaseBenefitsPage,
  parseHotelCredit } from './chase-benefits.js';
import { localDateOf, quarterOf } from './dates.js';
import { compatibleMemberSuffix } from './member-suffix.js';
import { t } from './i18n.js';
import { pathOn } from './url.js';

const CHASE_ORIGIN = 'https://ultimaterewardspoints.chase.com';

export const CHASE = {
  id: 'chase',
  name: 'Chase Ultimate Rewards',
  // The Ultimate Rewards site, and chase.com for a Sapphire Preferred's hotel credit (chase-benefits.js).
  origins: [`${CHASE_ORIGIN}/*`, CHASE_BENEFITS_ORIGIN],
  // Visits are watched on the Ultimate Rewards site only, never on chase.com's banking pages.
  visitOrigins: [`${CHASE_ORIGIN}/*`],
  selectorUrl: `${CHASE_ORIGIN}/account-selector`,
  overviewUrl: `${CHASE_ORIGIN}/home`,
};

const chasePath = (url) => pathOn(url, CHASE_ORIGIN)?.toLowerCase().replace(/\/$/, '') ?? null;

export const isChaseAccountPage = (url) => ['/account-selector', '/home'].includes(chasePath(url));
// Every page a Chase run reads: the Ultimate Rewards pages, and a card's benefits on chase.com.
export const isChaseReadPage = (url) => isChaseAccountPage(url) || isChaseBenefitsPage(url);
// Any page of the rewards site. A tab elsewhere (Chase's sign-in is on another host) is not.
export const isChaseRewardsUrl = (url) => chasePath(url) != null;
// Older captures already share a timestamp across the cards saved from one list.
export const chaseAccountGroup = (record) => record.program === CHASE.id ? record.groupAt ?? record.capturedAt : null;

// Whether a stored group of cards (the cards saved from one list) is the sign-in of a list read:
// more than half of the group's listed cards are on the list (a card gone from its list,
// chaseMissingSince, counts neither way), or the list holds only the group's cards (some went away:
// a sign-in of two cards that closed one). onList(card): the card is on the list; size: its length.
function sameSignIn(group, onList, size) {
  const shown = group.filter(listed);
  return shown.filter(onList).length * 2 > shown.length || (size > 0 && group.filter(onList).length === size);
}

// The keys for the cards of one list read (one Chase sign-in). Chase shows only the last four
// digits, so two sign-ins can each have a card ending in 0075. A stored card is this sign-in's when
// its group is (sameSignIn). A card with the same ending in another sign-in's group keeps its
// record, and this one gets its own key ("chase:0075-2"). A group of one card can't be told apart,
// and is taken as the same. stored: the records; incoming: this read's card records. Pure.
export function chaseCardKeys(stored, incoming) {
  const endings = new Set(incoming.map((record) => record.account?.memberSuffix));
  const cards = Object.values(stored || {}).filter((record) => record.program === CHASE.id);
  const groups = new Map();
  for (const card of cards) groups.set(chaseAccountGroup(card), [...(groups.get(chaseAccountGroup(card)) || []), card]);
  const mine = (card) => sameSignIn(groups.get(chaseAccountGroup(card)), (other) => endings.has(other.account?.memberSuffix), endings.size);
  const taken = new Set(cards.map((card) => card.accountKey));
  return incoming.map((record) => {
    const ending = record.account?.memberSuffix;
    const same = cards.filter((card) => card.account?.memberSuffix === ending);
    const own = same.find(mine);
    if (own) return { ...record, accountKey: own.accountKey };
    if (!same.length) return record;
    let n = 2;
    while (taken.has(`${CHASE.id}:${ending}-${n}`)) n += 1;
    const key = `${CHASE.id}:${ending}-${n}`;
    taken.add(key);
    return { ...record, accountKey: key };
  });
}

// Whether a card was on its sign-in's list the last time that list was read.
export const listed = (record) => !record?.chaseMissingSince;

// A card missing from its sign-in's list (closed, or replaced by a card with another number): the
// list read saved every card it showed (savedKeys, at `at`), and a stored card of the same sign-in
// was not among them. Its record stays, with its last balance, until the user deletes it; it
// joins the sign-in's new group, so its card still shows with the others, and chaseMissingSince
// says since when it is missing: it is not out of date, nor another sign-in (store.js,
// signed-in.js). A card back on the list loses the mark. Which stored group is this sign-in's:
// sameSignIn, as in chaseCardKeys. before / after: the records before and after the read was saved. Pure.
export function markMissingChaseCards(before, after, savedKeys, at) {
  const saved = new Set(savedKeys);
  const records = { ...after };
  for (const key of saved) {
    if (!records[key]?.chaseMissingSince) continue;
    const { chaseMissingSince: _, ...back } = records[key];
    records[key] = back;
  }
  const groups = new Map();
  for (const card of Object.values(before || {}).filter((record) => record.program === CHASE.id)) {
    groups.set(chaseAccountGroup(card), [...(groups.get(chaseAccountGroup(card)) || []), card]);
  }
  for (const cards of groups.values()) {
    if (!sameSignIn(cards, (card) => saved.has(card.accountKey), saved.size)) continue;
    for (const { accountKey } of cards) {
      const card = records[accountKey];
      if (saved.has(accountKey) || !card) continue;
      records[accountKey] = { ...card, groupAt: at, chaseMissingSince: card.chaseMissingSince ?? at };
    }
  }
  return records;
}

// The selector shows one "pts" balance per masked card: "Freedom Flex (...0075)" then "1,250 pts",
// or (the list Chase shows since November 2026) "Available Points: 1,250 pts" under the card, and
// "…, Freedom Flex (...0075), Available Points: 1,250 pts" in the row's screen-reader text. Home
// shows the active card's "Available points" near its heading and also lists pending points and
// transactions.
const MASKED_CARD = String.raw`(?:\.{2,}|…|[•●*x]{2,}|ending in)\s*(\d{4,5})(?!\d)\s*\)?`;
const AMOUNT = String.raw`[-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?![\d,.])`;
const AVAILABLE = String.raw`available\s+points`;
const SUMMARY = String.raw`${MASKED_CARD}\s+(?:(${AMOUNT})\s+${AVAILABLE}\b|${AVAILABLE}\s*:?\s+(${AMOUNT})(?!\s+pending\s+points\b))`;
// The card's name right before its ending, "Sapphire Preferred (...2468)": letters, digits, spaces
// and the few marks card names use, never a comma or colon, so a row's other parts stay out
// ("Chase Freedom Flex Credit Card, Freedom Flex (...0075)" names "Freedom Flex").
const CARD_NAME = String.raw`[A-Za-z][A-Za-z0-9®℠™'’&+. -]{0,48}`;
const NAMED = String.raw`(?:${CARD_NAME}\s*\(?\s*)?`;
const SELECTOR = String.raw`${NAMED}${MASKED_CARD}\s*(?:[,|]\s*)?(?:${AVAILABLE}\s*:?\s*)?(${AMOUNT})\s*(?:pts|(?:available\s+)?points)\b(?!\s+pending\b)`;

// A list row's card name, as the popup shows it: "Sapphire Preferred", "Freedom Flex", without
// "Chase", "(Credit) Card" or ®/℠/™. Null when the row shows none.
export function chaseCardName(row) {
  const [, raw] = String(row).match(new RegExp(`^(${CARD_NAME}?)\\s*\\(?\\s*${MASKED_CARD}`, 'i')) || [];
  const name = raw?.replace(/[®℠™]/g, '').replace(/^Chase\s+/i, '').replace(/\s+(?:Credit\s+)?Card$/i, '').replace(/\s+/g, ' ').trim();
  return name && name.length <= 40 ? name : null;
}
// The cards with Chase's rotating 5% quarterly categories, whose home shows the quarter's progress:
// Freedom Flex, and the original Freedom it replaced ("Freedom", still held by some). Not Freedom
// Unlimited, Rise or Student.
const isQuarterlyCardName = (name) => /^Freedom(?:\s+Flex)?$/i.test(name || '');

// The quarterly tracker can report earned cash, eligible spending, or only a meter.
// Match the reported unit. The scale labels "$0" and "$75" alone say nothing about progress.
const DOLLARS = String.raw`(?<![-−])\$\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)`;
const PAIR = String.raw`\s*(?:of|out of|/)\s*\$\s*`;
const CASH = String.raw`${DOLLARS}(?:${PAIR}75(?:\.00)?(?![\d.])(?:\s*(?:cash back\s*)?earned\b)?|\s+(?:cash back\s+)?earned\b)`;
const SPEND = String.raw`${DOLLARS}${PAIR}1,?500(?:\.00)?(?![\d.])(?:\s*(?:spent|in eligible purchases)\b)?`;
const MAXIMUM = String.raw`you(?:'ve|’ve)? earned (?:the maximum 5% cash back this quarter|your \$75 max in 5% cash back rewards for this quarter)`;
const quarterMeter = {
  categoryTile: ':has(> #fivePercentCategoriesHeader) + div a.tile-interactive [class*="tileContent-"]',
  label: String.raw`\b5\s*%\s*(?:cash\s*back|bonus|quarterly)|quarterly\s+(?:5\s*%|bonus categories)`,
  context: String.raw`\bquarter(?:ly)?\b|\$\s*(?:75|1,?500)\b`,
  text: `${CASH}|${SPEND}|${MAXIMUM}`,
};

// The category tile labels its own quarter (e.g. "Oct-Dec"). Keep it independently
// of the meter: either can finish loading first.
function quarterlyCategories(meter, capturedAt) {
  if (!meter?.categories || !meter.period) return {};
  const quarter = quarterOf(localDateOf(capturedAt));
  const months = [['jan', 'mar'], ['apr', 'jun'], ['jul', 'sep'], ['oct', 'dec']][Number(quarter.slice(-1)) - 1];
  const range = meter.period.toLowerCase().split(/\s*[-–—]\s*/).map((month) => month.slice(0, 3));
  if (range.length !== 2 || range.some((month, i) => month !== months[i])) return {};
  return { chaseQuarterlyCategories: { quarter, text: meter.categories } };
}

function quarterlyProgress(snapshot, capturedAt) {
  if (!snapshot) return null;
  const amounts = new Map();
  for (const match of snapshot.matches || []) {
    const cash = match.match(new RegExp(`^${CASH}$`, 'i'));
    const spend = match.match(new RegExp(`^${SPEND}$`, 'i'));
    const unit = spend ? 'spend' : 'cash';
    const value = cash || spend ? Number((cash || spend)[1].replaceAll(',', '')) : 75;
    if (!cash && !spend && !new RegExp(`^${MAXIMUM}$`, 'i').test(match)) continue;
    if (value > (spend ? 1500 : 75) || (amounts.has(unit) && amounts.get(unit) !== value)) return null;
    amounts.set(unit, value);
  }
  const unit = amounts.has('spend') ? 'spend' : amounts.has('cash') ? 'cash' : 'percent';
  const value = amounts.get(unit) ?? snapshot.percent;
  return Number.isFinite(value) && value >= 0 && (unit !== 'percent' || value <= 100)
    ? { unit, value, quarter: quarterOf(localDateOf(capturedAt)), capturedAt } : null;
}

const CHOOSE_ACCOUNT = 'card-selector button.card-selector-button[wa_lnk="cc_cardselector_open"]';
const NAV_HEADER = 'ur-nav-header nav-header';
const CHOOSER_BALANCE = String.raw`${AMOUNT}\s*pts\b`;
const CARD_LIST = 'chase-accounts';
const selectorList = {
  id: CARD_LIST, host: '.card-section, main fieldset',
  row: 'li.list-item--navigational, label:has(input[type="radio"][name="account"])', text: SELECTOR,
};
export const chaseSignedIn = { selector: 'ur-nav-header[data-displayed-balance]', text: `^${AMOUNT}$`, attribute: 'data-displayed-balance' };
// Each card in the list (on the selector page and, rendered with the chooser, on home) is a link
// labelled "Choose Freedom Flex (...0075)" to that card's home, /home?AI=<account index>. Opening
// it selects the card, for this tab and for the next /home or /account-selector (checked November
// 2026). The address is used to open the card and never kept.
const cardLinks = {
  selector: 'a.list-item__navigational[aria-label]',
  label: String.raw`^Choose\s.*${MASKED_CARD}$`,
  href: String.raw`^${CHASE_ORIGIN.replaceAll('.', '\\.')}/home\?AI=\d+$`,
};

// On home: the chooser's card links where it has them, and any link carrying an account index.
// Its chooser has no link per card (radio buttons), so none is waited for.
const homeLinks = { selector: `${cardLinks.selector}, a[href*="AI="]`, label: '.*', href: String.raw`[?&]AI=\d+`, wait: false };

export function chaseReadOptions(url) {
  if (isChaseBenefitsPage(url)) return chaseBenefitsReadOptions();
  const path = chasePath(url);
  // Chase draws its card list inside web components (open shadow roots), which body.innerText
  // leaves out: deepText adds their text.
  const options = { ready: { text: path === '/account-selector' ? SELECTOR : SUMMARY }, snapshotReadyText: true, deepText: true, expand: false,
    snapshotLinks: cardLinks };
  if (path !== '/home') return { ...options, snapshotList: selectorList };
  return {
    ...options,
    // Home's chooser lists the cards as radio buttons, without links: the other cards' account
    // indexes come from the list Chase's own page asks for, and the card home shows has its index
    // on its own links ("Redeem now"). See cardIndexes.
    snapshotLinks: homeLinks,
    snapshotJson: { id: 'otherAccounts', url: '/rest/common/other-accounts', fields: ['accountIndex', 'shortAccountNumber'] },
    snapshotMeter: quarterMeter,
    ready: { ...options.ready, selector: CHOOSE_ACCOUNT, selectorText: CHOOSER_BALANCE, shadowHost: NAV_HEADER },
    open: [{
      selector: CHOOSE_ACCOUNT, text: CHOOSER_BALANCE, shadowHost: NAV_HEADER, optional: true,
      waitFor: 'mds-slide-in-panel-modal[data-is-mds-modal-render-target="true"]',
      panelTitle: '^Choose account$', titleSelector: '[role="dialog"] [id="-heading"]',
      close: 'button.mds-slide-in-panel__icon-button--close', closeText: '^Close$',
      snapshot: {
        id: CARD_LIST, host: '.card-list mds-list[list-type="quick-select"]',
        row: 'li, [role="listitem"]:not(li *), [role="option"]:not(li *), div.list-item--selectable:has(input[type="radio"]):not(li *, [role="listitem"] *, [role="option"] *)',
        text: SELECTOR,
      },
    }],
  };
}

function balancesFrom(textMatches, sourcePattern) {
  const summaries = new Map();
  const pattern = new RegExp(`^(?:${sourcePattern})$`, 'i');
  for (const text of textMatches) {
    const match = text.match(pattern);
    if (!match) continue;
    const [, suffix, pointsFirst, labelFirst] = match;
    const balance = Number((pointsFirst ?? labelFirst).replaceAll(',', '').replace('−', '-'));
    if (!Number.isSafeInteger(balance)) continue;
    const previous = summaries.get(suffix);
    summaries.set(suffix, previous === undefined || previous === balance ? balance : null);
  }
  return summaries;
}

// followCard: the Freedom Flex or Freedom whose own home this is, read after the list
// (chaseQuarterlyReads): only that card's balance and quarterly progress. The chooser is not opened there (a site dialog can
// cover it, and the list has just been read); the other cards keep what the list read gave, and
// this card keeps its group (cardOnly: capture.js does not mark the others missing).
function parseQuarterlyHome({ textMatches, meter, capturedAt, followCard }) {
  const home = [...balancesFrom(textMatches, SUMMARY)];
  const [suffix, balance] = home[0] || [];
  if (home.length !== 1 || balance == null) return { ok: false, reason: 'balance-unavailable', error: t('这张 Freedom 卡的积分首页还没显示可用积分。') };
  if (!compatibleMemberSuffix(suffix, followCard)) {
    return { ok: false, reason: 'wrong-card', error: t('Chase 没有切到要读季度进度的那张 Freedom 卡，这次没读到季度进度。') };
  }
  const progress = quarterlyProgress(meter, capturedAt);
  return {
    ok: true,
    cardOnly: true,
    activeCard: suffix,
    records: [{
      program: CHASE.id,
      programName: CHASE.name,
      accountKey: `${CHASE.id}:${suffix}`,
      account: { memberSuffix: suffix, tier: null, status: null },
      points: { balance, lastActivity: null, expiresAt: null, expiresInferred: false },
      awards: [],
      sourcePage: 'overview',
      capturedAt,
      chaseQuarterlyCard: true,
      ...quarterlyCategories(meter, capturedAt),
      ...(progress && { chaseQuarterlyProgress: progress }),
    }],
  };
}

// A card's own home read in place on a visit (cardHome, chaseVisitInPlace): the card the page
// shows, its balance, and its quarterly progress when the page shows the tracker (then it is a
// Freedom card). Nothing is clicked in the user's tab, so the chooser stays shut and the other
// cards keep what they have (cardOnly). Which stored card it is: capture.js, chaseHomeCardKey.
function parseCardHome({ textMatches, meter, capturedAt }) {
  const home = [...balancesFrom(textMatches, SUMMARY)];
  const [suffix, balance] = home[0] || [];
  if (home.length !== 1 || balance == null) return { ok: false, reason: 'balance-unavailable', error: t('这张卡的积分首页还没显示可用积分。') };
  const progress = quarterlyProgress(meter, capturedAt);
  const categories = quarterlyCategories(meter, capturedAt);
  return {
    ok: true,
    cardOnly: true,
    cardHome: true,
    activeCard: suffix,
    records: [{
      program: CHASE.id,
      programName: CHASE.name,
      accountKey: `${CHASE.id}:${suffix}`,
      account: { memberSuffix: suffix, tier: null, status: null },
      points: { balance, lastActivity: null, expiresAt: null, expiresInferred: false },
      awards: [],
      sourcePage: 'overview',
      capturedAt,
      ...categories,
      ...((progress || categories.chaseQuarterlyCategories) && { chaseQuarterlyCard: true }),
      ...(progress && { chaseQuarterlyProgress: progress }),
    }],
  };
}

// The stored card a card's home shows (parseCardHome): one already stored, and only one. A card
// new to AwardOwl waits for the list, which says whose sign-in it is. With the same ending in two
// sign-ins (chaseCardKeys), the one Chase was last read signed in as (signedIn: its keys); else none.
export function chaseHomeCardKey(records, ending, signedIn = []) {
  const same = Object.values(records || {}).filter((record) => record.program === CHASE.id && listed(record) &&
    record.account?.memberSuffix && compatibleMemberSuffix(record.account.memberSuffix, ending));
  if (same.length === 1) return same[0].accountKey;
  const current = same.filter((record) => signedIn.includes(record.accountKey));
  return current.length === 1 ? current[0].accountKey : null;
}

// What a visit to a Chase page reads, in the user's own tab (auto.js): the card list as it is shown,
// or on a card's home that card alone ({ cardHome }). A background tab is never opened for a
// visit: Chase's card list renders late or never there (see `foregroundRead` in programs.js).
export const chaseVisitInPlace = (url) => (chasePath(url) === '/home' ? { cardHome: true } : isChaseAccountPage(url) ? {} : null);

// followCard: the Sapphire Preferred whose benefits a run opened (chaseQuarterlyReads), by the account
// index of its own list link; the page shows no ending to check it by. Only this card's hotel credit
// is saved; its balance and the other cards keep what the list read gave (cardOnly).
function parseBenefits({ html, capturedAt, followCard, checks }) {
  if (!followCard) return { ok: false, reason: 'not-account-page', error: t('Chase 的权益页只在刷新 Chase 时随卡片列表一起读。') };
  if (checks?.signedOut) return { ok: false, reason: 'login-needed', error: t('chase.com 要求重新登录，这次没读到 Chase Travel 酒店额度。') };
  const credit = parseHotelCredit(html, capturedAt);
  if (!credit) return { ok: false, reason: 'no-data', error: t('没读到 Chase Travel 酒店额度的进度，chase.com 的权益页可能还没加载完。') };
  return {
    ok: true,
    cardOnly: true,
    records: [{
      program: CHASE.id,
      programName: CHASE.name,
      accountKey: `${CHASE.id}:${followCard}`,
      account: { memberSuffix: followCard, tier: null, status: null },
      awards: [],
      sourcePage: 'benefits',
      capturedAt,
      credits: { chaseHotelCredit: credit },
    }],
  };
}

export function parseChasePage({ url, html = '', textMatches = [], sectionMatches, meter, capturedAt = new Date().toISOString(), followCard = null,
  cardHome = false, checks }) {
  if (isChaseBenefitsPage(url)) return parseBenefits({ html, capturedAt, followCard, checks });
  const unavailable = { ok: false, reason: 'balance-unavailable', error: t('Chase 积分页面还没显示可用积分。') };
  const incomplete = { ok: false, reason: 'card-list-incomplete', error: t('没能读全 Chase 卡片。请打开 Chase 账户列表，等所有卡片的可用积分显示后再试。') };
  const path = chasePath(url);
  if (followCard) return path === '/home' ? parseQuarterlyHome({ textMatches, meter, capturedAt, followCard }) : unavailable;
  if (cardHome) return path === '/home' ? parseCardHome({ textMatches, meter, capturedAt }) : unavailable;
  if (path !== '/home' && path !== '/account-selector') return unavailable;
  const list = sectionMatches?.[CARD_LIST] || [];
  if (!list.length) return textMatches.length ? incomplete : unavailable;
  const cards = balancesFrom(list.filter(Boolean), SELECTOR);
  // One match per physical row. If two rows share an ending, or a row has no
  // available balance, saving the other rows would make the total incomplete.
  if (cards.size !== list.length) return incomplete;

  const names = new Map(list.map((row) => [row.match(new RegExp(MASKED_CARD, 'i'))[1], chaseCardName(row)]));
  const quarterlyCards = new Set([...names].filter(([, name]) => isQuarterlyCardName(name)).map(([suffix]) => suffix));
  let progressSuffix;
  if (path === '/home') {
    const home = balancesFrom(textMatches, SUMMARY);
    const [active] = home;
    if (home.size === 1 && active[1] != null) {
      const [suffix, balance] = active;
      if (cards.has(suffix)) {
        cards.set(suffix, balance);
        progressSuffix = suffix;
      } else {
        const compatible = [...cards].filter(([ending]) => compatibleMemberSuffix(ending, suffix));
        if (!compatible.length) return incomplete;
        if (compatible.length === 1 && compatible[0][1] === balance) progressSuffix = compatible[0][0];
        if (progressSuffix && progressSuffix.length < suffix.length) {
          if (quarterlyCards.delete(compatible[0][0])) quarterlyCards.add(suffix);
          names.set(suffix, names.get(compatible[0][0]));
          progressSuffix = suffix;
          cards.delete(compatible[0][0]);
          cards.set(suffix, balance);
        }
      }
    }
  }

  const progress = quarterlyCards.has(progressSuffix) && quarterlyProgress(meter, capturedAt);
  const records = [...cards].map(([suffix, balance]) => ({
    program: CHASE.id,
    programName: CHASE.name,
    accountKey: `${CHASE.id}:${suffix}`,
    account: { memberSuffix: suffix, tier: null, status: null },
    points: { balance, lastActivity: null, expiresAt: null, expiresInferred: false },
    awards: [],
    sourcePage: 'overview',
    capturedAt,
    groupAt: capturedAt,
    chaseQuarterlyCard: quarterlyCards.has(suffix),
    // Left out when the row shows none: the stored name stays (store.js mergeRecord).
    ...(names.get(suffix) && { chaseCardName: names.get(suffix) }),
    ...(quarterlyCards.has(suffix) && suffix === progressSuffix && quarterlyCategories(meter, capturedAt)),
    ...(progress && suffix === progressSuffix && { chaseQuarterlyProgress: progress }),
  }));
  // activeCard: the card home shows (the selected one); none on the selector page.
  return { ok: true, records, activeCard: progressSuffix ?? null };
}

// Each card's account index a list read saw, as [ending, index]: from the list's own links ("Choose
// Freedom Flex (...0075)" → /home?AI=…); on home, whose chooser has none, from Chase's list of the
// other cards (json.otherAccounts) and, for the card home shows (activeCard), the one other index
// its page's links carry. Used for this run only, never kept.
function cardIndexes(read, activeCard) {
  const indexes = [];
  const add = (ending, index) => {
    if (/^\d{4,5}$/.test(ending ?? '') && /^\d+$/.test(index ?? '') && !indexes.some(([known]) => known === ending)) indexes.push([ending, index]);
  };
  const unnamed = new Set();
  for (const { label, href } of read?.links || []) {
    const index = String(href).match(/[?&]AI=(\d+)/)?.[1];
    const ending = String(label).match(new RegExp(MASKED_CARD, 'i'))?.[1];
    if (ending) add(ending, index);
    else if (index) unnamed.add(index);
  }
  for (const { shortAccountNumber, accountIndex } of read?.json?.otherAccounts || []) add(String(shortAccountNumber ?? ''), String(accountIndex ?? ''));
  const rest = [...unnamed].filter((index) => !indexes.some(([, known]) => known === index));
  if (activeCard && rest.length === 1) add(activeCard, rest[0]);
  return indexes;
}

// What a run reads after a list read (programs.js followUp): the home of each card with quarterly
// 5% categories (Freedom Flex or Freedom) whose progress the page did not show (another card, or
// none, is selected), each with its card (parseChasePage's followCard), and then the selected
// card's home again, so Chase keeps the card the user had chosen. On the selector page no card was
// chosen yet: the last one read stays selected. Null when there is nothing to read, and after such
// a home's own read.
// After those, each Sapphire Preferred's benefits on chase.com, for its hotel credit, when a read is
// due (chase-benefits.js hotelCreditDue): opened by the account index of the card's own list link,
// used for this run only, and the credit's tile clicked open (`open`). Reading chase.com leaves the
// card chosen on Ultimate Rewards as it was, so it needs no way back.
// read: readPage's result (its card links); parsed: parseChasePage's; saved: the cards as saved by
// this read, with what earlier reads stored (their names and hotel credits); today: the local date.
export function chaseQuarterlyReads({ read, parsed, saved = [], today = null }) {
  if (parsed?.cardOnly) return null;
  const indexes = cardIndexes(read, parsed?.activeCard);
  const indexOf = (suffix) => indexes.find(([ending]) => compatibleMemberSuffix(ending, suffix))?.[1] ?? null;
  const linkOf = (suffix) => (indexOf(suffix) ? `${CHASE_ORIGIN}/home?AI=${indexOf(suffix)}` : null);
  const quarterly = (parsed?.records || []).filter((record) => record.chaseQuarterlyCard && !record.chaseQuarterlyProgress)
    .map((record) => ({ url: linkOf(record.account.memberSuffix), card: record.account.memberSuffix })).filter(({ url }) => url);
  const benefits = saved.filter((record) => record.program === CHASE.id && listed(record) && hasHotelCredit(record.chaseCardName) &&
    hotelCreditDue(record.credits?.chaseHotelCredit, today))
    .map((record) => {
      const index = indexOf(record.account.memberSuffix);
      return index && { url: chaseBenefitsUrl(index), card: record.account.memberSuffix, page: 'benefits', open: true };
    }).filter(Boolean);
  if (!quarterly.length && !benefits.length) return null;
  const back = quarterly.length && parsed.activeCard ? linkOf(parsed.activeCard) : null;
  return { pages: [...quarterly, ...benefits], back: back && back !== quarterly.at(-1).url ? back : null };
}

// Ultimate Rewards points don't expire while the account is open:
// https://www.chase.com/personal/credit-cards/education/rewards-benefits/best-way-chase-points
export const chase = {
  id: CHASE.id,
  name: CHASE.name,
  site: 'ultimaterewardspoints.chase.com',
  origins: CHASE.origins,
  visitOrigins: CHASE.visitOrigins,
  // Signing in again reads the very tab the user signed in, once it shows the card list or a card's
  // home (background/login-wait.js): in a background tab the list renders late or not at all (see
  // foregroundRead). Chase signs in on another host, so the tab leaving the rewards site is the
  // sign-out a wait for another sign-in waits for.
  signInTab: {
    name: 'Chase', page: isChaseAccountPage, site: isChaseRewardsUrl,
    get wrongPage() { return t('请先切到 Chase Ultimate Rewards 的账户列表或积分首页。'); },
  },
  openUrl: CHASE.selectorUrl,
  isSiteUrl: isChaseReadPage,
  isAccountPage: isChaseReadPage,
  // matches: a card's benefits on chase.com too, which the follow-up reads (a read counts only a
  // program's pages as account pages).
  pages: [{ page: 'overview', label: 'Ultimate Rewards', url: CHASE.selectorUrl, matches: isChaseReadPage }],
  // more: the other kind of page it picks, each Sapphire Preferred's benefits (its hotel credit).
  followUp: { page: 'quarterly', get label() { return t('Freedom 季度进度'); }, pick: chaseQuarterlyReads, parts: ['quarterly'],
    more: [{ page: 'benefits', get label() { return t('Sapphire 酒店额度'); }, parts: ['chaseHotelCredit'] }] },
  // In a background tab Chase's own components (mds-*, the card list among them) render late or
  // not at all (November 2026): the selector page's list took 11 seconds or never showed, and on
  // home the Choose account panel stayed empty, while the page's balance and quarterly tracker did
  // show. A read the user asked for is made in front, so the card list and the Freedom Flex / Freedom homes
  // can be read. The scheduled refresh stays in the background.
  foregroundRead: true,
  readOptions: chaseReadOptions,
  signedIn: chaseSignedIn,
  parse: parseChasePage,
  // A visit reads the page in place, never in a background tab (chase.js chaseVisitInPlace).
  visitInPlace: chaseVisitInPlace,
  preferOpenTab: true,
  groupsCards: true,
  cardName: (record) => record.chaseCardName ?? null,
  creditParts: ['chaseHotelCredit'],
  tracksAwards: false,
  pointsNeverExpire: true,
  get pointsNeverExpireLabel() { return t('账户正常开放期间不过期'); },
};
