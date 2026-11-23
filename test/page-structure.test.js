// The selectors the read options rely on, against the structure of the real pages, as AwardOwl's
// debug log kept it (test/fixtures/outlines: shapes of text only, no personal data; hashed CSS class
// lists and stripes the reads do not use were trimmed). The parser tests use hand-made pages; these
// say whether the site still has what those pages assume. When a site changes, save the new
// structure from the debug log ("读过的页面结构") next to the old one and point the test at it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { CHASE, chaseReadOptions, chaseSignedIn } from '../src/lib/chase.js';
import { checkableSelector, findDeep, outlineDom } from '../test-support/outline-dom.js';

const outline = (name) => readFileSync(new URL(`./fixtures/outlines/${name}.txt`, import.meta.url), 'utf8');

test('Chase home (November 2026): the chooser button, its card list and the signed-in header are where the read looks', () => {
  const { document, location } = outlineDom(outline('chase-home-2026-11'));
  assert.equal(location.href, CHASE.overviewUrl);
  const options = chaseReadOptions(CHASE.overviewUrl);
  const [chooser] = options.open;
  const find = (selector, root = document) => findDeep(root, checkableSelector(selector, document));

  // The button, inside the header's shadow root, as ready and open name it.
  const [host] = document.querySelectorAll(chooser.shadowHost);
  assert.ok(host?.shadowRoot, `${chooser.shadowHost} has an open shadow root`);
  const buttons = find(chooser.selector, host.shadowRoot);
  assert.equal(buttons.length, 1, `one ${chooser.selector}`);
  assert.equal(options.ready.selector, chooser.selector);
  assert.match(buttons[0].textContent.replace(/\s+/g, ' '), /\.\.\.9999 9,999 aaa/, 'its ending and "pts" balance, in that order');

  // The card list the panel shows is the header's own mds-list (rendered into the panel on opening).
  assert.equal(find(chooser.snapshot.host, host.shadowRoot).length, 1, chooser.snapshot.host);
  assert.equal(document.querySelectorAll(checkableSelector(chaseSignedIn.selector, document)).length, 1, chaseSignedIn.selector);

  // The selected card's heading holds its ending; the tracker is a gauge with "$x/$y" beside it.
  assert.match(document.querySelector('main h1').textContent, /\(\.\.\.9999\)/);
  assert.match(document.querySelector('[class^="linearGaugeChart"]').textContent, /\$99\.99\/\$99\.99/);
});

test('outline selectors keep only the attribute conditions the outline can answer', () => {
  const { document } = outlineDom('https://example.com/\n<div class="a" role="list">\n  <button type="button">');
  assert.equal(checkableSelector('div.a[role="list"] button[wa_lnk="x"][type="button"]', document), 'div.a[role="list"] button[type="button"]');
});
