import { creditAmount, rewardEntries, rewardLabel } from './awards.js';
import { extraBalances } from './balances.js';
import { daysBetween } from './dates.js';
import { memberText } from './mask.js';
import { multipleProfiles, profileIdOf, profileName } from './profiles.js';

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

// profiles: with more than one, each row starts with whose account it is (lib/profiles.js).
export function toCSV(records, today, profiles = null) {
  const whose = multipleProfiles(profiles);
  const rows = [whose ? ['profile', ...HEADER] : HEADER];
  for (const r of Object.values(records || {})) {
    const account = [
      ...(whose ? [profileName(profiles, profileIdOf(r, profiles))] : []),
      r.programName,
      r.account?.memberSuffix ? memberText(r.account.memberSuffix) : '',
      r.account?.tier ?? '',
      r.points?.balance ?? '',
      r.points?.expiresAt ?? '',
      r.points?.expiresAt ? (r.points.expiresInferred ? 'yes' : 'no') : '',
    ];
    const awards = rewardEntries(r);
    const balances = extraBalances(r);
    // Tier progress the user does not track (record.progressOff) is left out.
    const progress = !r.progressOff && r.premierProgress;
    for (const b of balances) {
      rows.push([...account, b.exportType, `${b.label} ${b.money ? creditAmount(b.balance) : b.balance}`, '', '', '', b.credit.capturedAt]);
    }
    if (progress) {
      rows.push([...account, 'premier-progress', `${progress.year ? `${progress.year} ` : ''}${progress.pqp} PQP / ${progress.pqf} PQF`,
        '', '', '', r.capturedAt]);
    }
    const tierProgress = !r.progressOff && r.tierProgress;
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

export function toJSON(records, exportedAt = new Date().toISOString(), profiles = null) {
  return JSON.stringify({ exportedAt, ...(multipleProfiles(profiles) && { profiles }), records: Object.values(records || {}) }, null, 2);
}
