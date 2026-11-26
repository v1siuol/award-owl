// "Hide numbers" mode, for screenshots and sharing. What tells who the member is, what they hold or
// what they spent is masked: member numbers, every redeemable balance (points, miles, PlusPoints, cash,
// credits, including a dated batch of points), and every dollar amount (credits, eligible spend,
// Delta's MQD, quarterly spending or cash back). What says where the member stands stays: tiers,
// award names and how many there are, dates, and tier progress that is not in dollars (nights,
// stays, qualifying points, PQP / PQF). Pure, for the popup and exports.

import { pointsCount } from './awards.js';
import { normalizeMemberAccount } from './member-suffix.js';
import { t } from './i18n.js';

export const MASK = '•••';
export const MEMBER_MASK = '•••••';

// How a member or card number is shown: its visible ending, with a label so it cannot read as a count
// next to a balance. Masking finds member numbers by this prefix.
export const memberText = (suffix) => t('尾号 {suffix}', { suffix });

// A money amount with its currency sign kept: "$•••", "CA$•••".
export const maskMoney = (formatted) => String(formatted).replace(/\d[\d,]*(?:\.\d+)?/, MASK);

// Lines that report a balance ("读到积分余额 87,250", "积分 +1,000（381 → 1,381）", "PlusPoints 40 → 80").
// Tier progress (PQP, nights) and counted awards ("United Club 单次通行证 1 张") stay, as on the cards;
// a dated batch of points ("新增 PlusPoints 40 点") is a balance.
// The same in English: "Read points balance 87,250", "Points +1,000 (381 → 1,381)".
const BALANCE_LINE = /余额|[Bb]alance|(?:^|：|: )\s*(?:(?:尾号|ending) •••••\s+)?(?:积分|里程|Points|Miles|PlusPoints)\s/;
// Numbers that are not part of a date or time ("2026-12-10", "12:00").
const NUMBER = /(?<![\d\-:/.])[+\-−]?\d[\d,]*(?:\.\d+)?(?![\d\-:/])/g;

// Masks one line of capture text: money amounts and "尾号 1234" member numbers always, every number
// on a balance line.
export function maskText(text) {
  const s = String(text)
    .replace(/(?:[A-Z]{0,3}\$|[€£])\s?\d[\d,]*(?:\.\d+)?/g, (m) => maskMoney(m))
    .replace(/(尾号|ending) [A-Z0-9]{4,5}\b/gi, (m, word) => `${word} ${MEMBER_MASK}`)
    .replace(/(?<![\d.])\d[\d,]* (点|pts)/g, (m, unit) => `${MASK} ${unit}`);
  return s.split(' · ').map((part) => BALANCE_LINE.test(part)
    ? part.replace(NUMBER, (m) => (/^[+\-−]/.test(m) ? `${m[0]}${MASK}` : MASK))
    : part).join(' · ');
}

// An award or credit entry with its amount, or its count of points, blanked.
const maskEntry = (e) => (e.amount != null ? { ...e, amount: null } : pointsCount(e) ? { ...e, quantity: null } : e);

// An account without its whole member number.
const withoutNumber = ({ memberNumber, ...account }) => account;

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
      ...(credit.entries && { entries: credit.entries.map(maskEntry) }),
    }]));
    out[accountKey] = {
      ...record,
      accountKey,
      account: account && { ...withoutNumber(account), ...(account.memberSuffix && { memberSuffix: '*****' }) },
      ...(record.boaSpending && { boaSpending: { ...record.boaSpending, spent: null, cap: null } }),
      ...(record.chaseQuarterlyProgress && { chaseQuarterlyProgress: null }),
      ...(record.amexCredits && { amexCredits: record.amexCredits.map((c) => ({ ...c, value: null })) }),
      ...(record.discoverQuarterly?.status === 'active' && { discoverQuarterly: { ...record.discoverQuarterly, earned: null, cap: null } }),
      ...(record.points && { points: { ...record.points, balance: null, ...(record.points.expiringBalance != null && { expiringBalance: null }) } }),
      ...((record.tierProgress?.eligibleSpend != null || record.tierProgress?.mqd != null) &&
        { tierProgress: { ...record.tierProgress, eligibleSpend: null, mqd: null } }),
      awards: (record.awards || []).map(maskEntry),
      ...(credits && { credits }),
    };
  }
  return out;
}
