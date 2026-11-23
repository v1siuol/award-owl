// Several accounts of one program in one browser profile. A site is signed in to one account at a
// time, so a read gets whichever that is: the site's refresh status keeps which accounts its last
// signed-in read got (signedInAccounts, account keys), and a card can tell whether it is the one.
// Pure: no chrome.* here.
//
// A sign-in is one account, or for Chase the cards of one sign-in: the group of cards saved from
// one list read (chaseAccountGroup). Only accounts with a member number take part: a site that
// shows none (Bilt) keeps one record.

import { CHASE, chaseAccountGroup, listed } from './chase.js';
import { compatibleMemberSuffix } from './member-suffix.js';

const parts = (key) => {
  const at = String(key).indexOf(':');
  return at < 0 ? [key, ''] : [key.slice(0, at), key.slice(at + 1)];
};

// One account under two keys: a detail page can show fewer characters of the number ("hyatt:6789"
// and "hyatt:6789A" are one account). A Chase card kept apart from another sign-in's card with
// the same ending ("chase:0075-2", chase.js chaseCardKeys) is its own.
export function sameAccount(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [pa, sa] = parts(a);
  const [pb, sb] = parts(b);
  const plain = (s) => s.length >= 4 && s !== 'default' && !s.includes('-');
  return pa === pb && plain(sa) && plain(sb) && compatibleMemberSuffix(sa, sb);
}

// The keys a read signed in got, from what it saved: only those with a member number.
export const signedInKeys = (records) =>
  [...new Set(records.filter((record) => record?.account?.memberSuffix).map((record) => record.accountKey))];

// The program's sign-ins among the stored accounts: lists of accounts (one each, or Chase's groups).
// A Chase card gone from its list (chase.js markMissingChaseCards) is nobody's sign-in any more.
export function loginsOf(program, accounts) {
  const mine = accounts.filter((acc) => acc.program === program?.id && acc.account?.memberSuffix && listed(acc));
  if (program?.id !== CHASE.id) return mine.map((acc) => [acc]);
  const groups = new Map();
  for (const acc of mine) groups.set(chaseAccountGroup(acc), [...(groups.get(chaseAccountGroup(acc)) || []), acc]);
  return [...groups.values()];
}

// The card that names a sign-in: the first whose ending no other sign-in of the program has, so a
// Chase group is not named by the ending it shares with another (chase.js chaseCardKeys).
export function namingAccount(login, accounts) {
  const keys = new Set(login.map((acc) => acc.accountKey));
  const elsewhere = new Set(accounts.filter((acc) => acc.program === login[0]?.program && !keys.has(acc.accountKey))
    .map((acc) => acc.account?.memberSuffix));
  const shown = login.filter(listed);
  const named = shown.length ? shown : login;
  return named.find((acc) => !elsewhere.has(acc.account?.memberSuffix)) || named[0];
}

// Whether a program's cards are told apart by who is signed in: two or more stored sign-ins.
export const tellsAccountsApart = (program, accounts) => loginsOf(program, accounts).length > 1;

// A sign-in got by a read of `keys`.
const isIn = (login, keys) => login.some((acc) => keys.some((key) => sameAccount(key, acc.accountKey)));

// The stored sign-in the site is signed in as, when it is another one than `login` (a list of
// accounts); else null (this one, or nobody known).
export function otherSignedIn(status, login, accounts) {
  const keys = status?.signedInAccounts || [];
  if (!keys.length || isIn(login, keys)) return null;
  const program = { id: login[0]?.program };
  return loginsOf(program, accounts).find((other) => other[0].accountKey !== login[0].accountKey && isIn(other, keys)) || null;
}

// Whether a read that got `keys` got the account a wait expects (one key of the sign-in).
export const readExpected = (keys, expect) => !expect || keys.some((key) => sameAccount(key, expect));

// Whether a read that got `keys` got what a wait is for: one account (wait.expect), any account of
// one profile (wait.profile: one already its own, or one new to AwardOwl, which the read gave to
// that profile), or anyone. ownerOf: an account key's profile.
export function readWanted(keys, wait, ownerOf) {
  if (wait?.expect) return readExpected(keys, wait.expect);
  if (wait?.profile) return keys.some((key) => ownerOf(key) === wait.profile);
  return true;
}

// What a sign-in wait for `expect` (an account key) or `profile` (a profile id) waits for, and
// whether it has already seen the site signed out: signed out, or already signed in as that
// account (or one of that profile's), there is no sign-out to wait for. {} waits for anyone.
// state: the worker's (records with their profiles, profiles, auto: each site's refresh status).
export function waitTarget(state, programId, expect = null, profile = null) {
  const target = expect ? { expect } : profile && state.profiles?.some(({ id }) => id === profile) ? { profile } : null;
  if (!target) return {};
  const status = state.auto?.[programId];
  const signedIn = status?.lastResult === 'login-needed' ? [] : status?.signedInAccounts || [];
  return { ...target, sawSignedOut: !signedIn.length || readWanted(signedIn, target, (key) => state.records?.[key]?.profile) };
}
