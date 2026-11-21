// The user's own order of account cards, as a list of account keys. Pure: the popup keeps the list.

// Items in the saved order; keys the list doesn't know (a new account) follow in their own order.
export function applyOrder(items, order, keyOf = (item) => item.accountKey) {
  const rank = new Map((order || []).map((key, i) => [key, i]));
  return items
    .map((item, i) => ({ item, i, r: rank.has(keyOf(item)) ? rank.get(keyOf(item)) : Infinity }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(({ item }) => item);
}

// The order after moving `key` to just before (or after) `target`. `keys` is the current order.
export function moveKey(keys, key, target, after = false) {
  if (key === target || !keys.includes(key) || !keys.includes(target)) return [...keys];
  const rest = keys.filter((k) => k !== key);
  const at = rest.indexOf(target) + (after ? 1 : 0);
  return [...rest.slice(0, at), key, ...rest.slice(at)];
}

// The order after moving `key` one place up (-1) or down (+1).
export function stepKey(keys, key, step) {
  const i = keys.indexOf(key);
  const j = i + step;
  if (i === -1 || j < 0 || j >= keys.length) return [...keys];
  const next = [...keys];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}
