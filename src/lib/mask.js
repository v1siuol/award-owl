// "Hide numbers" mode, for screenshots and sharing: member numbers, balances and money amounts
// are masked; tiers, award names, dates and tier progress stay. Pure, for the popup and exports.

import { normalizeMemberAccount } from './member-suffix.js';

export const MASK = '•••';
export const MEMBER_MASK = '•••••';

// How a member or card number is shown: its visible ending, with a label so it cannot read as a count
// next to a balance. Masking finds member numbers by this prefix.
export const memberText = (suffix) => `尾号 ${suffix}`;

// A money amount with its currency sign kept: "$•••", "CA$•••".
export const maskMoney = (formatted) => String(formatted).replace(/\d[\d,]*(?:\.\d+)?/, MASK);

// Lines that report a balance ("读到积分余额 87,250", "积分 +1,000（381 → 1,381）", "PlusPoints 40 → 80").
// Tier progress (PQP, nights) and counted awards ("新增 PlusPoints 40 点") stay, as on the cards.
const BALANCE_LINE = /余额|(?:^|：)\s*(?:尾号 •••••\s+)?(?:积分|里程|PlusPoints)\s/;
// Numbers that are not part of a date or time ("2026-12-10", "12:00").
const NUMBER = /(?<![\d\-:/.])[+\-−]?\d[\d,]*(?:\.\d+)?(?![\d\-:/])/g;

// Masks one line of capture text: money amounts and "尾号 1234" member numbers always, every number
// on a balance line.
export function maskText(text) {
  const s = String(text)
    .replace(/(?:[A-Z]{0,3}\$|[€£])\s?\d[\d,]*(?:\.\d+)?/g, (m) => maskMoney(m))
    .replace(/尾号 [A-Z0-9]{4,5}\b/gi, memberText(MEMBER_MASK));
  return s.split(' · ').map((part) => BALANCE_LINE.test(part)
    ? part.replace(NUMBER, (m) => (/^[+\-−]/.test(m) ? `${m[0]}${MASK}` : MASK))
    : part).join(' · ');
}

// A copy of the records for a masked export: no member numbers (keys become "hyatt:*****",
// numbered when a program has several), no balances, no money amounts.
export function maskRecords(records) {
  const seen = new Map();
  const out = {};
  const blankMoney = (money) => (money ? { ...money, amount: null } : money);
  for (const record of Object.values(records || {})) {
    const n = (seen.get(record.program) || 0) + 1;
    seen.set(record.program, n);
    const accountKey = `${record.program}:*****${n > 1 ? `-${n}` : ''}`;
    const account = normalizeMemberAccount(record.account);
    const credits = record.credits && Object.fromEntries(Object.entries(record.credits).map(([kind, credit]) => [kind, {
      ...credit,
      ...(credit.balance !== undefined && { balance: typeof credit.balance === 'number' ? null : blankMoney(credit.balance) }),
      ...(credit.earned != null && { earned: null }),
      ...(credit.entries && { entries: credit.entries.map((e) => (e.amount != null ? { ...e, amount: null } : e)) }),
    }]));
    out[accountKey] = {
      ...record,
      accountKey,
      account: { ...account, ...(account?.memberSuffix && { memberSuffix: '*****' }) },
      ...(record.boaSpending && { boaSpending: { ...record.boaSpending, spent: null, cap: null } }),
      ...(record.chaseQuarterlyProgress && { chaseQuarterlyProgress: null }),
      ...(record.amexCredits && { amexCredits: record.amexCredits.map((c) => ({ ...c, value: null })) }),
      ...(record.discoverQuarterly?.status === 'active' && { discoverQuarterly: { ...record.discoverQuarterly, earned: null, cap: null } }),
      ...(record.points && { points: { ...record.points, balance: null } }),
      ...(record.tierProgress?.eligibleSpend != null && { tierProgress: { ...record.tierProgress, eligibleSpend: null } }),
      awards: (record.awards || []).map((a) => (a.amount != null ? { ...a, amount: null } : a)),
      ...(credits && { credits }),
    };
  }
  return out;
}
