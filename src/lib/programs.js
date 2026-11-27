// The loyalty programs AwardOwl supports, and everything the background and popup need
// to know about each one. Pure: no chrome.* here. Each program is defined in its own module, next
// to its parser (src/lib/hyatt.js exports `hyatt`, …); this file lists them, says below what a
// program declares, and answers what shared code asks of them.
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
//                 ({ key, label, changeLabel?, money?, entriesCoverBalance? }).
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
// signInTab:      { name, page(url), site(url), wrongPage }: signing in again reads the tab the user
//                 signs in, once it shows one of the `page`s, in place of opening the program's pages
//                 (background/login-wait.js); the tab leaving `site` is a sign-out. name: the program
//                 as its messages say it; wrongPage: why "我已登录" can't read the tab in front.
// refreshOnVisit: false for a site a visit never reads, in place or in a background tab: it is read
//                 only when the user asks (background/auto.js registers no visit script there).

import { aeroplan } from './aeroplan.js';
import { alaska } from './alaska.js';
import { american } from './american.js';
import { amex } from './amex.js';
import { bilt } from './bilt.js';
import { boa } from './boa.js';
import { cathay } from './cathay.js';
import { chase } from './chase.js';
import { delta } from './delta.js';
import { discover } from './discover.js';
import { hilton } from './hilton.js';
import { hyatt } from './hyatt.js';
import { ihg } from './ihg.js';
import { jal } from './jal.js';
import { marriott } from './marriott.js';
import { united } from './united.js';

export const PROGRAMS = [hyatt, marriott, hilton, ihg, united, delta, american, alaska, aeroplan, cathay, jal, bilt, chase, discover, boa, amex];
export const ALL_ORIGINS = PROGRAMS.flatMap((p) => p.origins);
export function selectedPrograms(settings) {
  const ids = Array.isArray(settings?.syncPrograms) ? settings.syncPrograms : [];
  return PROGRAMS.filter((program) => ids.includes(program.id));
}
export const programFor = (url) => PROGRAMS.find((p) => p.isSiteUrl(url)) || null;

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
