// readPage and isSignedIn in a DOM (jsdom, test-support/dom.js), with each site's own read options:
// panels opened and closed again, lists and links inside shadow roots, the quarterly tracker, the
// drawer a balance hides in, heading sections, and the sign-in probe. The pages are small copies of
// the parts each site's options rely on (the selectors and texts named there), not saved pages.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { aeroplanSignedIn } from '../src/lib/aeroplan.js';
import { boa, boaRewardsReads, boaRewardsUrl } from '../src/lib/boa.js';
import { CHASE, chaseReadOptions, chaseSignedIn, parseChasePage } from '../src/lib/chase.js';
import { DISCOVER, discoverReadOptions, discoverRewardsUrl, parseDiscoverPage } from '../src/lib/discover.js';
import { MARRIOTT, MARRIOTT_POINTS_BALANCE } from '../src/lib/marriott.js';
import { programById } from '../src/lib/programs.js';
import { unitedReadOptions } from '../src/lib/united.js';
import { isSignedIn, readPage } from '../src/page/read-page.js';
import { el, useDom } from '../test-support/dom.js';
import { useInstantClock } from '../test-support/instant-clock.js';

const CHASE_HOME = CHASE.overviewUrl;
const read = (url, options) => readPage({ ...options, expectedPage: url });

const BOA_REWARDS = 'https://secure.bankofamerica.com/customer/myrewards/points/landing.go';

test('BoA keeps the card, choice category and combined spending together', async (t) => {
  useInstantClock(t);
  const html = readFileSync(new URL('./fixtures/boa-rewards.html', import.meta.url), 'utf8');
  const url = `${BOA_REWARDS}?request_locale=en-us&adx=test-only&source=adc`;
  const { document } = useDom(t, { url, html });
  const panel = document.querySelector('[role="dialog"]');
  panel.remove();
  const opener = [...document.querySelectorAll('button')].find((node) => node.textContent === 'See spending progress');
  opener.onclick = () => document.body.append(panel);
  panel.querySelector('button').onclick = () => panel.remove();
  const page = await read(BOA_REWARDS, boa.readOptions(url));
  assert.equal(document.querySelector('[role="dialog"]'), null);
  const { record } = boa.parse(page);
  assert.equal(record.url, BOA_REWARDS, 'the card\'s own address (its adx) is not kept');
  assert.equal(record.accountKey, 'boa:4321');
  assert.equal(record.boaChoiceCategory, 'Online shopping');
  assert.equal(record.credits.boaRewards.balance.amount, 12.34);
  assert.deepEqual([record.boaSpending.quarter, record.boaSpending.spent, record.boaSpending.cap], ['2026 Q4', 123.45, 2500]);
  assert.equal(boa.parse({ ...page, html: page.html.replace('Customized Cash Rewards', 'Unlimited Cash Rewards') }).ok, false);
  assert.equal(boa.parse({ ...page, followCard: '4321' }).ok, true);
  assert.equal(boa.parse({ ...page, followCard: '6789' }).reason, 'card-mismatch', 'the page of another card than the link\'s');
});

test('BoA\'s overview gives each Customized Cash Rewards card, once, and the way to its Rewards page', async (t) => {
  useInstantClock(t);
  const html = readFileSync(new URL('./fixtures/boa-overview.html', import.meta.url), 'utf8');
  const { document } = useDom(t, { url: boa.openUrl, html: html.replace('</main>',
    '<a class="account-link" href="/myaccounts/brain/redirect.go?source=overview&target=acctDetails&adx=test-card-6789">Customized Cash Rewards Visa Signature - 6789</a></main>') });
  const page = await read(boa.openUrl, boa.readOptions(boa.openUrl));
  assert.equal(page.ready, true);
  assert.equal(page.anchors['signed-in'], 1);
  assert.doesNotMatch(page.html, /adx=/, 'the snapshot leaves the links\' addresses out');
  const parsed = boa.parse(page);
  assert.deepEqual(parsed.records.map(({ accountKey, sourcePage }) => [accountKey, sourcePage]), [['boa:4321', 'overview'], ['boa:6789', 'overview']]);
  assert.deepEqual(boaRewardsReads({ read: page, parsed }).pages, [
    { url: boaRewardsUrl('test-card-4321'), card: '4321' }, { url: boaRewardsUrl('test-card-6789'), card: '6789' }]);
  assert.match(boaRewardsUrl('test-card-4321'), /\/myaccounts\/brain\/redirect\.go\?target=rewards&adx=test-card-4321&source=adc$/);
  assert.ok(boa.isSiteUrl(boa.openUrl) && boa.followUp.via(boaRewardsUrl('x')));
  assert.equal(await isSignedIn(boa.signedIn.selector, 0, boa.signedIn.text), true);

  // Two cards with one ending can't be told apart; signed in with no such card, or not shown yet.
  const twin = { ...page, links: [...page.links, { label: 'Customized Cash Rewards Visa Signature - 4321', href: `${boaRewardsUrl('other')}` }] };
  assert.equal(boa.parse(twin).reason, 'ambiguous-card');
  assert.equal(boa.parse({ ...page, links: [] }).reason, 'no-card');
  assert.equal(boa.parse({ ...page, links: [], anchors: {} }).reason, 'no-data');
});

test('Discover waits for the current quarter, takes a scoped snapshot and leaves activation buttons alone', async (t) => {
  useInstantClock(t);
  const url = discoverRewardsUrl('AbC+dEf/123=');
  const html = readFileSync(new URL('./fixtures/discover-quarterly.html', import.meta.url), 'utf8');
  const { document } = useDom(t, { url, html: `${html}<aside>Unrelated account details</aside>` });
  let clicked = false;
  document.querySelector('.activate-btn').addEventListener('click', () => { clicked = true; });

  const page = await read(url, discoverReadOptions(url));
  assert.equal(page.ready, true);
  assert.deepEqual([page.anchors.card, page.anchors['current-quarter']], [1, 1]);
  assert.doesNotMatch(page.html, /Unrelated account details|July-September|January-March/);
  assert.equal(parseDiscoverPage({ ...page, followCard: '4321' }).record.discoverQuarterly.earned, 18.42);
  assert.equal(clicked, false);
});

test('Discover snapshots only the Discover tiles of the Capital One summary', async (t) => {
  useInstantClock(t);
  const url = DISCOVER.overviewUrl;
  const html = readFileSync(new URL('./fixtures/discover-overview.html', import.meta.url), 'utf8');
  useDom(t, { url, html });

  const page = await read(url, discoverReadOptions(url));
  assert.equal(page.ready, true);
  assert.deepEqual([page.anchors.account, page.anchors['discover-card']], [2, 1]);
  assert.doesNotMatch(page.html, /Venture|8765/);
  assert.deepEqual(parseDiscoverPage(page).cards, [{ id: 'AbC+dEf/123=', suffix: '4321' }]);
});

// Chase's rewards home (November 2026): the selected card's heading and balance in the page, the
// quarterly tracker in a tile, and in the header's shadow root the "Choose account" button. The
// button renders the card list into a panel appended to the body, its rows inside mds-list's
// shadow root, each a link to that card's home; Close removes the panel. `rows`: the list's rows
// (none: the panel stays empty, as in a background tab).
function chaseHome(t, { rows, tracker = '', radioRows = false, json = {} }) {
  return useDom(t, {
    url: CHASE_HOME,
    json,
    html: `
      <ur-nav-header data-displayed-balance="1,250"><nav-header></nav-header></ur-nav-header>
      <main>
        <h1>Chase Freedom Flex® (...0075)</h1>
        <div>1,250</div> <div>Available points</div>
        ${tracker}
      </main>`,
    build(document) {
      const header = document.querySelector('nav-header').attachShadow({ mode: 'open' });
      header.innerHTML = `<card-selector><button class="card-selector-button" wa_lnk="cc_cardselector_open">
        <div class="account-number">...0075</div> <div class="points">1,250 pts</div></button></card-selector>`;
      header.querySelector('button').addEventListener('click', () => {
        const panel = el(document, `<mds-slide-in-panel-modal data-is-mds-modal-render-target="true"><div role="dialog">
          <h2 id="-heading">Choose account</h2>
          <button class="mds-slide-in-panel__icon-button--close" aria-label="Close"></button>
          <div class="card-list"><mds-list list-type="quick-select"></mds-list></div></div></mds-slide-in-panel-modal>`);
        document.body.append(panel);
        panel.querySelector('mds-list').attachShadow({ mode: 'open' }).innerHTML = radioRows
          ? `<fieldset>${rows.map(([name, ending, points]) => `<div class="list-item--selectable">
            <label>${name} (...${ending})</label><span>${points} pts</span><input type="radio"></div>`).join('')}</fieldset>`
          : `<ul>${rows.map(([name, ending, points, ai]) =>
          `<li><a class="list-item__navigational" aria-label="Choose ${name} (...${ending})" href="/home?AI=${ai}">
            <span>${name} (...${ending})</span> <span>${points} pts</span></a></li>`).join('')}</ul>`;
        panel.querySelector('button').addEventListener('click', () => panel.remove());
      });
    },
  });
}

const TRACKER = `<div class="tile"><span>5% cash back this quarter</span>
  <div role="progressbar" aria-valuenow="12.34" aria-valuemin="0" aria-valuemax="75" aria-valuetext="$12.34/$75.00"></div></div>`;

test("Chase home: the chooser's cards are read from the panel it opens, with their links and the tracker, and the panel is closed", async (t) => {
  useInstantClock(t);
  const window = chaseHome(t, { tracker: `<div><h2 id="fivePercentCategoriesHeader">5% bonus categories</h2></div>
    <div><a class="tile-interactive"><div class="tileContent-demo"><span>Example stores and transit</span>
    <div><span>Oct-Dec</span>${TRACKER}</div></div></a></div>`,
    rows: [['Sapphire Preferred', '2468', '36,842', 100000002], ['Freedom Flex', '0075', '1,250', 100000001]] });
  const page = await read(CHASE_HOME, chaseReadOptions(CHASE_HOME));
  assert.equal(page.ready, true);
  assert.equal(page.opened, 1, 'Choose account was opened');
  assert.deepEqual(page.sectionMatches['chase-accounts'], ['Sapphire Preferred (...2468) 36,842 pts', 'Freedom Flex (...0075) 1,250 pts']);
  assert.deepEqual(page.links, [
    { label: 'Choose Sapphire Preferred (...2468)', href: `${CHASE_HOME}?AI=100000002` },
    { label: 'Choose Freedom Flex (...0075)', href: `${CHASE_HOME}?AI=100000001` },
  ], 'the links inside the shadow root, as absolute addresses');
  assert.deepEqual(page.meter, { matches: ['$12.34/$75.00'], percent: 16.45, categories: 'Example stores and transit', period: 'Oct-Dec' });
  assert.equal(page.anchors['open-1'], 1, 'the button is counted inside the header');
  assert.equal(window.document.querySelector('mds-slide-in-panel-modal'), null, 'the panel it opened is closed again');

  const parsed = parseChasePage({ ...page, capturedAt: '2026-11-22T12:00:00Z' });
  assert.deepEqual(parsed.records.map((r) => r.chaseQuarterlyCategories), [undefined, { quarter: '2026 Q4', text: 'Example stores and transit' }]);
  assert.ok(parseChasePage({ ...page, capturedAt: '2027-01-02T12:00:00Z' }).records.every((r) => !r.chaseQuarterlyCategories));
  assert.deepEqual(parsed.records.map((r) => [r.account.memberSuffix, r.points.balance, r.chaseCardName, r.chaseQuarterlyProgress?.value ?? null]),
    [['2468', 36_842, 'Sapphire Preferred', null], ['0075', 1_250, 'Freedom Flex', 12.34]]);
});

test('Chase reads each quick-select radio card and its balance from the chooser, and the other cards\' indexes', async (t) => {
  useInstantClock(t);
  const otherAccounts = [
    { accountIndex: '100000002', shortAccountNumber: '2468', accountName: 'Sapphire Preferred (...2468)', rewardsBalance: { amount: 36842 } },
    { accountIndex: '100000003', shortAccountNumber: '1357', accountName: 'Freedom Unlimited (...1357)' },
  ];
  chaseHome(t, { radioRows: true, json: { '/rest/common/other-accounts': otherAccounts }, rows: [
    ['Freedom Flex', '0075', '1,250'], ['Sapphire Preferred', '2468', '36,842'], ['Freedom Unlimited', '1357', '0'],
  ] });
  const page = await read(CHASE_HOME, chaseReadOptions(CHASE_HOME));
  assert.equal(page.ready, true);
  const parsed = parseChasePage(page);
  assert.deepEqual(parsed.records.map((r) => [r.chaseCardName, r.points.balance]),
    [['Freedom Flex', 1250], ['Sapphire Preferred', 36842], ['Freedom Unlimited', 0]]);
  assert.deepEqual(page.json.otherAccounts, otherAccounts.map(({ accountIndex, shortAccountNumber }) => ({ accountIndex, shortAccountNumber })),
    'only the index and the ending come back');
  const { chaseBenefitsUrl } = await import('../src/lib/chase-benefits.js');
  const { chaseQuarterlyReads } = await import('../src/lib/chase.js');
  assert.deepEqual(chaseQuarterlyReads({ read: page, parsed, saved: parsed.records, today: '2026-11-22' }).pages.at(-1),
    { url: chaseBenefitsUrl('100000002'), card: '2468', page: 'benefits', open: true }, 'the Sapphire\'s benefits, though the chooser has no links');
});

test('Chase home: a chooser that never fills (a background tab) is not ready, saves nothing, and is closed all the same', async (t) => {
  useInstantClock(t);
  const window = chaseHome(t, { rows: [] });
  const page = await read(CHASE_HOME, chaseReadOptions(CHASE_HOME));
  assert.equal(page.ready, false);
  assert.deepEqual(page.sectionMatches['chase-accounts'], []);
  assert.equal(parseChasePage(page).reason, 'card-list-incomplete');
  assert.equal(window.document.querySelector('mds-slide-in-panel-modal'), null);
});

test("the quarterly tracker leaves out last quarter's and a hidden one", async (t) => {
  useInstantClock(t);
  chaseHome(t, { rows: [['Freedom Flex', '0075', '1,250', 100000001]], tracker: `
    <div class="tile"><span>5% cash back last quarter</span>
      <div role="progressbar" aria-valuenow="75" aria-valuemin="0" aria-valuemax="75" aria-valuetext="$75.00/$75.00"></div></div>
    <div class="tile" aria-hidden="true"><span>5% cash back this quarter</span> <span>$50.00/$75.00</span>
      <div role="progressbar" aria-valuenow="50" aria-valuemin="0" aria-valuemax="75" aria-valuetext="$50.00/$75.00"></div></div>
    ${TRACKER}` });
  const page = await read(CHASE_HOME, chaseReadOptions(CHASE_HOME));
  assert.deepEqual(page.meter, { matches: ['$12.34/$75.00'], percent: 16.45 });
});

test('Marriott: a zero in the wallet is checked in the account drawer, and the awards panel is opened and closed', async (t) => {
  useInstantClock(t);
  const window = useDom(t, {
    url: MARRIOTT.overviewUrl,
    html: `
      <div data-testid="account-WalletWidget"><span class="wallet_widget_points-balance-value">0</span> <button>Awards 1</button></div>
      <button data-testid="common-static-SignInDrawer" class="rememberedBtn" aria-label="Jane's account">Jane</button>`,
    build(document) {
      const add = (html, opener, closer) => document.querySelector(opener).addEventListener('click', () => {
        const panel = el(document, html);
        document.body.append(panel);
        panel.querySelector(closer).addEventListener('click', () => panel.remove());
      });
      add(`<div aria-label="account-logged-in-panel"><h3>87,250 points</h3><button data-testid="close-icon">Close</button></div>`,
        '[data-testid="common-static-SignInDrawer"]', '[data-testid="close-icon"]');
      add(`<div id="gift-cards-modal"><button class="popup-close">Close</button><ul><li>Free Night Award</li></ul></div>`,
        '[data-testid="account-WalletWidget"] button', '.popup-close');
    },
  });
  const options = programById('marriott').readOptions(MARRIOTT.overviewUrl);
  assert.equal(options.pointsBalance, MARRIOTT_POINTS_BALANCE);
  const page = await read(MARRIOTT.overviewUrl, options);
  assert.equal(page.pointsBalance, 87_250, 'the drawer confirmed the balance');
  assert.equal(page.opened, 1);
  assert.match(page.html, /Free Night Award/, 'read while the panel was open');
  const { document } = window;
  assert.equal(document.querySelector('[aria-label="account-logged-in-panel"]'), null, 'the drawer is closed');
  assert.equal(document.querySelector('#gift-cards-modal'), null, 'and the awards panel');
});

test("United: a heading's section is its text up to the next heading of its rank", async (t) => {
  useInstantClock(t);
  const url = 'https://www.united.com/en/us/myunited';
  useDom(t, { url, html: `
    <main>
      <section><h2>PlusPoints</h2><p>Available: 40 PlusPoints</p><p>Expiring Jan 31, 2027</p></section>
      <section><h2>United Club passes</h2><p>2 passes available</p></section>
    </main>` });
  const page = await read(url, { ...unitedReadOptions(url), readyMs: 0 });
  assert.equal(page.sections.plusPoints, 'PlusPoints\nAvailable: 40 PlusPoints\nExpiring Jan 31, 2027');
});

test('the sign-in probe: a name is signed in, "Sign In / Join" is not, and an attribute can say it', async (t) => {
  useInstantClock(t);
  const window = useDom(t, { url: 'https://www.hyatt.com/', html: `
    <div data-locator="account-panel">Sign In / Join</div>
    <ur-nav-header data-displayed-balance=""></ur-nav-header>` });
  const { document } = window;
  assert.equal(await isSignedIn('[data-locator="account-panel"]'), false);
  document.querySelector('[data-locator="account-panel"]').textContent = 'Jane';
  assert.equal(await isSignedIn('[data-locator="account-panel"]'), true);
  const chase = () => isSignedIn(chaseSignedIn.selector, 8000, chaseSignedIn.text, chaseSignedIn.attribute);
  assert.equal(await chase(), false, 'Chase shows no balance in its header when signed out');
  document.querySelector('ur-nav-header').setAttribute('data-displayed-balance', '36,842');
  assert.equal(await chase(), true);
});

// Aeroplan's header is drawn late (about 4 seconds), signed in or signed out, never one then the
// other: the "Sign in" header ends the wait at once, and until either shows the probe keeps waiting.
test('the Aeroplan sign-in probe answers signed out as soon as the "Sign in" header shows', async (t) => {
  useInstantClock(t);
  const { document } = useDom(t, { url: 'https://www.aircanada.com/aeroplan/member/', html: '<header></header><main></main>' });
  const { selector, text, attribute, signedOut } = aeroplanSignedIn;
  const probe = () => isSignedIn(selector, 4000, text, attribute, signedOut);
  const started = Date.now();
  assert.equal(await probe(), false, 'no header yet: the whole wait');
  assert.ok(Date.now() - started >= 4000);
  document.querySelector('header').innerHTML = `<ac-account-menu><div class="ac-account-menu">
    <div class="ac-account-menu-button ac-account-menu-button-not-logged-in"><button>Join Aeroplan</button><button>Sign in</button></div></div></ac-account-menu>`;
  const signedOutAt = Date.now();
  assert.equal(await probe(), false);
  assert.equal(Date.now() - signedOutAt, 0, 'at once');
  document.querySelector('header').innerHTML = `<ac-account-menu><div class="ac-account-menu">
    <div class="ac-account-menu-button ac-account-menu-button-logged-in"><button class="ac-account-menu-logged-in-button">
    <span>Sample</span> <span>87,654 pts</span></button></div></div></ac-account-menu>`;
  assert.equal(await probe(), true);
  assert.equal(await isSignedIn(selector, 4000, text, attribute), true, 'without the marker, as a sign-in wait probes');
});

// chase.com's dashboard keeps changing while it is open: the read takes the credit's tile once it is
// there and the detail once its text shows, without waiting for the page to go quiet.
test("Chase's hotel credit is read as soon as its detail shows, on a page that never goes quiet", async (t) => {
  useInstantClock(t);
  const { chaseBenefitsReadOptions, chaseBenefitsUrl, parseHotelCredit } = await import('../src/lib/chase-benefits.js');
  const url = chaseBenefitsUrl('12345');
  const { document } = useDom(t, { url, html: `<main>
    <ul><li role="link" data-testid="nonFeaturedBenefits-1">3x points on Chase Travel*</li>
      <li role="link" data-testid="nonFeaturedBenefits-3">$100 annual Chase Travel hotel credit* Redeemed</li></ul>
    <div id="busy"></div></main>` });
  document.querySelector('[data-testid="nonFeaturedBenefits-3"]').onclick = () => document.querySelector('main').append(
    el(document, '<h2 data-testid="intro-benefit-title">$100 annual Chase Travel hotel credit</h2>'),
    el(document, '<div data-testid="benefit-status-tile">$40 of $100 earned. Start earning toward your next statement credit after your statement closing date on 7/28/2027.</div>'));
  let ticking = true;
  const tick = () => {
    if (!ticking) return;
    document.getElementById('busy').textContent = String(Date.now());
    setTimeout(tick, 100);
  };
  tick();
  const started = Date.now();
  const page = await read(new URL(url).origin + new URL(url).pathname, chaseBenefitsReadOptions());
  const took = Date.now() - started;
  ticking = false;
  assert.equal(page.ready, true, 'the credit\'s tile is found though another benefit\'s comes first');
  assert.equal(parseHotelCredit(page.html, '2026-11-24T12:00:00.000Z').earned, 40);
  assert.ok(took < 1500, `read in ${took} ms of page time`);
});

test("Chase's hotel credit is read from its detail when chase.com shows it straight away", async (t) => {
  useInstantClock(t);
  const { chaseBenefitsReadOptions, chaseBenefitsUrl, parseHotelCredit } = await import('../src/lib/chase-benefits.js');
  const url = chaseBenefitsUrl('12345');
  useDom(t, { url, html: `<main><h1 data-testid="intro-benefit-title">$100 annual Chase Travel hotel credit</h1>
    <div data-testid="benefit-status-tile">$100 of $100 earned. Start earning toward your next statement credit after your statement closing date on 7/28/2027.</div></main>` });
  const started = Date.now();
  const page = await read(new URL(url).origin + new URL(url).pathname, chaseBenefitsReadOptions());
  assert.equal(page.ready, true);
  assert.equal(parseHotelCredit(page.html, '2026-11-24T12:00:00.000Z').earned, 100);
  assert.ok(Date.now() - started < 1500, 'no wait for a tile that is not there');
});
