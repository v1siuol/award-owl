import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PROGRAMS } from '../src/lib/programs.js';
import { readOptionsProblems } from '../src/lib/read-options.js';
import { normalizeSettings } from '../src/lib/store.js';

test('every program page asks readPage only for options it understands', () => {
  const settingsList = [normalizeSettings(), normalizeSettings({ unitedTrackers: [] })];
  for (const program of PROGRAMS) {
    for (const url of new Set([program.openUrl, ...program.pages.map((page) => page.url)])) {
      for (const settings of settingsList) {
        assert.deepEqual(readOptionsProblems(program.readOptions(url, settings)), [], `${program.id} ${url}`);
      }
    }
  }
});

test('option problems are named by key', () => {
  assert.deepEqual(readOptionsProblems({ ready: { selector: 'main' }, expand: false }), []);
  assert.deepEqual(readOptionsProblems({ readyAfter: 5 }), ['readyAfter: unknown option']);
  assert.deepEqual(readOptionsProblems({ ready: { text: '(' } }), ['ready: not valid', 'ready.text: not valid']);
  assert.deepEqual(readOptionsProblems({ expandField: 'coupons' }), ['expandField: not valid']);
  assert.deepEqual(readOptionsProblems({ open: [{ selector: 'button', field: 'coupons' }] }),
    ['open: not valid', 'open[0].text: missing', 'open[0].field: not valid']);
});
