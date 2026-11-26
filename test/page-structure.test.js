// The selectors the read options rely on, against the structure of the real pages, as AwardOwl's
// debug log kept it (test/fixtures/outlines: shapes of text only, no personal data; hashed CSS class
// lists and stripes the reads do not use were trimmed). The parser tests use hand-made pages; these
// say whether the site still has what those pages assume. When a site changes, save the new
// structure from the debug log ("读过的页面结构") next to the old one and point the test at it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { AEROPLAN, aeroplanReadOptions, aeroplanSignedIn, parseAeroplanPage } from '../src/lib/aeroplan.js';
import { CATHAY, cathayReadOptions, cathaySignedIn, parseCathayPage } from '../src/lib/cathay.js';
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

// Aeroplan's structure (November 2026) with the account menu opened, as a read leaves it (the menu
// is kept once, in the Status outline: it is the same header on every page).
// The parser runs on it with the units, fixed words, written back: "aaa" was "pts", "AAA" was "SQC".
const aeroplanPage = (name) => {
  const { document, location } = outlineDom(outline(`aeroplan-${name}-2026-11`));
  const find = (selector) => document.querySelectorAll(checkableSelector(selector, document));
  const html = document.body.innerHTML.replace(/(<label[^>]*>) aaa </g, '$1 pts <').replace(/(<label[^>]*>) AAA </g, '$1 SQC <')
    .replace(/(role="group">) 9 aaa </, '$1 9 pts <');
  const parsed = parseAeroplanPage({ html, url: location.href, today: '2026-11-26', capturedAt: '2026-11-26T00:00:00Z' });
  return { document, location, find, options: aeroplanReadOptions(location.href), parsed };
};

test('Aeroplan Status (November 2026): the account menu, its member number, the tier and the points and SQC', () => {
  const { location, find, options, parsed } = aeroplanPage('dashboard');
  assert.equal(location.href, AEROPLAN.overviewUrl);
  assert.equal(find(options.ready.selector).length, 2, 'the points and the SQC');
  const [menu] = options.open;
  for (const selector of [menu.selector, menu.waitFor, menu.content.selector, menu.close, aeroplanSignedIn.selector]) {
    assert.equal(find(selector).length, 1, selector);
  }
  // The texts are shapes: "999 999 999", "9 aaa", "9 AAA".
  assert.equal(parsed.ok, true);
  assert.equal(parsed.record.account.memberSuffix, '99999');
  assert.equal(parsed.record.points.balance, 9);
  assert.deepEqual(parsed.record.tierProgress, { year: 2026, sqc: 9 });
});

test('Aeroplan Activity (November 2026): each transaction\'s date block and amount', () => {
  const { location, find, options } = aeroplanPage('activity');
  assert.equal(location.href, AEROPLAN.activityUrl);
  assert.equal(find(options.ready.selector).length, 2);
  assert.match(find('.date-block')[0].textContent.replace(/\s+/g, ' ').trim(), /^Aaa 99 9999$/);
  assert.equal(find('.point-transaction').length, 2);
});

test('Aeroplan eUpgrades (November 2026): the credit count, its accordion and the batches it lists once open', () => {
  const { location, find, options, parsed } = aeroplanPage('eupgrades');
  assert.equal(location.href, AEROPLAN.eUpgradesUrl);
  assert.equal(find(options.ready.selector).length, 1);
  const [credits] = options.open;
  assert.equal(find(credits.selector).length, 1);
  assert.equal(find(credits.waitFor).length, 1, 'opened, the button says so');
  assert.match(find(credits.selector)[0].textContent.replace(/\s+/g, ' '), /9 aaaaaaa aaaaaaaaa/, 'the shape of "5 credits available"');
  const [batch] = find('.eupgrade-tab-expiring-credit-item');
  assert.deepEqual(['amount', 'expiring', 'expiry'].map((part) => batch.querySelector(`.eupgrade-tab-expiring-credit-${part}`).textContent.trim()),
    ['9 aaaaaaa', 'Aaaaaaa', 'Aaa 9, 9999']);
  // The menu is not in this outline: the parser's own markers are.
  assert.equal(parsed.reason, 'missing-account-data');
});

// Cathay's Membership summary (November 2026), with the header's account panel. The texts are shapes:
// "9999999999" for the number, "9" for the miles and the Status Points.
test('Cathay Membership summary (November 2026): the header\'s number, the summary\'s boxes and the parser\'s markers', () => {
  const { document, location } = outlineDom(outline('cathay-summary-2026-11'));
  const find = (selector) => document.querySelectorAll(checkableSelector(selector, document));
  assert.equal(location.href, CATHAY.summaryUrl);
  const options = cathayReadOptions(location.href);
  assert.equal(find(options.ready.selector).length, 1, options.ready.selector);
  const [header] = find(cathaySignedIn.selector);
  assert.equal(header.textContent.trim(), '9999999999');
  assert.match(header.textContent.trim(), new RegExp(cathaySignedIn.text));
  for (const selector of ['.mpo_membership-status', '.mpo_miles-details-cur-points b', '.mpo_points-details-status-points b', '.mpo_points-details-period-time b']) {
    assert.equal(find(selector).length, 1, selector);
  }
  assert.equal(find('.mpo_membership-box-value').length, 2, 'the number, then the status');
  const parsed = parseCathayPage({ html: document.body.innerHTML, url: location.href, today: '2026-11-26', capturedAt: '2026-11-26T00:00:00Z' });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.record.account.memberSuffix, '99999');
  assert.equal(parsed.record.points.balance, 9);
  assert.deepEqual(parsed.record.tierProgress, { year: 2026, statusPoints: 9 });
});

test('outline selectors keep only the attribute conditions the outline can answer', () => {
  const { document } = outlineDom('https://example.com/\n<div class="a" role="list">\n  <button type="button">');
  assert.equal(checkableSelector('div.a[role="list"] button[wa_lnk="x"][type="button"]', document), 'div.a[role="list"] button[type="button"]');
});
