// Several accounts of one program in one browser profile. A site is signed in to one account at a
// time, so a read gets whichever that is: the site's refresh status keeps which accounts its last
// signed-in read got (signedInAccounts, account keys), and a card can tell whether it is the one.
// Pure: no chrome.* here.
//
// A sign-in is one account, or for a program whose sign-in holds several cards (programs.js
// groupsCards: Chase, BofA, Discover) the cards saved from one list read (accountGroup). Only accounts with a member number take part: a site that
// shows none (Bilt) keeps one record.

import { listed } from './chase.js';
import { compatibleMemberSuffix } from './member-suffix.js';
import { accountGroup, programById } from './programs.js';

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

// The program's sign-ins among the stored accounts: lists of accounts (one each, or a group's cards).
// A Chase card gone from its list (chase.js markMissingChaseCards) is nobody's sign-in any more.
export function loginsOf(program, accounts) {
  const mine = accounts.filter((acc) => acc.program === program?.id && acc.account?.memberSuffix && listed(acc));
  if (!programById(program?.id)?.groupsCards) return mine.map((acc) => [acc]);
  const groups = new Map();
  for (const acc of mine) groups.set(accountGroup(acc), [...(groups.get(accountGroup(acc)) || []), acc]);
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
// Amex: a read gets only the card picked on the site, so its cards are not told apart by sign-in.
export const tellsAccountsApart = (program, accounts) => program?.id !== 'amex' && loginsOf(program, accounts).length > 1;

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

// Whether a read that got `keys` got what a wait is for: one account (wait.expect), another account
// than the one signed in when the wait began (wait.another; wait.from: that one's keys), one stored
// or new to AwardOwl, which the read added; or anyone.
export function readWanted(keys, wait) {
  if (wait?.expect) return readExpected(keys, wait.expect);
  if (wait?.another) return keys.some((key) => !(wait.from || []).some((was) => sameAccount(was, key)));
  return true;
}

// `keys` and every card of the stored sign-ins they belong to. A Chase read of one card's own page
// (the quarterly follow-up, a visit to a card's home) saves that card alone, so the site's status
// keeps its one key, though the site is signed in to the card's whole group.
function wholeSignIns(state, programId, keys) {
  if (!keys.length) return keys;
  const logins = loginsOf({ id: programId }, Object.values(state.records || {})).filter((login) => isIn(login, keys));
  return [...new Set([...keys, ...logins.flat().map((acc) => acc.accountKey)])];
}

// What a sign-in wait waits for, and whether it has already seen the site signed out. expect (an
// account key): that account; signed out, or already signed in as its sign-in, there is no
// sign-out to wait for. another: the user signs in to another account, to add it (or one stored),
// so the sign-in now (from: all its keys) has to sign out first. Neither: {}, anyone. state: the
// worker's (records; auto: each site's refresh status).
export function waitTarget(state, programId, expect = null, another = false) {
  const status = state.auto?.[programId];
  const signedIn = wholeSignIns(state, programId, status?.lastResult === 'login-needed' ? [] : status?.signedInAccounts || []);
  if (expect) return { expect, sawSignedOut: !signedIn.length || readExpected(signedIn, expect) };
  if (another) return { another: true, from: signedIn, sawSignedOut: !signedIn.length };
  return {};
}
