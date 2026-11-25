import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { rewardParts } from '../src/lib/awards.js';
import { spanText } from '../src/lib/dates.js';
import { EN } from '../src/lib/i18n-en.js';
import { language, languagePref, listText, resolveLanguage, setLanguage, t } from '../src/lib/i18n.js';
import { maskText, memberText } from '../src/lib/mask.js';
import { agoText, nextStep } from '../src/lib/next-step.js';
import { oneClickStatus } from '../src/lib/one-click-status.js';
import { programById } from '../src/lib/programs.js';
import { tierGapText } from '../src/lib/tiers.js';
import { normalizeSettings } from '../src/lib/store.js';

const SRC = new URL('../src/', import.meta.url).pathname;
const files = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : path.endsWith('.js') ? [path] : [];
});
// The code a reader sees, without comments (a line's own // comment, or a whole comment line).
const codeLines = (path) => readFileSync(path, 'utf8').split('\n')
  .filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line))
  .map((line) => line.replace(/\s\/\/ .*$/, ''));
const CJK = /[一-鿿]/;
// The page script runs in the site's page, apart from the extension's modules: its few words are for
// the developer. The dictionary is the translation itself.
const SKIP = /(?:page\/read-page|lib\/i18n(?:-en)?)\.js$/;
const sources = files(SRC).filter((path) => !SKIP.test(path));
const CJK_STRING = /'((?:[^'\\\n]|\\.)*[一-鿿](?:[^'\\\n]|\\.)*)'/g;
const unescape = (literal) => JSON.parse(`"${literal.replace(/\\'/g, "'").replace(/"/g, '\\"')}"`);

test('every Chinese string in the code has its English', () => {
  const missing = [];
  for (const path of sources) {
    for (const line of codeLines(path)) {
      for (const [, literal] of line.matchAll(CJK_STRING)) {
        const key = unescape(literal);
        if (!(key in EN)) missing.push(`${path.slice(SRC.length)}: ${key}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('no Chinese is put together in a template, where t() cannot see it', () => {
  const found = [];
  for (const path of sources) {
    for (const line of codeLines(path)) {
      // Regular expressions read Chinese pages; a template is only words written here.
      // Quoted strings inside one go through t() (checked above): only the template's own text counts.
      const own = line.replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
      const templates = [...own.matchAll(/`[^`]*`/g)].map(([text]) => text).filter((text) => CJK.test(text));
      if (templates.length) found.push(`${path.slice(SRC.length)}: ${line.trim()}`);
    }
  }
  assert.deepEqual(found, []);
});

test('the dictionary keeps the placeholders of its Chinese', () => {
  const names = (text) => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort();
  for (const [key, value] of Object.entries(EN)) {
    if (typeof value !== 'string') continue;
    assert.deepEqual(names(value), names(key), key);
  }
});

test('the language: auto follows Chrome, else the choice; t() fills placeholders', (t_) => {
  t_.after(() => setLanguage('zh'));
  assert.equal(languagePref('fr'), 'auto');
  assert.equal(resolveLanguage('auto'), 'zh', 'nothing to go by: Chinese');
  globalThis.chrome = { i18n: { getUILanguage: () => 'en-US' } };
  try {
    assert.equal(resolveLanguage('auto'), 'en');
    globalThis.chrome.i18n.getUILanguage = () => 'zh-TW';
    assert.equal(resolveLanguage('auto'), 'zh');
  } finally {
    delete globalThis.chrome;
  }
  assert.equal(setLanguage('zh'), 'zh');
  assert.equal(t('{name} 还剩 {amount}', { name: 'Dining', amount: '$10.00' }), 'Dining 还剩 $10.00');
  assert.equal(t('Free Night Award'), 'Free Night Award', 'words from a site come back as they are');
  setLanguage('en');
  assert.equal(language(), 'en');
  assert.equal(t('{name} 还剩 {amount}', { name: 'Dining', amount: '$10.00' }), 'Dining: $10.00 left');
  assert.equal(t('{n} 分钟前', { n: 1 }), '1 minute ago');
  assert.equal(t('{n} 分钟前', { n: 12 }), '12 minutes ago');
  assert.equal(listText(['Hyatt', 'Marriott']), 'Hyatt, Marriott');
});

test('in English: spans, member endings, awards and the status box', (t_) => {
  t_.after(() => setLanguage('zh'));
  setLanguage('en');
  assert.equal(spanText('2026-11-24', '2028-10-24'), '1 year 11 months');
  assert.equal(spanText('2026-11-24', '2026-11-25'), '1 day');
  assert.equal(agoText(new Date(Date.now() - 3 * 3600_000).toISOString(), Date.now()), '3 hours ago');
  assert.equal(memberText('6789A'), 'ending 6789A');
  assert.deepEqual(rewardParts({ label: 'United Club 单次通行证', type: 'club-pass', quantity: 2 }), { name: 'United Club one-time pass', value: '2 passes' });
  assert.deepEqual(rewardParts({ label: 'PlusPoints', type: 'plus-points', quantity: 40 }), { name: 'PlusPoints', value: '40 pts' });
  const status = oneClickStatus({ ok: true, results: [{ programId: 'hyatt', programName: 'World of Hyatt', ok: true, result: 'ok',
    changes: ['a', 'b'], steps: [] }, { programId: 'marriott', programName: 'Marriott Bonvoy', ok: true, result: 'ok', skipped: true, changes: [], steps: [],
    text: 'Marriott Bonvoy: not signed in' }] }, null);
  assert.equal(status.text, 'Updated; skipped Marriott Bonvoy');
  const gap = tierGapText('hyatt', { year: 2026, nights: 12, basePoints: 3100 }, 'Discoverist');
  assert.equal(CJK.test(gap), false, gap);
  const step = nextStep({ dashboard: { accounts: [], hasSavedAccounts: true, settings: normalizeSettings({ syncPrograms: [] }) } });
  assert.equal(step.text, 'No sites turned on');
  assert.equal(programById('united').balanceLabel, 'Miles', "a program's words follow the language");
  setLanguage('zh');
  assert.equal(programById('united').balanceLabel, '里程');
});

test('hide numbers masks English lines as it does Chinese ones', () => {
  assert.equal(maskText('Read points balance 87,250'), 'Read points balance •••');
  assert.equal(maskText('Points +1,000 (381 → 1,381)'), 'Points +••• (••• → •••)');
  assert.equal(maskText('Chase Ultimate Rewards: ending 02468 Points +1,000'), 'Chase Ultimate Rewards: ending ••••• Points +•••');
  assert.equal(maskText('New: PlusPoints 40 pts (Expires 2027-01-31)'), 'New: PlusPoints ••• pts (Expires 2027-01-31)');
  assert.equal(maskText('2026 nights 12'), '2026 nights 12', 'tier progress stays');
  assert.equal(maskText('Loyalty Points 12,000 → 14,000'), 'Loyalty Points 12,000 → 14,000', 'tier progress stays');
});
