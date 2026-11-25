// The worker words its answers and notifications in the language the popup saved
// (chrome.storage.local `language`, lib/i18n.js), and follows a change at once.

import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

import { setLanguage } from '../src/lib/i18n.js';
import { local, reset, send } from '../test-support/fake-chrome.js';

beforeEach(() => reset());
after(() => setLanguage('zh'));

test('the worker answers in the saved language, and keeps it when all data is deleted', async () => {
  assert.equal((await send({ type: 'exportData', format: 'json' })).error, '还没有数据可以导出。');
  await local.set({ language: 'en' });
  assert.equal((await send({ type: 'exportData', format: 'json' })).error, 'Nothing to export yet.');
  assert.equal((await send({ type: 'clearAll' })).ok, true);
  assert.equal(local.dump().language, 'en', 'a preference, not data');
  assert.equal((await send({ type: 'exportData', format: 'json' })).error, 'Nothing to export yet.');
  await local.set({ language: 'zh' });
  assert.equal((await send({ type: 'exportData', format: 'json' })).error, '还没有数据可以导出。');
});
