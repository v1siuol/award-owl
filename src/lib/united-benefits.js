import { findDate } from './dates.js';
import { htmlToLines, htmlWithinClass } from './text.js';
import { t } from './i18n.js';

export const PREMIER_PROGRESS_CLASS = 'PremierProgress__premierProgress--';
export const PREMIER_YEAR_CLASS = 'PremierProgress__earnedIn--';
export const PLUS_POINTS_CLASS = 'MyUnited-PlusPoints';
export const CLUB_PASSES_CLASS = 'Wallet-UnitedClub';
export const PLUS_POINTS_HEADING = {
  id: 'plusPoints', title: '^PlusPoints(?: balance| activity| details)?$',
  content: 'available|remaining|expir|\\d+\\s+PlusPoints',
};
export const CLUB_PASSES_HEADING = {
  id: 'clubPasses', title: '^(?:Membership and )?United Club(?:℠|®|™)?(?: one[- ]time)? passes?$',
  content: 'expir|valid (?:until|through)|no (?:United Club|one[- ]time|available).*passes',
};

const count = '(\\d{1,3}(?:,\\d{3})+|\\d+)';
const parseCount = (n) => Number(n.replace(/,/g, ''));
const balanceLine = new RegExp(`^${count}(?:\\s+PlusPoints)?\\s*$`, 'i');
const expiration = /\b(?:expiring|expir(?:es?|ation|y)(?: date| on)?|valid (?:until|through))\b\s*:?\s*/i;
const linesOf = (text) => text.split(/\r?\n/).map((line) => line.trim().replace(/\s+/g, ' ')).filter(Boolean);

// Earning years, as shown under "Earned in" on My United.
// https://www.united.com/en/us/fly/mileageplus/premier/qualify.html
// https://www.united.com/en/us/fly/mileageplus/whats-new.html
const premierTiers = [
  { name: 'Premier Silver', pqp: 6000, combo: { pqp: 5000, pqf: 15 } },
  { name: 'Premier Gold', pqp: 12000, combo: { pqp: 10000, pqf: 30 } },
  { name: 'Premier Platinum', pqp: 18000, combo: { pqp: 15000, pqf: 45 } },
  { name: 'Premier 1K', pqp: 28000, pqp2027: 32000, combo: { pqp: 22000, pqf: 60 } },
];

// Premier thresholds as progress-bar ticks for a qualifying year, one set per way to qualify:
// PQP alone, or (2026 only) PQP and PQF together, whose ticks name the other half they need.
export function premierTicks(year) {
  if (![2026, 2027].includes(year)) return null;
  const n = (v) => v.toLocaleString('en-US');
  return {
    pqp: premierTiers.map((t) => ({ at: year === 2027 ? (t.pqp2027 ?? t.pqp) : t.pqp, name: t.name })),
    combo: year === 2026 ? {
      pqp: premierTiers.map((tier) => ({ at: tier.combo.pqp, name: t('{name}（同时要 {amount}）', { name: tier.name, amount: `${tier.combo.pqf} PQF` }) })),
      pqf: premierTiers.map((tier) => ({ at: tier.combo.pqf, name: t('{name}（同时要 {amount}）', { name: tier.name, amount: `${n(tier.combo.pqp)} PQP` }) })),
    } : null,
  };
}

export function nextPremierTier(progress, currentTier) {
  if (![2026, 2027].includes(progress?.year)) return null;
  const tier = currentTier?.toLowerCase().replace(/®/g, '');
  const member = /^(?:mileageplus|general) member$/.test(tier || '');
  const index = premierTiers.findIndex(({ name }) => name.toLowerCase() === tier);
  const next = member ? premierTiers[0] : index >= 0 ? premierTiers[index + 1] : null;
  if (!next) return null;

  const pqpTarget = progress.year === 2027 ? (next.pqp2027 ?? next.pqp) : next.pqp;
  const combo = progress.year === 2026 && progress.pqf != null ? {
    pqp: Math.max(0, next.combo.pqp - progress.pqp),
    pqf: Math.max(0, next.combo.pqf - progress.pqf),
  } : null;
  const minimumSegments = progress.flightSegments?.required ?? 4;
  const segmentsLeft = progress.flightSegments ? Math.max(0, minimumSegments - progress.flightSegments.completed) : null;
  return { name: next.name, pqp: Math.max(0, pqpTarget - progress.pqp), combo, segmentsLeft, minimumSegments };
}

// Premier status is earned over the calendar year shown under "Earned in".
export const premierDeadline = (progress) => (progress?.year ? `${progress.year}-12-31` : null);

// One line for the account card: how far the member is from the next Premier tier.
export function premierGapText(progress, currentTier) {
  const next = nextPremierTier(progress, currentTier);
  if (!next) return null;
  const n = (v) => v.toLocaleString('en-US');
  const comboParts = next.combo ? [next.combo.pqp && `${n(next.combo.pqp)} PQP`, next.combo.pqf && `${n(next.combo.pqf)} PQF`].filter(Boolean) : null;
  const reached = next.pqp === 0 || (comboParts && !comboParts.length);
  const segments = next.segmentsLeft
    ? t('还要飞 {n} 段 United 航班（最少 {min} 段）', { n: next.segmentsLeft, min: next.minimumSegments }) : '';
  if (reached) {
    return segments ? t('已够 {name} 的 PQP，{segments}', { name: next.name, segments }) : t('已够 {name}，等 {site} 更新会籍', { name: next.name, site: 'United' });
  }
  const combo = comboParts ? (next.combo.pqp ? t('，或 {parts}', { parts: comboParts.join(' + ') }) : t('，或再拿 {parts}', { parts: comboParts.join(' + ') })) : '';
  const gap = t('升 {name} 还差 {gap}', { name: next.name, gap: `${n(next.pqp)} PQP${combo}` });
  return segments ? t('{gap}；{more}', { gap, more: segments }) : gap;
}

export function readPremierProgress(source) {
  const section = htmlWithinClass(source, PREMIER_PROGRESS_CLASS);
  if (!section) return null;
  const lines = htmlToLines(section);
  const metric = (kind, title) => {
    const pattern = new RegExp(`^(?:Premier qualifying ${title}(?: \\(${kind}\\))?|${kind})(?:\\s*:)?\\s*${count}?$`, 'i');
    for (const [index, line] of lines.entries()) {
      const match = line.match(pattern);
      if (!match) continue;
      const value = match[1] || lines[index + 1]?.match(balanceLine)?.[1];
      if (value) return parseCount(value);
    }
    return null;
  };
  const pqp = metric('PQP', 'points');
  if (pqp == null) return null;
  const pqf = metric('PQF', 'flights');
  const year = htmlToLines(htmlWithinClass(source, PREMIER_YEAR_CLASS)).join(' ').match(/\b20\d{2}\b/)?.[0];
  const segments = lines.join(' ').match(/\bflight segment minimum\s*:?\s*(\d+)\s*(?:of|\/)\s*(\d+)\b/i);
  return {
    pqp,
    ...(pqf != null && { pqf }),
    ...(year && { year: Number(year) }),
    ...(segments && { flightSegments: { completed: Number(segments[1]), required: Number(segments[2]) } }),
  };
}

function datedEntries(lines, type, label, quantityFor) {
  const totals = new Map();
  for (const [index, line] of lines.entries()) {
    const match = line.match(expiration);
    if (!match) continue;
    const expiresAt = findDate(line.slice(match.index + match[0].length)) || findDate(lines[index + 1]);
    if (!expiresAt) continue;
    const quantity = quantityFor(line, lines[index - 1] || '');
    if (quantity > 0) totals.set(expiresAt, (totals.get(expiresAt) || 0) + quantity);
  }
  return [...totals].map(([expiresAt, quantity]) => ({
    id: `${type}|${expiresAt}`, type, label, expiresAt, quantity,
  }));
}

export function readPlusPoints(text, capturedAt) {
  const lines = linesOf(text || '');
  if (lines.some((line) => /^you (?:have|currently have) no PlusPoints\.?$/i.test(line))) {
    return { balance: 0, entries: [], capturedAt, zeroConfirmed: true };
  }
  const available = new RegExp(`^(?:available(?: PlusPoints)?|(?:your )?PlusPoints balance)\\s*:?\\s*(?:${count}(?: PlusPoints)?)?$`, 'i');
  const availableAfter = new RegExp(`^${count} PlusPoints available$`, 'i');
  let balance = null;
  for (const [index, line] of lines.entries()) {
    const match = line.match(available);
    const value = match?.[1] || (match && lines[index + 1]?.match(balanceLine)?.[1]) || line.match(availableAfter)?.[1];
    if (value) {
      balance = parseCount(value);
      break;
    }
  }
  const plusPointsCount = new RegExp(`\\b${count}\\s+PlusPoints\\b`, 'i');
  const entries = datedEntries(lines, 'plus-points', 'PlusPoints', (line, previous) => {
    const value = line.match(plusPointsCount)?.[1] || previous.match(plusPointsCount)?.[1];
    return value ? parseCount(value) : 0;
  });
  if (balance == null && !entries.length) return null;
  return { ...(balance != null && { balance }), ...((entries.length || balance === 0) && { entries }), capturedAt };
}

export function readClubPasses(text, capturedAt) {
  const lines = linesOf(text || '');
  if (lines.some((line) => /^(?:you have )?no (?:United Club(?:℠|™|®)? |one[- ]time |available )*passes?\.?$/i.test(line))) {
    return { entries: [], capturedAt };
  }
  const passCount = new RegExp(`\\b${count}\\s+(?:one[- ]time )?passes\\b`, 'i');
  const entries = datedEntries(lines, 'club-pass', 'United Club 单次通行证', (line, previous) => {
    const value = line.match(passCount)?.[1] || previous.match(passCount)?.[1];
    return value ? parseCount(value) : 1;
  });
  return entries.length ? { entries, capturedAt } : null;
}
