// The interface language: Chinese (the text in the code) or English (i18n-en.js), for the popup,
// notifications and the messages the worker sends the popup. The user's choice is kept in
// chrome.storage.local (`language`: 'auto', 'zh' or 'en') so the popup and the worker agree;
// 'auto' follows Chrome's own language (Chinese for any zh-*, English for anything else).
//
// t(text, params) looks the Chinese text up: in English it gives the dictionary's entry (a string,
// or a function of params for plurals), else the text itself. "{name}" in the result is replaced
// by params.name. Text the sites wrote (award names, tiers) is not in the dictionary and comes
// back as it is, so t() can be given any stored label.
//
// What is stored is mostly made at display time; what a read writes down for later (a warning, an
// IHG certificate's windows) is in the language of the moment it was read, until the next read.

import { EN } from './i18n-en.js';

export const LANGUAGE_KEY = 'language';
export const LANGUAGE_PREFS = ['auto', 'zh', 'en'];

let current = 'zh';

function browserLanguage() {
  let tag = null;
  try {
    tag = globalThis.chrome?.i18n?.getUILanguage?.() ?? null;
  } catch {}
  // Nothing to go by (tests, a page without chrome.i18n): the language the code is written in.
  return !tag || /^zh\b/i.test(tag) ? 'zh' : 'en';
}

export const languagePref = (value) => (LANGUAGE_PREFS.includes(value) ? value : 'auto');
export const resolveLanguage = (pref) => (pref === 'zh' || pref === 'en' ? pref : browserLanguage());

export function setLanguage(pref) {
  current = resolveLanguage(pref);
  return current;
}
export const language = () => current;
export const isEnglish = () => current === 'en';

const fill = (template, params) =>
  template.replace(/\{(\w+)\}/g, (whole, key) => (Object.hasOwn(params, key) ? String(params[key] ?? '') : whole));

export function t(text, params = null) {
  const entry = current === 'en' ? EN[text] : undefined;
  if (typeof entry === 'function') return entry(params || {});
  const template = entry ?? text;
  return params ? fill(template, params) : template;
}

// Names in a row: "Hyatt、Marriott" / "Hyatt, Marriott".
export const listText = (items) => items.join(current === 'en' ? ', ' : '、');
// Two or more together, or to choose from: "a 和 b 和 c" / "a, b and c", "a 或 b" / "a or b".
const series = (items, word, zh) => (current !== 'en' ? items.join(zh)
  : items.length > 2 ? `${items.slice(0, -1).join(', ')} ${word} ${items.at(-1)}` : items.join(` ${word} `));
export const andText = (items) => series(items, 'and', ' 和 ');
export const orText = (items) => series(items, 'or', ' 或 ');
// Chinese text runs on without spaces; English needs one between sentences.
export const sentences = (parts) => parts.filter(Boolean).join(current === 'en' ? ' ' : '');

// The saved choice ('auto' when none). The popup reads it before its first render; the worker
// before it answers a request or runs an event (languageLoaded, read once), then follows changes
// made in the popup (followLanguage).
export async function savedLanguagePref() {
  const stored = await Promise.resolve(globalThis.chrome?.storage?.local?.get(LANGUAGE_KEY)).catch(() => null);
  return languagePref(stored?.[LANGUAGE_KEY]);
}
export const loadLanguage = async () => setLanguage(await savedLanguagePref());
let loaded = null;
let settled = false;
export const languageLoaded = () => (loaded ??= loadLanguage().finally(() => { settled = true; }));
// Whether it has been read: a request then runs at once, with no extra wait that would change the
// order of what it does with other events.
export const languageSettled = () => settled;
export function followLanguage() {
  globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && LANGUAGE_KEY in changes) setLanguage(languagePref(changes[LANGUAGE_KEY].newValue));
  });
}
