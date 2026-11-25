// The parts of an account card the user can turn off, in the card's "…" › 调整显示内容. A part
// turned off (its key in record.hidden) is left off the card, the summary at the top, the toolbar
// count, reminders, the change summary and the CSV export. It is still read and kept (but for tier
// progress, whose own pages are skipped: programs.js progressOnly), so turning it back on shows it
// at once. Everything is shown until the user turns it off: there are no defaults to keep up.
//
// Keys: 'points'; a declared balance's key under record.credits (programs.js balances: 'travelBank',
// 'biltCash', ...), which covers its dated entries too, and so does a credit that is a part of its
// own (programs.js creditParts: 'chaseHotelCredit'); 'progress' (tier progress); 'quarterly' (a
// card's quarter: Chase's or Discover's 5%, BofA's choice category and spending); 'amexCredits'
// (Amex's monthly credits); 'awards' (the card's list: the awards, and the dated entries of credits
// with no balance of their own, such as United's travel credits and Club passes).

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

// Every dated entry (awards.js rewardEntries), each with the part it belongs to.
export function sectionEntries(record) {
  const section = creditSection(record);
  return [
    ...(record?.awards || []).map((award) => ({ ...award, section: 'awards' })),
    ...Object.entries(record?.credits || {}).flatMap(([key, credit]) => (credit.entries || []).map((entry) => ({ ...entry, section: section(key) }))),
  ];
}
