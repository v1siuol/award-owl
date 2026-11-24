// Award helpers shared by every program's parser.

export function classifyAward(label) {
  const s = String(label || '').toLowerCase();
  if (/suite upgrade|nightly upgrade|suite night/.test(s)) return 'suite-upgrade';
  if (/club (access|lounge)/.test(s)) return 'club-access';
  if (/guest of hono(u)?r/.test(s)) return 'guest-of-honor';
  if (/parking/.test(s)) return 'parking';
  if (/free night|award night|night award|anniversary night/.test(s)) return 'free-night';
  return 'other';
}

// "Category 1-4" (Hyatt) or "50K" (Marriott "Free Night Award valued up to 50K pts").
export function awardCategory(label) {
  const s = String(label || '');
  const range = s.match(/\b(?:category|cat\.?)\s*(\d)\s*[-–]\s*(\d)\b/i);
  if (range) return `Category ${range[1]}-${range[2]}`;
  const single = s.match(/\b(?:category|cat\.?)\s*(\d)\b/i);
  if (single) return `Category ${single[1]}`;
  if (/ultimate/i.test(s)) return 'Ultimate';
  const points = s.match(/\bup to\s*(\d+)\s*k\s*(?:pts|points)\b/i);
  if (points) return `${points[1]}K`;
  return null;
}

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Identical awards (two Cat 1-4 FNAs expiring the same day) stay separate: the id gets a counter.
export function finalizeAwards(raw) {
  const seen = new Map();
  return raw.map((a) => {
    const type = a.type || classifyAward(a.label);
    const base = `${type}|${slug(a.label)}|${a.expiresAt || 'no-date'}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return {
      id: `${base}|${n}`,
      type,
      label: a.label,
      category: awardCategory(a.label),
      expiresAt: a.expiresAt,
      expiresText: a.expiresText,
      ...(a.deadlineLabel && { deadlineLabel: a.deadlineLabel }),
      ...(a.amount != null && { amount: a.amount, currency: a.currency }),
      details: a.details || [],
    };
  });
}

export const firstInteger = (text) => {
  const m = String(text || '').match(/\d[\d,]*/);
  return m ? Number(m[0].replace(/,/g, '')) : null;
};

export const rewardEntries = (record) => [
  ...(record?.awards || []),
  ...Object.values(record?.credits || {}).flatMap((credit) => credit.entries || []),
];

// A masked export blanks amounts (amount: null); show that as "$•••", never as $0.00.
export const creditAmount = ({ amount, currency }) => {
  const format = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(n);
  return amount == null ? format(0).replace(/\d[\d,]*(?:\.\d+)?/, '•••') : format(amount);
};

// A counted entry that is a batch of points ("PlusPoints 40 点"), not a number of passes: a balance,
// so hiding numbers hides it.
export const pointsCount = (award) => award.quantity !== undefined && award.type !== 'club-pass';

// An award's name and, for credits and counted items, its value ("$22.45", "40 点"). A masked export
// blanks a batch of points (quantity: null): "••• 点".
export function rewardParts(award) {
  if (award.amount != null) return { name: award.label, value: creditAmount(award) };
  if (award.quantity != null || pointsCount(award)) {
    const unit = award.type === 'club-pass' ? '张' : '点';
    return { name: award.label, value: `${award.quantity == null ? '•••' : award.quantity.toLocaleString('en-US')} ${unit}` };
  }
  return { name: award.label, value: null };
}

export function rewardLabel(award) {
  const { name, value } = rewardParts(award);
  return value ? `${name} ${value}` : name;
}
