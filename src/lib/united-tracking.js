export const UNITED_TRACKERS = [
  { id: 'miles', label: 'MileagePlus 里程' },
  { id: 'travelBank', label: 'TravelBank' },
  { id: 'wallet', label: 'Flight Credit 和 Travel Certificate' },
  { id: 'plusPoints', label: 'PlusPoints' },
  { id: 'clubPasses', label: 'United Club 单次通行证' },
  { id: 'premierProgress', label: 'PQP／PQF 保级进度' },
];

export function unitedTrackers(settings) {
  const saved = settings?.unitedTrackers;
  return UNITED_TRACKERS.filter(({ id }) => !Array.isArray(saved) || saved.includes(id)).map(({ id }) => id);
}

// Keep stored snapshots available to merge, while exposing and refreshing only what's tracked.
export function trackedUnitedRecord(record, settings) {
  if (!record || record.program !== 'united') return record;
  const trackers = unitedTrackers(settings);
  const { points, credits, premierProgress, ...identity } = record;
  const visibleCredits = Object.fromEntries(Object.entries(credits || {}).filter(([id]) => trackers.includes(id)));
  return {
    ...identity,
    ...(points && trackers.includes('miles') && { points }),
    ...(Object.keys(visibleCredits).length && { credits: visibleCredits }),
    ...(premierProgress && trackers.includes('premierProgress') && { premierProgress }),
  };
}
