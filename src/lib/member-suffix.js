// Pass only the number or its visible characters, without the site's mask.
export const memberSuffixOf = (value) => value?.slice(-5).toUpperCase() ?? null;

export function numericMemberSuffix(value = '') {
  const match = value.match(/^(?:(\d{4,14})|(?:[•*·.x\s-]{2,}|…\s*)(\d{4,5}))(?=\s|$)/i);
  return memberSuffixOf(match?.[1] ?? match?.[2]);
}

// Some detail pages in the same refresh tab display fewer characters than the overview.
export const compatibleMemberSuffix = (left, right) => left.endsWith(right) || right.endsWith(left);

export const preferMemberSuffix = (left, right) => (right?.length ?? 0) > (left?.length ?? 0) ? right : left;

// The fifth character cannot be recovered from a saved four-character ending.
export function normalizeMemberAccount(account) {
  if (!account || !Object.hasOwn(account, 'memberLast4')) return account;
  const { memberLast4, ...current } = account;
  return { ...current, memberSuffix: current.memberSuffix ?? memberLast4 };
}
