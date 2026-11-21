import { creditAmount, rewardEntries, rewardLabel } from './awards.js';
import { daysBetween } from './dates.js';

const HEADER = [
  'program', 'account', 'tier', 'points', 'points_expires', 'points_expiry_inferred',
  'award_type', 'award', 'award_category', 'award_expires', 'days_left', 'awards_captured_at',
];

export function csvCell(value) {
  if (value == null) return '';
  let s = String(value);
  // Stop spreadsheet apps from treating page text as a formula.
  if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCSV(records, today) {
  const rows = [HEADER];
  for (const r of Object.values(records || {})) {
    const account = [
      r.programName,
      r.account?.memberLast4 ? `··${r.account.memberLast4}` : '',
      r.account?.tier ?? '',
      r.points?.balance ?? '',
      r.points?.expiresAt ?? '',
      r.points?.expiresAt ? (r.points.expiresInferred ? 'yes' : 'no') : '',
    ];
    const awards = rewardEntries(r);
    const travelBank = r.credits?.travelBank;
    const plusPoints = r.credits?.plusPoints;
    const progress = r.premierProgress;
    if (travelBank?.balance) {
      rows.push([...account, 'travel-bank-balance', `TravelBank 总余额 ${creditAmount(travelBank.balance)}`, '', '', '', travelBank.capturedAt]);
    }
    if (plusPoints?.balance != null) {
      rows.push([...account, 'plus-points-balance', `PlusPoints ${plusPoints.balance}`, '', '', '', plusPoints.capturedAt]);
    }
    if (progress) {
      rows.push([...account, 'premier-progress', `${progress.year ? `${progress.year} ` : ''}${progress.pqp} PQP / ${progress.pqf} PQF`,
        '', '', '', r.capturedAt]);
    }
    const biltCash = r.credits?.biltCash;
    if (biltCash?.balance) {
      rows.push([...account, 'bilt-cash-balance', `Bilt Cash ${creditAmount(biltCash.balance)}`, '', '', '', biltCash.capturedAt]);
    }
    const alaskaWallet = r.credits?.alaskaWallet;
    if (alaskaWallet?.balance) {
      rows.push([...account, 'alaska-wallet-balance', `Wallet 可用余额 ${creditAmount(alaskaWallet.balance)}`, '', '', '', alaskaWallet.capturedAt]);
    }
    const tierProgress = r.tierProgress;
    if (tierProgress) {
      const { year, nights, basePoints, qualifyingPoints, stays, eligibleSpend, mqd, loyaltyPoints, statusPoints, capturedAt } = tierProgress;
      const metrics = [nights != null && `${nights} nights`, basePoints != null && `${basePoints} base points`,
        qualifyingPoints != null && `${qualifyingPoints} qualifying points`, stays != null && `${stays} stays`,
        eligibleSpend != null && `${creditAmount({ amount: eligibleSpend, currency: 'USD' })} eligible spend`,
        mqd != null && `${mqd} MQD`, loyaltyPoints != null && `${loyaltyPoints} Loyalty Points`,
        statusPoints != null && `${statusPoints} Status Points`].filter(Boolean);
      if (metrics.length) rows.push([...account, nights != null ? 'tier-nights' : 'tier-progress', `${year} ${metrics.join(' / ')}`,
        '', '', '', capturedAt ?? r.capturedAt]);
    }
    if (!awards.length && !travelBank?.balance && plusPoints?.balance == null && !progress && !tierProgress && !biltCash?.balance && !alaskaWallet?.balance) {
      rows.push([...account, '', '', '', '', '', r.awardsCapturedAt ?? '']);
    }
    for (const a of awards) {
      rows.push([
        ...account,
        a.type,
        rewardLabel(a),
        a.category ?? '',
        a.expiresAt ?? '',
        a.expiresAt ? daysBetween(today, a.expiresAt) : '',
        r.awardsCapturedAt ?? (a.type === 'travel-bank' ? travelBank?.entriesCapturedAt
          : a.type === 'plus-points' ? plusPoints?.capturedAt
            : a.type === 'club-pass' ? r.credits?.clubPasses?.capturedAt : r.credits?.wallet?.capturedAt) ?? '',
      ]);
    }
  }
  // Leading BOM so Excel opens the file as UTF-8.
  return `﻿${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function toJSON(records, exportedAt = new Date().toISOString()) {
  return JSON.stringify({ exportedAt, records: Object.values(records || {}) }, null, 2);
}
