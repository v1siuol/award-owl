import { compatibleMemberSuffix } from './member-suffix.js';

const CHASE_ORIGIN = 'https://ultimaterewardspoints.chase.com';

export const CHASE = {
  id: 'chase',
  name: 'Chase Ultimate Rewards',
  origins: [`${CHASE_ORIGIN}/*`],
  selectorUrl: `${CHASE_ORIGIN}/account-selector`,
  overviewUrl: `${CHASE_ORIGIN}/home`,
};

export const CHASE_LOGIN_KEY = 'chaseLogin';
export const CHASE_LOGIN_ALARM = 'chase-login';
export const CHASE_LOGIN_ACTION = { type: 'chase-login', label: '前往 Chase 官网', detail: '打开 ultimaterewardspoints.chase.com，完成登录后自动读取可用积分。' };

function chasePath(url) {
  if (!url) return null;
  try {
    const page = new URL(url);
    return page.origin === CHASE_ORIGIN ? page.pathname.toLowerCase().replace(/\/$/, '') : null;
  } catch {
    return null;
  }
}

export const isChaseAccountPage = (url) => ['/account-selector', '/home'].includes(chasePath(url));
// Older captures already share a timestamp across the cards saved from one list.
export const chaseAccountGroup = (record) => record.program === CHASE.id ? record.chaseGroupAt ?? record.capturedAt : null;

// The selector shows one "pts" balance per masked card: "Freedom Flex (...0075)" then "1,250 pts",
// or (the list Chase shows since November 2026) "Available Points: 1,250 pts" under the card, and
// "…, Freedom Flex (...0075), Available Points: 1,250 pts" in the row's screen-reader text. Home
// shows the active card's "Available points" near its heading and also lists pending points and
// transactions.
const MASKED_CARD = String.raw`(?:\.{2,}|…|[•●*x]{2,}|ending in)\s*(\d{4,5})(?!\d)\s*\)?`;
const AMOUNT = String.raw`[-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?![\d,.])`;
const AVAILABLE = String.raw`available\s+points`;
const SUMMARY = String.raw`${MASKED_CARD}\s+(?:(${AMOUNT})\s+${AVAILABLE}\b|${AVAILABLE}\s*:?\s+(${AMOUNT})(?!\s+pending\s+points\b))`;
const SELECTOR = String.raw`${MASKED_CARD}\s*(?:[,|]\s*)?(?:${AVAILABLE}\s*:?\s*)?(${AMOUNT})\s*(?:pts|(?:available\s+)?points)\b(?!\s+pending\b)`;

const CHOOSE_ACCOUNT = 'card-selector button.card-selector-button[wa_lnk="cc_cardselector_open"]';
const NAV_HEADER = 'ur-nav-header nav-header';
const CHOOSER_BALANCE = String.raw`${AMOUNT}\s*pts\b`;
const CARD_LIST = 'chase-accounts';
const selectorList = {
  id: CARD_LIST, host: '.card-section, main fieldset',
  row: 'li.list-item--navigational, label:has(input[type="radio"][name="account"])', text: SELECTOR,
};
export const chaseSignedIn = { selector: 'ur-nav-header[data-displayed-balance]', text: `^${AMOUNT}$`, attribute: 'data-displayed-balance' };

export function chaseReadOptions(url) {
  const path = chasePath(url);
  // Chase draws its card list inside web components (open shadow roots), which body.innerText
  // leaves out: deepText adds their text.
  const options = { ready: { text: path === '/account-selector' ? SELECTOR : SUMMARY }, snapshotReadyText: true, deepText: true, expand: false };
  if (path !== '/home') return { ...options, snapshotList: selectorList };
  return {
    ...options,
    ready: { ...options.ready, selector: CHOOSE_ACCOUNT, selectorText: CHOOSER_BALANCE, shadowHost: NAV_HEADER },
    open: [{
      selector: CHOOSE_ACCOUNT, text: CHOOSER_BALANCE, shadowHost: NAV_HEADER, optional: true,
      waitFor: 'mds-slide-in-panel-modal[data-is-mds-modal-render-target="true"]',
      panelTitle: '^Choose account$', titleSelector: '[role="dialog"] [id="-heading"]',
      close: 'button.mds-slide-in-panel__icon-button--close', closeText: '^Close$',
      snapshot: {
        id: CARD_LIST, host: '.card-list mds-list[list-type="quick-select"]',
        row: 'li, [role="listitem"]:not(li *), [role="option"]:not(li *)',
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

export function parseChasePage({ url, textMatches = [], sectionMatches, capturedAt = new Date().toISOString() }) {
  const unavailable = { ok: false, reason: 'balance-unavailable', error: 'Chase 积分页面还没显示可用积分。' };
  const incomplete = { ok: false, reason: 'card-list-incomplete', error: '没能读全 Chase 卡片。请打开 Chase 账户列表，等所有卡片的可用积分显示后再试。' };
  const path = chasePath(url);
  if (path !== '/home' && path !== '/account-selector') return unavailable;
  const list = sectionMatches?.[CARD_LIST] || [];
  if (!list.length) return textMatches.length ? incomplete : unavailable;
  const cards = balancesFrom(list.filter(Boolean), SELECTOR);
  // One match per physical row. If two rows share an ending, or a row has no
  // available balance, saving the other rows would make the total incomplete.
  if (cards.size !== list.length) return incomplete;

  if (path === '/home') {
    const home = balancesFrom(textMatches, SUMMARY);
    const [active] = home;
    if (home.size === 1 && active[1] != null) {
      const [suffix, balance] = active;
      if (cards.has(suffix)) cards.set(suffix, balance);
      else {
        const compatible = [...cards].filter(([ending]) => compatibleMemberSuffix(ending, suffix));
        if (!compatible.length) return incomplete;
        if (compatible.length === 1 && compatible[0][0].length < suffix.length && compatible[0][1] === balance) {
          cards.delete(compatible[0][0]);
          cards.set(suffix, balance);
        }
      }
    }
  }

  const records = [...cards].map(([suffix, balance]) => ({
    program: CHASE.id,
    programName: CHASE.name,
    accountKey: `${CHASE.id}:${suffix}`,
    account: { memberSuffix: suffix, tier: null, status: null },
    points: { balance, lastActivity: null, expiresAt: null, expiresInferred: false },
    awards: [],
    sourcePage: 'overview',
    capturedAt,
    chaseGroupAt: capturedAt,
  }));
  return { ok: true, records };
}
