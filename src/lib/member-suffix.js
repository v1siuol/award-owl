// An account key: the program, then the account's ending ("hyatt:6789A"), with "-2" and so on for a
// card of another sign-in with the same ending ("chase:0075-2"). Taken from a message or a backup
// only in this shape.
export const isAccountKey = (key) => typeof key === 'string' && /^[a-z]+:[\w-]{1,40}$/i.test(key);
// The ending an account key names, without that "-2": "chase:0075-2" → "0075".
export const keyEnding = (key) => String(key).split(':')[1]?.split('-')[0];

// Pass only the number or its visible characters, without the site's mask.
export const memberSuffixOf = (value) => value?.slice(-5).toUpperCase() ?? null;

const NUMERIC_MEMBER = /^(?:(\d{4,14})|(?:[•*·.x\s-]{2,}|…\s*)(\d{4,5}))(?=\s|$)/i;

export function numericMemberSuffix(value = '') {
  const match = value.match(NUMERIC_MEMBER);
  return memberSuffixOf(match?.[1] ?? match?.[2]);
}

// The whole member number, for the copy button on an airline's or hotel's card: only when the page
// shows it whole (6 characters or more), never a masked one ("•••• 5678"). Banks' card numbers and
// Bilt's Member ID are never kept whole.
export const memberNumberOf = (value) => (/^[A-Z0-9]{6,}$/i.test(value ?? '') ? value.toUpperCase() : null);

export const numericMemberNumber = (value = '') => memberNumberOf(value.match(NUMERIC_MEMBER)?.[1]);

// The account with its whole number, when it has one that ends in the account's suffix.
export const withMemberNumber = (account, number) =>
  (number && account.memberSuffix && number.endsWith(account.memberSuffix) ? { ...account, memberNumber: number } : account);

// Some detail pages in the same refresh tab display fewer characters than the overview.
export const compatibleMemberSuffix = (left, right) => left.endsWith(right) || right.endsWith(left);

export const preferMemberSuffix = (left, right) => (right?.length ?? 0) > (left?.length ?? 0) ? right : left;

// The fifth character cannot be recovered from a saved four-character ending.
export function normalizeMemberAccount(account) {
  if (!account || !Object.hasOwn(account, 'memberLast4')) return account;
  const { memberLast4, ...current } = account;
  return { ...current, memberSuffix: current.memberSuffix ?? memberLast4 };
}
