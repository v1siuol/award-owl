import { creditAmount, rewardEntries, rewardLabel } from './awards.js';
import { extraBalances } from './balances.js';
import { daysBetween } from './dates.js';
import { memberText } from './mask.js';
import { shownRecord } from './sections.js';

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
  // The parts of a card the user turned off are left out (lib/sections.js).
  for (const r of Object.values(records || {}).map((record) => shownRecord(record))) {
    const account = [
      r.programName,
      r.account?.memberSuffix ? memberText(r.account.memberSuffix) : '',
      r.account?.tier ?? '',
      r.points?.balance ?? '',
      r.points?.expiresAt ?? '',
      r.points?.expiresAt ? (r.points.expiresInferred ? 'yes' : 'no') : '',
    ];
    const awards = rewardEntries(r);
    const balances = extraBalances(r);
    const progress = r.premierProgress;
    for (const b of balances) {
      rows.push([...account, b.exportType, `${b.label} ${b.money ? creditAmount(b.balance) : b.balance}`, '', '', '', b.credit.capturedAt]);
    }
    if (progress) {
      rows.push([...account, 'premier-progress', `${progress.year ? `${progress.year} ` : ''}${progress.pqp} PQP / ${progress.pqf} PQF`,
        '', '', '', r.capturedAt]);
    }
    const tierProgress = r.tierProgress;
    if (tierProgress) {
      const { year, nights, basePoints, qualifyingPoints, stays, eligibleSpend, mqd, loyaltyPoints, statusPoints, sqc, flyOnPoints,
        capturedAt } = tierProgress;
      const metrics = [nights != null && `${nights} nights`, basePoints != null && `${basePoints} base points`,
        qualifyingPoints != null && `${qualifyingPoints} qualifying points`, stays != null && `${stays} stays`,
        eligibleSpend != null && `${creditAmount({ amount: eligibleSpend, currency: 'USD' })} eligible spend`,
        mqd != null && `$${mqd} MQD`, loyaltyPoints != null && `${loyaltyPoints} Loyalty Points`,
        statusPoints != null && `${statusPoints} Status Points`, sqc != null && `${sqc} SQC`,
        flyOnPoints != null && `${flyOnPoints} FLY ON Points`].filter(Boolean);
      if (metrics.length) rows.push([...account, nights != null ? 'tier-nights' : 'tier-progress', `${year} ${metrics.join(' / ')}`,
        '', '', '', capturedAt ?? r.capturedAt]);
    }
    if (!awards.length && !balances.length && !progress && !tierProgress) {
      rows.push([...account, '', '', '', '', '', r.awardsCapturedAt ?? '']);
    }
    // A credit's entries (TravelBank rows, PlusPoints batches, ...) carry their credit's read time.
    const creditOf = (award) => Object.values(r.credits || {}).find((credit) => credit.entries?.includes(award));
    for (const a of awards) {
      const credit = creditOf(a);
      rows.push([
        ...account,
        a.type,
        rewardLabel(a),
        a.category ?? '',
        a.expiresAt ?? '',
        a.expiresAt ? daysBetween(today, a.expiresAt) : '',
        r.awardsCapturedAt ?? credit?.entriesCapturedAt ?? credit?.capturedAt ?? '',
      ]);
    }
  }
  // Leading BOM so Excel opens the file as UTF-8.
  return `﻿${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function toJSON(records, exportedAt = new Date().toISOString()) {
  return JSON.stringify({ exportedAt, records: Object.values(records || {}) }, null, 2);
}
