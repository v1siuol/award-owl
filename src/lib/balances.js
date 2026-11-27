// Balances a program keeps under record.credits besides its points (Bilt Cash, TravelBank,
// PlusPoints, ...). Each program declares them in programs.js (`balances`), so the popup, the
// change summary and the export list them without knowing which program they belong to.

import { creditAmount } from './awards.js';
import { t } from './i18n.js';
import { programById } from './programs.js';

// A credit's balance as a number: a count (PlusPoints) or money's amount (TravelBank).
export const balanceAmount = (balance) => (typeof balance === 'number' ? balance : balance?.amount ?? null);

const present = (spec, balance) => (spec.money ? Boolean(balance) : balance != null);

// True when the dated entries add up to the whole balance (United's TravelBank expiry rows).
export function entriesCoverBalance(credit) {
  const { balance, entries } = credit || {};
  if (!balance || !entries?.length) return false;
  const cents = entries.reduce((sum, e) => (e.currency === balance.currency ? sum + Math.round(e.amount * 100) : NaN), 0);
  return cents === Math.round(balance.amount * 100);
}

// The record's declared balances that have a value: [{ ...spec, credit, balance }].
export function extraBalances(record) {
  return (programById(record?.program)?.balances || []).flatMap((spec) => {
    const credit = record.credits?.[spec.key];
    return present(spec, credit?.balance) ? [{ ...spec, credit, balance: credit.balance }] : [];
  });
}

export const formatBalance = (spec, value) => (spec.money ? creditAmount(value) : value.toLocaleString('en-US'));

// One line per balance that changed between two captures: "Bilt Cash $200.00 → $212.40".
export function balanceChanges(before, after) {
  return (programById(after?.program)?.balances || []).flatMap((spec) => {
    const old = before?.credits?.[spec.key]?.balance;
    const credit = after.credits?.[spec.key];
    const value = credit?.balance;
    // A 0 this read showed and the balance did not take yet (store.js mergeRecord).
    if (credit?.zeroSeenAt && credit.zeroSeenAt === after.capturedAt) {
      return t('读到 {label} 为 0，和上次不同：下次再读到 0 才更新', { label: spec.changeLabel || spec.label });
    }
    if (!present(spec, value)) return [];
    const same = spec.money ? value.amount === old?.amount && value.currency === old?.currency : value === old;
    if (same) return [];
    // When the dated entries add up to the balance on both sides, the entry lines already say
    // what changed ("新增 TravelBank $22.45（… 到期）"), so the balance line would repeat it.
    if (spec.entriesCoverBalance && entriesCoverBalance(credit) && (!old || entriesCoverBalance(before.credits[spec.key]))) return [];
    const from = present(spec, old) ? `${formatBalance(spec, old)} → ` : '';
    return `${spec.changeLabel || spec.label} ${from}${formatBalance(spec, value)}`;
  });
}
