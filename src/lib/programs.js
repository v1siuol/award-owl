import { amex } from './amex.js';
import { boa } from './boa.js';
// The loyalty programs AwardOwl supports, and everything the background and popup need
// to know about each one. Pure: no chrome.* here.
//
// pages:       the account pages a refresh opens, in order. The first one must carry the
//              account header; a refresh stops there if it fails (usually signed out).
//              Optional per page: requiresOverviewMember, shouldVisit(record),
//              returnsToAccount (a note when the site sends the tab back to
//              an account page because this page has nothing to show), parts (the parts of the
//              card the page is read for: skipped for an account that turned them all off,
//              sections.js; never on the first page, which says whose account it is), foreground
//              (the page renders only in a visible tab: the run is made in front while a stored
//              account still wants the page; background/capture.js readsInFront), via(url) (an address the site may send the
//              tab to first, and leaves for the page by itself: the run waits a few seconds for
//              the tab to move on before it reads).
// followUp:    { page, label, pick({ read, parsed }), matches?, via?, open? }: pages a run reads after its first, in its
//              own tab, picked from what the first one showed: pick gives { pages: [{ url, card }],
//              back } (read each page for its card, passed to parse as followCard, with nothing
//              opened on it unless `open`; then load back without reading it) or null; via as for pages. Chase: each Freedom Flex
//              or Freedom card's home, for its quarterly progress, then the card that was selected.
//              Discover: each Discover card's rewards page on Capital One, for its 5% calendar.
//              BoA: each Customized Cash Rewards card's Rewards page, with its spending progress opened.
//              A picked page may carry { page, open }: one of followUp.more's kinds of page, and
//              whether to open what its read options say (Chase: a Sapphire Preferred's benefits).
//              pick also gets saved (the records as the read left them) and today.
// readOptions: what readPage should wait for and click on a given page (contract: read-options.js).
// signedIn:    a selector whose text is the member's name when signed in, and says
//              "Sign In / Join" when not.
//              Optional signedOut: a selector only a signed-out page has (Aeroplan's "Sign in" header),
//              which ends a wait for signed-out early (never one for a sign-in, login-wait.js).
//
// Optional hooks, so shared code never asks which program it is looking at:
// balances:       money or counts kept under record.credits besides the points balance; expiryNote:
//                 { text, tip } under a non-zero balance whose expiry the site does not show
//                 ({ key, label, changeLabel?, exportType, money?, entriesCoverBalance? }).
// tracksPoints:   false for cards that only track quarterly cashback, with no points box.
// creditParts:    keys under record.credits that are not balances but a part of the card the user
//                 can turn off on its own (sections.js): Chase's hotel credit.
// openTabBalance: read the points balance from an account page the user already has open when
//                 the background tab could not ({ note, replacesWarning }).
// preferOpenTab: for a single-page program, try an already open account page first.
// anchors:        [{ id, selector }]: the page markers the parser reads, counted on every page for the
//                 debug log (read-options.js), so a renamed marker shows up as a count of 0.
// visitOrigins:   the host patterns whose visits are watched, when not all of `origins` (Chase:
//                 its Ultimate Rewards site, not chase.com's banking pages).
// visitInPlace(url): what a visit to `url` reads in the user's own tab: options for the capture
//                 ({} for none), or null when it reads nothing there. A program with it never has a
//                 visit read in a background tab (background/auto.js). Without it, a visit reads an
//                 account page in place when it needs nothing opened, else in a background tab.
// groupsCards:    one sign-in holds several cards, read together from one list (Chase's card list,
//                 BofA's accounts overview, Capital One's summary). The cards saved from one list read
//                 share record.groupAt: they are one sign-in (signed-in.js) and one card in the popup.
// cardName(record): the card's name on its line in that card, or null.
// refreshOnVisit: false for a site a visit never reads, in place or in a background tab: it is read
//                 only when the user asks (background/auto.js registers no visit script there).

import { AEROPLAN, AEROPLAN_ANCHORS, aeroplanReadOptions, aeroplanSignedIn, isAeroplanAccountPage, isAeroplanActivity, isAeroplanElite,
  isAeroplanEUpgrades, isAeroplanOverview, isAeroplanUrl, parseAeroplanPage } from './aeroplan.js';
import { ALASKA, alaskaReadOptions, alaskaSignedIn, isAlaskaOverview, isAlaskaUrl, isAlaskaWallet, parseAlaskaPage } from './alaska.js';
import { AMERICAN, americanReadOptions, americanSignedIn, isAmericanOverview, isAmericanTravelCredits,
  isAmericanUrl, parseAmericanPage } from './american.js';
import {
  BILT, BILT_MEMBER_ID, isBiltActivityPage, isBiltProfilePage, isBiltProfileWaypoint, isBiltStatusPage, isBiltUrl, isBiltWalletPage,
  parseBiltPage,
} from './bilt.js';
import { CATHAY, CATHAY_ANCHORS, cathayReadOptions, cathaySignedIn, isCathaySummary, isCathayUrl, parseCathayPage } from './cathay.js';
import { CHASE, chaseQuarterlyReads, chaseReadOptions, chaseSignedIn, chaseVisitInPlace, isChaseAccountPage, isChaseReadPage,
  parseChasePage } from './chase.js';
import { DELTA, deltaReadOptions, deltaSignedIn, isDeltaCertificates, isDeltaOverview, isDeltaUrl, parseDeltaPage } from './delta.js';
import { DISCOVER, discoverQuarterlyReads, discoverReadOptions, discoverSignedIn, isDiscoverOverview, isDiscoverQuarterly, isDiscoverUrl,
  isDiscoverWaypoint, parseDiscoverPage } from './discover.js';
import { HILTON, hiltonReadOptions, hiltonSignedIn, isHiltonAccountPage, isHiltonUrl, parseHiltonPage } from './hilton.js';
import { HYATT, isAccountOverviewPage, isActivityPage, isAwardsPage, isHyattUrl, parseHyattPage } from './hyatt.js';
import { IHG, ihgReadOptions, ihgSignedIn, isIhgActivityPage, isIhgAwardsPage, isIhgElite,
  isIhgOverviewPage, isIhgProgressPage, isIhgUrl, parseIhgPage } from './ihg.js';
import { JAL, JAL_ANCHORS, isJalAccountPage, isJalMileage, isJalSignInHop, isJalStatement, isJalUrl, jalReadOptions, jalSignedIn,
  parseJalPage } from './jal.js';
import { MARRIOTT, MARRIOTT_BALANCE_MISSING, MARRIOTT_POINTS_BALANCE, isMarriottUrl, isOverviewPage, parseMarriottPage } from './marriott.js';
import {
  UNITED, UNITED_SIGNED_IN_SELECTOR, isUnitedAccountPage, isUnitedPlusPointsPage, isUnitedTravelBankPage,
  isUnitedUrl, needsPlusPointsPage, parseUnitedPage, unitedReadOptions,
} from './united.js';
import { t } from './i18n.js';

// Points: World of Hyatt terms, "Loss of Points" › (a) Inactivity: 24 months without earning or
// redeeming. A free night redemption alone does not count; holding a Hyatt credit card keeps points
// (AwardOwl can't tell whether the member has one, so it still infers and reminds).
const hyatt = {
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

// Points: 24 months without qualifying activity; Marriott shows the date itself (.points-subheader).
const marriott = {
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

// Points: 24 months without qualifying activity (eligible stays, earning or buying points, donating
// through Hilton's programs). https://www.hilton.com/en/hilton-honors/terms/
const hilton = {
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

// Points: never expire while elite; a Club member's after 12 months without earning or redeeming
// (a credit card free night is not activity). https://www.ihg.com/content/us/en/customer-care/member-tc
const ihg = {
  id: IHG.id,
  name: IHG.name,
  site: 'ihg.com',
  origins: IHG.origins,
  openUrl: IHG.overviewUrl,
  isSiteUrl: isIhgUrl,
  isAccountPage: (url) => isIhgOverviewPage(url) || isIhgAwardsPage(url) || isIhgActivityPage(url) || isIhgProgressPage(url),
  pages: [
    { page: 'overview', label: 'Overview', url: IHG.overviewUrl, matches: isIhgOverviewPage },
    { page: 'awards', label: 'Free Nights', url: IHG.freeNightsUrl, matches: isIhgAwardsPage, requiresOverviewMember: true, parts: ['awards'] },
    { page: 'progress', label: 'Earning Summary', url: IHG.progressUrl, matches: isIhgProgressPage, requiresOverviewMember: true,
      parts: ['progress'] },
    { page: 'activity', label: 'Account Activity', url: IHG.activityUrl, matches: isIhgActivityPage, requiresOverviewMember: true,
      parts: ['points'], shouldVisit: (record) => record?.account?.tier === 'Club Member' && !record.points?.expiresAt },
  ],
  readOptions: ihgReadOptions,
  signedIn: ihgSignedIn,
  parse: parseIhgPage,
  pointsNeverExpire: isIhgElite,
  get pointsNeverExpireLabel() { return t('精英会籍期间不过期'); },
  inferredNote: (date) => t('Club 会员最近一次赚分或兑分 {date} + 12 个月。使用信用卡免房券不计入。', { date }),
  get inactivityRule() { return t('Club 会员连续 12 个月没有赚分或兑分，积分才会过期'); },
  get pointsNote() { return t('Club 会员连续 12 个月没有赚分或兑分，积分才会过期。精英会员在保有精英会籍期间积分不过期。'); },
};

// Miles never expire: https://ir.united.com/news-releases/news-release-details/united-airlines-announces-mileageplus-miles-never-expire
// Credits that need a confirmation number or PIN are looked up at https://www.united.com/en/us/fly/travel/credit.html
const united = {
  id: UNITED.id,
  name: UNITED.name,
  site: 'united.com',
  origins: UNITED.origins,
  openUrl: UNITED.overviewUrl,
  isSiteUrl: isUnitedUrl,
  isAccountPage: isUnitedAccountPage,
  pages: [
    { page: 'overview', label: 'My United', url: UNITED.overviewUrl, matches: isUnitedAccountPage },
    { page: 'travel-bank', label: 'TravelBank', url: UNITED.travelBankUrl, matches: isUnitedTravelBankPage,
      requiresOverviewMember: true, parts: ['travelBank'] },
    { page: 'plus-points', label: 'PlusPoints', url: UNITED.plusPointsUrl, matches: isUnitedPlusPointsPage,
      requiresOverviewMember: true, parts: ['plusPoints'], shouldVisit: needsPlusPointsPage,
      get returnsToAccount() { return t('United 未显示此账户的 PlusPoints 明细。'); } },
  ],
  readOptions: unitedReadOptions,
  // Account pages can be refreshed directly. The homepage requires a confirmed signed-in header.
  signedIn: { selector: UNITED_SIGNED_IN_SELECTOR },
  anchors: [['miles', 'MileageBalance__totalMiles--'], ['member', 'accountSummary__mpNumber--'],
    ['status', 'accountSummary__statusLevelMobile--'], ['badge', 'AccountSummaryDetails-Badge-badge__badge--']]
    .map(([id, cls]) => ({ id, selector: `[class*="${cls}"]` })),
  parse: parseUnitedPage,
  tracksAwards: false,
  balanceWord: '里程', // as written in Chinese, for what the popup translates itself
  get balanceLabel() { return t(this.balanceWord); },
  pointsNeverExpire: true,
  balances: [
    { key: 'travelBank', get label() { return t('TravelBank 总余额'); }, get changeLabel() { return t('TravelBank 余额'); }, exportType: 'travel-bank-balance',
      money: true, entriesCoverBalance: true },
    { key: 'plusPoints', label: 'PlusPoints', exportType: 'plus-points-balance' },
  ],
};

// SkyMiles never expire: https://www.delta.com/us/en/skymiles/program-resources/program-rules
// Medallion (MQD, Dec 31): https://www.delta.com/us/en/skymiles/medallion-program/how-to-qualify
// Companion Certificate (its deadline is for completing travel): https://www.delta.com/us/en/booking-information/companion-certificates
const delta = {
  id: DELTA.id,
  name: DELTA.name,
  site: 'delta.com',
  origins: DELTA.origins,
  openUrl: DELTA.overviewUrl,
  isSiteUrl: isDeltaUrl,
  isAccountPage: (url) => isDeltaOverview(url) || isDeltaCertificates(url),
  pages: [
    { page: 'overview', label: 'My SkyMiles', url: DELTA.overviewUrl, matches: isDeltaOverview },
    // Delta's certificate wallet can stay unrendered in an inactive tab: read in front, unless every
    // stored account turned its award list off.
    { page: 'awards', label: 'Certificates, eCredits & Vouchers', url: DELTA.certificatesUrl, matches: isDeltaCertificates, requiresOverviewMember: true,
      parts: ['awards'], foreground: true },
  ],
  readOptions: deltaReadOptions,
  signedIn: deltaSignedIn,
  parse: parseDeltaPage,
  balanceWord: '里程', // as written in Chinese, for what the popup translates itself
  get balanceLabel() { return t(this.balanceWord); },
  pointsNeverExpire: true,
};

// AAdvantage: miles expire after 24 months without activity; Loyalty Points qualify from March 1 to
// the end of February. https://www.aa.com/pubcontent/en_US/aadvantage-program/answers-support/aadvantage-faq.html
// Travel credits: https://www.aa.com/web/i18n/customer-service/payment-options/travel-credit.html
const american = {
  id: AMERICAN.id,
  name: AMERICAN.name,
  site: 'aa.com',
  origins: AMERICAN.origins,
  openUrl: AMERICAN.overviewUrl,
  isSiteUrl: isAmericanUrl,
  isAccountPage: (url) => isAmericanOverview(url) || isAmericanTravelCredits(url),
  pages: [
    { page: 'overview', label: 'Account summary', url: AMERICAN.overviewUrl, matches: isAmericanOverview },
    { page: 'awards', label: 'Travel credit', url: AMERICAN.travelCreditsUrl, matches: isAmericanTravelCredits, requiresOverviewMember: true, parts: ['awards'] },
  ],
  readOptions: americanReadOptions,
  signedIn: americanSignedIn,
  parse: parseAmericanPage,
  balanceWord: '里程', // as written in Chinese, for what the popup translates itself
  get balanceLabel() { return t(this.balanceWord); },
  get inactivityRule() { return t('连续 24 个月没有赚里程或用里程，里程才会过期'); },
  get pointsNote() { return t('AAdvantage 账户总览会显示最早的里程到期日。点卡片上的刷新图标更新。'); },
};

// Atmos Rewards status (Status Points, Dec 31): https://news.alaskaair.com/loyalty/atmos-rewards-2026-expanded-status-earning-bew-partnerships-and-exclusive-perks-announced/
// Discount and companion fares: https://www.alaskaair.com/shared/tips/AboutDiscountCodes.aspx
const alaska = {
  id: ALASKA.id,
  name: ALASKA.name,
  site: 'alaskaair.com',
  origins: ALASKA.origins,
  openUrl: ALASKA.overviewUrl,
  isSiteUrl: isAlaskaUrl,
  isAccountPage: (url) => isAlaskaOverview(url) || isAlaskaWallet(url),
  pages: [
    { page: 'overview', label: 'Atmos Rewards Account Overview', url: ALASKA.overviewUrl, matches: isAlaskaOverview },
    // Wallet holds both the Wallet balance and the certificates and credits listed.
    { page: 'awards', label: 'Wallet', url: ALASKA.walletUrl, matches: isAlaskaWallet, requiresOverviewMember: true, parts: ['alaskaWallet', 'awards'] },
  ],
  readOptions: alaskaReadOptions,
  signedIn: alaskaSignedIn,
  parse: parseAlaskaPage,
  pointsNeverExpire: true,
  balances: [{ key: 'alaskaWallet', get label() { return t('Wallet 可用余额'); }, get changeLabel() { return t('Wallet 余额'); }, exportType: 'alaska-wallet-balance', money: true }],
};

// Points expire after 18 months without earning, redeeming, donating, transferring or converting,
// except for Aeroplan Elite members and primary Aeroplan credit cardholders (TD, CIBC, Amex):
// https://www.aircanada.com/ca/en/aco/home/aeroplan/your-aeroplan/inactivity-policy.html
// Status (SQC, calendar year; Super Elite 125,000): https://www.aircanada.com/elite2026
// eUpgrade credits: https://www.aircanada.com/ca/en/aco/home/aeroplan/status/eupgrades.html
const aeroplan = {
  id: AEROPLAN.id,
  name: AEROPLAN.name,
  site: 'aircanada.com',
  origins: AEROPLAN.origins,
  openUrl: AEROPLAN.overviewUrl,
  isSiteUrl: isAeroplanUrl,
  isAccountPage: isAeroplanAccountPage,
  pages: [
    { page: 'overview', label: 'My Aeroplan', url: AEROPLAN.overviewUrl, matches: isAeroplanOverview },
    // Activity dates the points' expiry, which an Elite member's points don't have.
    { page: 'activity', label: 'Activity', url: AEROPLAN.activityUrl, matches: isAeroplanActivity, requiresOverviewMember: true,
      parts: ['points'], shouldVisit: (record) => !isAeroplanElite(record?.account?.tier) },
    // The eUpgrade credits are the card's list (credits.eUpgrades: passes by expiry date, no balance of their own).
    { page: 'eupgrades', label: 'eUpgrades', url: AEROPLAN.eUpgradesUrl, matches: isAeroplanEUpgrades, requiresOverviewMember: true,
      parts: ['awards'] },
  ],
  readOptions: aeroplanReadOptions,
  signedIn: aeroplanSignedIn,
  anchors: AEROPLAN_ANCHORS,
  parse: parseAeroplanPage,
  tracksAwards: false,
  pointsNeverExpire: isAeroplanElite,
  get pointsNeverExpireLabel() { return t('精英会籍期间不过期'); },
  inferredNote: (date) => t('最近一次积分活动 {date} + 18 个月。持有 Aeroplan 联名信用卡（主卡）的会员积分不过期。', { date }),
  get inactivityRule() { return t('连续 18 个月没有赚分、用分或转分，积分才会过期'); },
  get pointsNote() { return t('Aeroplan 不显示积分过期日：连续 18 个月没有积分活动才清零，精英会员和联名卡主卡持卡人不过期。点卡片上的刷新图标会按 Activity 里最近的记录推算。'); },
};

// Asia Miles stay active while the member earns or uses miles at least once every 18 months; the
// site shows no expiry date: https://www.cathaypacific.com/cx/en_US/membership/my-account/miles-and-points/membership-summary.html
// Status (Status Points, calendar year from 2027; Diamond Exec 2,400):
// https://www.cathaypacific.com/cx/en_US/membership/programme-update/programme-transition-2026.html
const cathay = {
  id: CATHAY.id,
  name: CATHAY.name,
  site: 'cathaypacific.com',
  origins: CATHAY.origins,
  openUrl: CATHAY.summaryUrl,
  isSiteUrl: isCathayUrl,
  isAccountPage: isCathaySummary,
  pages: [{ page: 'overview', label: 'Membership summary', url: CATHAY.summaryUrl, matches: isCathaySummary }],
  readOptions: cathayReadOptions,
  signedIn: cathaySignedIn,
  anchors: CATHAY_ANCHORS,
  parse: parseCathayPage,
  tracksAwards: false,
  balanceWord: '里程', // as written in Chinese, for what the popup translates itself
  get balanceLabel() { return t(this.balanceWord); },
  get inactivityRule() { return t('连续 18 个月没有赚里程或用里程，里程才会过期'); },
  get pointsNote() { return t('国泰不显示 Asia Miles 过期日：只要每 18 个月内赚过或用过一次里程，里程就一直有效。'); },
};

// JAL miles expire at the end of the 36th month after the month they were earned; Mileage Statement
// lists them by month, 37 months from this one (checked November 2026: 2026/11/30 to 2029/11/30).
// FLY ON status (FLY ON Points earned January to December decide the next year's level):
// https://www.jal.co.jp/jp/en/jalmile/flyon/status_conditions.html
const jal = {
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

// Status: https://support.biltrewards.com/hc/en-us/articles/5536520671117-How-do-you-earn-Bilt-Elite-Status
// Bilt Cash expires per amount, 12 months after the month it was earned (from October 2026), oldest
// first; bilt.com shows only the total, so it is kept as a balance with no reminder (expiryNote).
const bilt = {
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
  balances: [{ key: 'biltCash', label: 'Bilt Cash', exportType: 'bilt-cash-balance', money: true, expiryNote: {
    get text() { return t('到期日在 App 里'); },
    get tip() { return t('Bilt Cash 每笔在获得后第 12 个月的月底到期。bilt.com 网页只显示总额，不列每笔的到期日（Bilt App 的 Wallet 里有），所以插件不提醒 Bilt Cash 到期，请在 App 里查看。'); },
  } }],
  inferredNote: (date) => t('最近一次账户活动 {date} + 18 个月。只算交房租、Bilt 卡消费、兑换或转出积分、Bilt 抽奖；合作方送的积分不算。', { date }),
  get inactivityRule() { return t('连续 18 个月没有账户活动（交房租、Bilt 卡消费、兑换或转出积分），积分才会过期'); },
  get pointsNote() { return t('Bilt 不显示积分过期日：条款写的是 18 个月没有账户活动积分作废。点卡片上的刷新图标会按最近的消费、转点和兑换推算。'); },
};

// Ultimate Rewards points don't expire while the account is open:
// https://www.chase.com/personal/credit-cards/education/rewards-benefits/best-way-chase-points
const chase = {
  id: CHASE.id,
  name: CHASE.name,
  site: 'ultimaterewardspoints.chase.com',
  origins: CHASE.origins,
  visitOrigins: CHASE.visitOrigins,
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

const isDiscoverAccountPage = (url) => isDiscoverOverview(url) || isDiscoverQuarterly(url);
const discover = {
  id: DISCOVER.id,
  name: DISCOVER.name,
  site: 'myaccounts.capitalone.com',
  origins: DISCOVER.origins,
  openUrl: DISCOVER.overviewUrl,
  isSiteUrl: isDiscoverUrl,
  isAccountPage: isDiscoverAccountPage,
  // matches: the cards' rewards pages too, which the follow-up reads (a read counts only a program's
  // pages as account pages).
  pages: [{ page: 'overview', label: 'Account Summary', url: DISCOVER.overviewUrl, matches: isDiscoverAccountPage, via: isDiscoverWaypoint }],
  // Each Discover card's rewards page, for its 5% cash back calendar (discover.js discoverQuarterlyReads).
  followUp: { page: 'quarterly', label: '5% Cash Back Calendar', pick: discoverQuarterlyReads, matches: isDiscoverQuarterly, parts: ['quarterly'],
    via: (url) => isDiscoverWaypoint(url) || isDiscoverOverview(url) },
  readOptions: discoverReadOptions,
  signedIn: discoverSignedIn,
  parse: parseDiscoverPage,
  balances: [{ key: 'discoverRewards', label: 'Discover Rewards', exportType: 'discover-rewards-balance', money: true }],
  groupsCards: true,
  cardName: (record) => record.cardName ?? null,
  tracksAwards: false,
  tracksPoints: false,
};

export const PROGRAMS = [hyatt, marriott, hilton, ihg, united, delta, american, alaska, aeroplan, cathay, jal, bilt, chase, discover, boa, amex];
export const ALL_ORIGINS = PROGRAMS.flatMap((p) => p.origins);
export function selectedPrograms(settings) {
  const ids = Array.isArray(settings?.syncPrograms) ? settings.syncPrograms : [];
  return PROGRAMS.filter((program) => ids.includes(program.id));
}
export const programFor = (url) => PROGRAMS.find((p) => p.isSiteUrl(url)) || null;

// Whether `url` falls under one of these host permission patterns ("https://*.hyatt.com/*").
export function matchesOrigins(url, origins) {
  let page;
  try {
    page = new URL(url);
  } catch {
    return false;
  }
  return origins.some((origin) => {
    const [, scheme, host] = origin.match(/^(\w+):\/\/([^/]+)\//) || [];
    if (!scheme || page.protocol !== `${scheme}:`) return false;
    return host.startsWith('*.') ? page.hostname === host.slice(2) || page.hostname.endsWith(host.slice(1)) : page.hostname === host;
  });
}
// The program whose site permission covers `url`: any of its pages, not only the ones it reads
// (Chase's isSiteUrl, say, knows only its two balance pages).
export const programForOrigin = (url) => PROGRAMS.find((p) => matchesOrigins(url, p.origins)) || null;
export const programById = (id) => PROGRAMS.find((p) => p.id === id) || null;

export function canSyncProgram(settings, id) {
  return Boolean(settings?.syncPrograms?.includes(id));
}
export const syncablePrograms = (settings) => PROGRAMS.filter((program) => canSyncProgram(settings, program.id));
export function pointsExpiryExempt(program, tier, points) {
  if (points?.expiryExempt === true) return true;
  const rule = program?.pointsNeverExpire;
  return typeof rule === 'function' ? rule(tier) : rule === true;
}
// The sign-in a card belongs to, for a program whose sign-in holds several cards (groupsCards): the
// list read that saved it (a card saved without one is its own). Null for other programs.
export function accountGroup(record) {
  if (!programById(record?.program)?.groupsCards) return null;
  return `${record.program}@${record.groupAt ?? record.capturedAt ?? record.accountKey}`;
}
// An award list the user turned off is not read (sections.js), so its date says nothing.
export const lastRefreshAt = (record) => (programById(record.program)?.tracksAwards === false || record.hidden?.includes('awards')
  ? record.capturedAt : record.awardsCapturedAt);
