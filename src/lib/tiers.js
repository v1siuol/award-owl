// Hotel elite tiers: nights earned this calendar year and the gap to the next tier.
// Thresholds as published for the 2026 qualifying year:
//   World of Hyatt  https://world.hyatt.com/content/gp/en/tiers-and-benefits.html
//     Discoverist 10 nights or 25,000 base points, Explorist 30 / 50,000, Globalist 60 / 100,000.
//   Marriott Bonvoy https://www.marriott.com/loyalty/member-benefits.mi
//     Silver 10 nights, Gold 25, Platinum 50, Titanium 75, Ambassador 100 plus qualifying spend.
//   Hilton Honors https://www.hilton.com/en/hilton-honors/member-benefits/
//   IHG One Rewards https://www.ihg.com/onerewards/content/us/en/tier-benefits
// No "to keep your tier" gap below the top: a co-brand card can hand out a tier (Marriott Brilliant
// gives Platinum, Hyatt's card Discoverist), which then stays however few the nights. At the top it
// is "保级 Globalist 还差 …" / "已够保级 …"; a lifetime top tier needs nothing.

import { t } from './i18n.js';

const LADDERS = {
  // https://support.biltrewards.com/hc/en-us/articles/5536520671117
  bilt: {
    site: 'Bilt', baseTier: 'blue',
    tiers: [
      { name: 'Silver', qualifyingPoints: 50000, eligibleSpend: 10000 },
      { name: 'Gold', qualifyingPoints: 125000, eligibleSpend: 25000 },
      { name: 'Platinum', qualifyingPoints: 200000, eligibleSpend: 50000 },
    ],
  },
  hyatt: {
    site: 'Hyatt',
    tiers: [
      { name: 'Discoverist', nights: 10, basePoints: 25000 },
      { name: 'Explorist', nights: 30, basePoints: 50000 },
      { name: 'Globalist', nights: 60, basePoints: 100000 },
    ],
  },
  marriott: {
    site: 'Marriott',
    tiers: [
      { name: 'Silver Elite', nights: 10 },
      { name: 'Gold Elite', nights: 25 },
      { name: 'Platinum Elite', nights: 50 },
      { name: 'Titanium Elite', nights: 75 },
      { name: 'Ambassador Elite', nights: 100, get extra() { return t('另需 $23,000 合格消费'); } },
    ],
  },
  hilton: {
    site: 'Hilton',
    tiers: [
      { name: 'Silver', nights: 10, stays: 4, eligibleSpend: 2500 },
      { name: 'Gold', nights: 25, stays: 15, eligibleSpend: 6000 },
      { name: 'Diamond', nights: 50, stays: 25, eligibleSpend: 11500 },
      { name: 'Diamond Reserve', nights: 80, stays: 40, eligibleSpend: 18000, requiresSpend: true },
    ],
  },
  ihg: {
    site: 'IHG',
    baseTier: 'club member',
    tiers: [
      { name: 'Silver Elite', nights: 10 },
      { name: 'Gold Elite', nights: 20, qualifyingPoints: 40000 },
      { name: 'Platinum Elite', nights: 40, qualifyingPoints: 60000 },
      { name: 'Diamond Elite', nights: 70, qualifyingPoints: 120000 },
    ],
  },
  delta: {
    site: 'Delta',
    baseTier: 'skymiles member',
    tiers: [
      { name: 'Silver Medallion', mqd: 5000 },
      { name: 'Gold Medallion', mqd: 10000 },
      { name: 'Platinum Medallion', mqd: 15000 },
      { name: 'Diamond Medallion', mqd: 28000 },
    ],
  },
  american: {
    site: 'American Airlines',
    baseTier: 'aadvantage member',
    tiers: [
      { name: 'Gold', loyaltyPoints: 40000 },
      { name: 'Platinum', loyaltyPoints: 75000 },
      { name: 'Platinum Pro', loyaltyPoints: 125000 },
      { name: 'Executive Platinum', loyaltyPoints: 200000 },
    ],
  },
  alaska: {
    site: 'Alaska Airlines',
    baseTier: 'atmos member',
    tiers: [
      { name: 'Atmos Silver', statusPoints: 20000 },
      { name: 'Atmos Gold', statusPoints: 40000 },
      { name: 'Atmos Platinum', statusPoints: 80000 },
      { name: 'Atmos Titanium', statusPoints: 135000 },
    ],
  },
  // https://www.aircanada.com/elite2026: Status Qualifying Credits, January 1 to December 31.
  aeroplan: {
    site: 'Aeroplan',
    baseTier: 'aeroplan member',
    tiers: [
      { name: 'Aeroplan 25K', sqc: 25000 },
      { name: 'Aeroplan 35K', sqc: 35000 },
      { name: 'Aeroplan 50K', sqc: 50000 },
      { name: 'Aeroplan 75K', sqc: 75000 },
      { name: 'Aeroplan Super Elite', sqc: 125000 },
    ],
  },
  // https://www.cathaypacific.com/cx/en_US/membership/programme-update/programme-transition-2026.html:
  // Status Points earned January 1 to December 31 from 2027 (for 2027 itself, those earned in 2026).
  cathay: {
    site: 'Cathay',
    baseTier: 'cathay green',
    tiers: [
      { name: 'Cathay Silver', statusPoints: 300 },
      { name: 'Cathay Gold', statusPoints: 600 },
      { name: 'Cathay Diamond', statusPoints: 1200 },
      { name: 'Cathay Diamond Exec', statusPoints: 2400 },
    ],
  },
  // https://www.jal.co.jp/jp/en/jalmile/flyon/status_conditions.html: FLY ON Points earned January to
  // December. Each level also needs half of them on JAL Group flights, or a number of flights instead
  // (Crystal 30 flights and 10,000 points), which the bars leave out. JGC Premier is for JAL Global
  // Club members only, so a JMB member's next level after Sapphire is Diamond.
  jal: {
    site: 'JAL',
    baseTier: 'jmb',
    tiers: [
      { name: 'JMB Crystal', flyOnPoints: 30000 },
      { name: 'JMB Sapphire', flyOnPoints: 50000 },
      { name: 'JMB Diamond', flyOnPoints: 100000 },
    ],
  },
};

const n = (v) => v.toLocaleString('en-US');
const AMOUNTS = {
  nights: (v) => t('{n} 晚', { n: n(v), count: v }),
  stays: (v) => t('{n} 次入住', { n: n(v), count: v }),
  basePoints: (v) => t('{n} 基础积分', { n: n(v) }),
  qualifyingPoints: (v) => t('{n} 合格积分', { n: n(v) }),
  eligibleSpend: (v) => t('{n} 合格消费', { n: `$${n(Math.round(v * 100) / 100)}` }),
  mqd: (v) => `$${n(v)} MQD`,
  loyaltyPoints: (v) => `${n(v)} Loyalty Points`,
  statusPoints: (v) => `${n(v)} Status Points`,
  sqc: (v) => `${n(v)} SQC`,
  flyOnPoints: (v) => `${n(v)} FLY ON Points`,
};

// Colour family for a tier chip, shared across programs so the same level looks the same:
// silver, gold, platinum, titanium (also United 1K), the top tiers (Globalist, Ambassador,
// Global Services), Hyatt's Discoverist / Explorist, and Bilt Blue. Base membership: null. Aeroplan's
// levels go by their SQC: 25K silver, 35K gold, 50K platinum, 75K titanium, Super Elite top. Cathay's
// Diamond is platinum, its Diamond Exec top. JAL's (JMB or JGC): Crystal silver, Sapphire gold, JGC
// Premier platinum, Diamond top.
export function tierTone(tier) {
  const t = String(tier || '').toLowerCase().replace(/[®™℠]/g, '').replace(/^lifetime\s+/, '').trim();
  if (/globalist|ambassador|global services|^(?:delta 360|conciergekey|executive platinum|atmos titanium|aeroplan super elite|cathay diamond exec|j(?:mb|gc) diamond|diamond (?:reserve|elite|medallion))$/.test(t)) return 'top';
  const aeroplan = { 'aeroplan 25k': 'silver', 'aeroplan 35k': 'gold', 'aeroplan 50k': 'platinum', 'aeroplan 75k': 'titanium' }[t];
  if (aeroplan) return aeroplan;
  if (t === 'cathay diamond') return 'platinum';
  const jal = t.match(/^j(?:mb|gc) (crystal|sapphire|premier)$/)?.[1];
  if (jal) return { crystal: 'silver', sapphire: 'gold', premier: 'platinum' }[jal];
  if (/titanium|\b1k\b|^platinum pro$/.test(t)) return 'titanium';
  if (/platinum|^diamond$/.test(t)) return 'platinum';
  if (/gold/.test(t)) return 'gold';
  if (/silver/.test(t)) return 'silver';
  if (/explorist/.test(t)) return 'explorist';
  if (/discoverist/.test(t)) return 'discoverist';
  if (/^blue$/.test(t)) return 'blue';
  return null;
}

// Tier thresholds as progress-bar ticks. Tiers without a threshold on this path have no tick.
export function tierTicks(programId, measure) {
  return (LADDERS[programId]?.tiers || []).flatMap((tier) => tier[measure] == null ? [] : [{ at: tier[measure], name: tier.name }]);
}
export const nightTicks = (programId) => tierTicks(programId, 'nights');

function tierIndex(ladder, currentTier) {
  const tier = String(currentTier || '').trim().replace(/^lifetime\s+/i, '').toLowerCase();
  const index = ladder.tiers.findIndex(({ name }) => name.toLowerCase() === tier);
  return index >= 0 || tier === (ladder.baseTier || 'member') ? index : null;
}

function pathsTo(tier) {
  if (tier.requiresSpend) return [['nights', 'eligibleSpend'], ['stays', 'eligibleSpend']];
  return Object.keys(AMOUNTS).filter((measure) => tier[measure] != null).map((measure) => [measure]);
}

export function tierPaths(programId, currentTier) {
  const ladder = LADDERS[programId];
  if (!ladder) return [];
  const index = tierIndex(ladder, currentTier) ?? -1;
  return pathsTo(ladder.tiers[index + 1] || ladder.tiers[index]);
}

// Name of the tier after `currentTier` (null at the top or when the tier is unknown).
export function nextTierName(programId, currentTier) {
  const ladder = LADDERS[programId];
  const index = ladder && tierIndex(ladder, currentTier);
  return index == null ? null : ladder.tiers[index + 1]?.name ?? null;
}

// Nights needed for a tier ("Titanium Elite" -> 75), or null.
export function tierNights(programId, tierName) {
  const name = String(tierName || '').replace(/^lifetime\s+/i, '').trim().toLowerCase();
  return LADDERS[programId]?.tiers.find((t) => t.name.toLowerCase() === name)?.nights ?? null;
}

export const tierDeadline = (progress) => progress?.deadline ?? (progress?.year ? `${progress.year}-12-31` : null);

// "升 Explorist 还差 18 晚，或 46,900 基础积分", or a top-tier line ("保级 Globalist 还差 …"). Null when
// the tier is unknown, or for a Bilt top tier already held through next year (biltStatusNotes says so).
export function tierGapText(programId, progress, currentTier, { renewal = false } = {}) {
  const ladder = LADDERS[programId];
  if (!ladder || !progress) return null;
  const lifetime = /^lifetime\s+/i.test(String(currentTier || '').trim());
  const index = tierIndex(ladder, currentTier);
  if (index == null) return null;
  const isTop = index === ladder.tiers.length - 1;
  if (isTop && programId === 'bilt' && biltCoversNextYear(progress, currentTier)) return null;
  const maintain = renewal && programId === 'bilt' && progress.maintainTier === ladder.tiers[index]?.name && index >= 0;
  const target = ladder.tiers[isTop || maintain ? index : index + 1];
  const paths = pathsTo(target);
  const extra = target.extra ? t('（{note}）', { note: target.extra }) : '';
  if (isTop && lifetime) return t('终身 {name}，无需保级', { name: target.name });
  if (paths.some((path) => path.every((key) => progress[key] != null && progress[key] >= target[key]))) {
    if (isTop || maintain) return `${t('已够保级 {name}', { name: target.name })}${programId === 'bilt' ? '' : extra}`;
    return extra ? `${t('房晚已够 {name}', { name: target.name })}${extra}` : t('已够 {name}，等 {site} 更新会籍', { name: target.name, site: ladder.site });
  }

  const gaps = paths.filter((path) => path.some((key) => progress[key] != null)).map((path) =>
    path.flatMap((key) => {
      const current = progress[key];
      if (current == null) return t('需 {amount}（进度未知）', { amount: AMOUNTS[key](target[key]) });
      return current < target[key] ? AMOUNTS[key](target[key] - current) : [];
    }).join(t('，且 ')));
  const gap = [...new Set(gaps)].join(t('，或 '));
  if (!gap) return null;
  const line = isTop || maintain ? t('保级 {name} 还差 {gap}', { name: target.name, gap }) : t('升 {name} 还差 {gap}', { name: target.name, gap });
  return `${line}${programId === 'bilt' ? '' : extra}`;
}

// The date Bilt publishes for this specific tier takes precedence over the annual earning chart.
function biltCoversNextYear(progress, tier) {
  return Boolean(tier) && progress.heldStatus?.tier === tier && progress.heldStatus.through >= `${Number(progress.year) + 1}-12-31`;
}

export function biltStatusNotes(progress, tier) {
  const notes = [];
  if (progress.heldStatus?.tier === tier && tier) {
    const covered = biltCoversNextYear(progress, tier) && tier !== 'Blue';
    notes.push(`${t('{tier} 有效至 {date}', { tier, date: progress.heldStatus.through })}${covered ? t('，今年无需保级') : ''}`);
  } else if (tier && tier !== 'Blue') {
    notes.push(t('{tier} 有效期未知', { tier }));
  }
  if (progress.maintainTier === tier && nextTierName('bilt', tier) && !biltCoversNextYear(progress, tier)) {
    notes.push(tierGapText('bilt', progress, tier, { renewal: true }));
  }
  return notes.filter(Boolean);
}

// Whether a tier is the base membership everyone has (Hyatt's Member, Bilt's Blue): what the
// passport leaves out of the years of a status.
export function isBaseTier(programId, tier) {
  const name = String(tier || '').trim().toLowerCase();
  return !name || !tierTone(tier) || name === LADDERS[programId]?.baseTier;
}
