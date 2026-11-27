// The parts of an account card the user can turn off, in the card's "…" › 调整显示内容. A part
// turned off (its key in record.hidden) is left off the card, the summary at the top, the toolbar
// count, reminders and the change summary. A page read only for parts that are all
// off is not opened (programs.js page.parts, followUp.parts): what it showed last is kept, so turning
// the part back on shows that at once, marked as old until the next read. A part read on a page that
// is read anyway (an account's first page) stays up to date. Everything is shown until the user
// turns it off: there are no defaults to keep up.
//
// Keys: 'points'; a declared balance's key under record.credits (programs.js balances: 'travelBank',
// 'biltCash', ...), which covers its dated entries too, and so does a credit that is a part of its
// own (programs.js creditParts: 'chaseHotelCredit'); 'progress' (tier progress); 'quarterly' (a
// card's quarter: Chase's or Discover's 5%, BofA's choice category and spending); 'amexCredits'
// (Amex's monthly credits); 'awards' (the card's list: the awards, and the dated entries of credits
// with no balance of their own, such as United's travel credits and Club passes).

import { compatibleMemberSuffix } from './member-suffix.js';
import { programById } from './programs.js';

export const sectionShown = (record, key) => !record?.hidden?.includes(key);

// The part a credit under record.credits belongs to: its own, for a declared balance or a credit
// part; else the list's.
function creditSection(record) {
  const program = programById(record?.program);
  const own = new Set([...(program?.balances || []).map(({ key }) => key), ...(program?.creditParts || [])]);
  return (key) => (own.has(key) ? key : 'awards');
}

const QUARTERLY_FIELDS = ['chaseQuarterlyProgress', 'chaseQuarterlyCategories', 'discoverQuarterly', 'boaSpending', 'boaChoiceCategory'];

// A record as the user tracks it, its hidden parts taken out. hidden: whose choice to apply (a read's
// before is judged by the choice the after carries).
export function shownRecord(record, hidden = record?.hidden) {
  if (!record || !hidden?.length) return record;
  const off = new Set(hidden);
  const shown = { ...record };
  if (off.has('points')) delete shown.points;
  if (off.has('progress')) {
    delete shown.tierProgress;
    delete shown.premierProgress;
  }
  if (off.has('quarterly')) for (const field of QUARTERLY_FIELDS) delete shown[field];
  if (off.has('amexCredits')) delete shown.amexCredits;
  if (off.has('awards')) shown.awards = [];
  const section = creditSection(record);
  if (shown.credits) shown.credits = Object.fromEntries(Object.entries(shown.credits).filter(([key]) => !off.has(section(key))));
  return shown;
}

// Whether a page read only for some parts of a card (programs.js page.parts) is still wanted for this
// account: not once the user turned all of them off. Without a record (an account not saved yet),
// every page is.
export const pageWanted = (record, parts) => !record || !parts?.length || parts.some((key) => sectionShown(record, key));

// The follow-up pages (programs.js followUp: a card's own page, picked from what the first page
// showed) still wanted: a page for a card whose parts it is read for are all off is left out. saved:
// the records as the read left them. `back`, which puts the site back on the card it showed, stays
// only while a page of followUp's own kind (the one that moves it to another card) is left.
export function wantedFollow(program, follow, saved = []) {
  if (!follow?.pages?.length) return follow ?? null;
  const partsOf = (pageId) => (pageId ? program.followUp.more?.find((more) => more.page === pageId) : program.followUp)?.parts;
  const recordOf = (card) => saved.find((record) => record.program === program.id && card &&
    record.account?.memberSuffix && compatibleMemberSuffix(record.account.memberSuffix, card));
  const pages = follow.pages.filter(({ card, page }) => pageWanted(recordOf(card), partsOf(page)));
  if (!pages.length) return null;
  const moved = pages.filter(({ page }) => !page);
  return { ...follow, pages, back: moved.length && follow.back !== moved.at(-1).url ? follow.back : null };
}

// Every dated entry (awards.js rewardEntries), each with the part it belongs to.
export function sectionEntries(record) {
  const section = creditSection(record);
  return [
    ...(record?.awards || []).map((award) => ({ ...award, section: 'awards' })),
    ...Object.entries(record?.credits || {}).flatMap(([key, credit]) => (credit.entries || []).map((entry) => ({ ...entry, section: section(key) }))),
  ];
}

// Whether a metric of the account's history (lib/series.js) belongs to a part the user shows: the
// points, the tier progress, a credit's part. The tier itself is always shown.
export function metricShown(record, metric) {
  if (metric === 'tier') return true;
  if (metric === 'points') return sectionShown(record, 'points');
  if (metric.startsWith('credit:')) return sectionShown(record, creditSection(record)(metric.slice('credit:'.length)));
  return sectionShown(record, 'progress');
}
