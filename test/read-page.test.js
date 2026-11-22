// readPage's click safety, against a minimal fake page: an expand control ("View all") is only
// clicked when no link around it would navigate.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readPage } from '../src/page/read-page.js';

const PAGE = 'https://www.hyatt.com/profile/en-US/awards';

// A page whose <main> holds one "View all" button; `around(button, document)` wraps it.
function fakePage(around = () => {}) {
  let clicks = 0;
  const document = {};
  const button = {
    localName: 'button', type: 'button', form: null, disabled: false, innerText: 'View all', textContent: 'View all',
    parentElement: null, getRootNode: () => document,
    getAttribute: () => null, hasAttribute: () => false, closest: () => null,
    getClientRects: () => [{}], getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0 }),
    click: () => { clicks += 1; },
  };
  around(button, document);
  const main = { querySelectorAll: () => [button] };
  Object.assign(document, {
    body: { innerText: '', outerHTML: '<main></main>' },
    title: 'My Awards',
    documentElement: { scrollHeight: 100 },
    querySelector: (selector) => (selector === 'main' ? main : null),
    querySelectorAll: () => [],
    getElementsByTagName: () => ({ length: 1 }),
  });
  return { document, clicks: () => clicks };
}

const link = (attrs, document) => ({
  localName: 'a', parentElement: null, getRootNode: () => document,
  getAttribute: (name) => attrs[name] ?? null,
  getAttributeNS: (_, name) => attrs[`xlink:${name}`] ?? null,
});

function useFakePage(t, page) {
  const saved = Object.fromEntries(['document', 'location', 'window', 'MutationObserver'].map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, {
    document: page.document,
    location: new URL(PAGE),
    window: { scrollY: 0, innerWidth: 800, innerHeight: 600, scrollTo: () => { page.scrolled = true; }, dispatchEvent: () => {} },
    MutationObserver: class { observe() {} disconnect() {} },
  });
  t.after(() => Object.assign(globalThis, saved));
}

async function expandClicks(t, page) {
  const saved = Object.fromEntries(['document', 'location', 'window', 'MutationObserver'].map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, {
    document: page.document,
    location: new URL(PAGE),
    window: { scrollY: 0, innerWidth: 800, innerHeight: 600, scrollTo: () => {}, dispatchEvent: () => {} },
    MutationObserver: class { observe() {} disconnect() {} },
  });
  t.after(() => Object.assign(globalThis, saved));
  const read = await readPage({ readOnly: true, expand: true, maxClicks: 1, expectedPage: PAGE });
  assert.ok(read, 'the read finishes');
  return page.clicks();
}

test('a plain expand button is clicked', async (t) => {
  assert.equal(await expandClicks(t, fakePage()), 1);
});

test('an expand button inside a real link is never clicked', async (t) => {
  const page = fakePage((button, document) => { button.parentElement = link({ href: '/awards/123' }, document); });
  assert.equal(await expandClicks(t, page), 0);
});

test('an expand button inside an SVG link is never clicked', async (t) => {
  const page = fakePage((button, document) => { button.parentElement = link({ 'xlink:href': '/awards/123' }, document); });
  assert.equal(await expandClicks(t, page), 0);
});

test('an expand button in a shadow root whose host sits in a link is never clicked', async (t) => {
  const page = fakePage((button, document) => {
    const host = { localName: 'award-card', parentElement: link({ href: '/awards/123' }, document), getRootNode: () => document };
    button.getRootNode = () => ({ host });
  });
  assert.equal(await expandClicks(t, page), 0);
});

test('an in-page link around an expand button does not stop it', async (t) => {
  const page = fakePage((button, document) => { button.parentElement = link({ href: '#awards' }, document); });
  assert.equal(await expandClicks(t, page), 1);
});

test('a passive read clicks and scrolls nothing, and says the list it read was only partly shown', async (t) => {
  const page = fakePage();
  useFakePage(t, page);
  const options = { passive: true, expand: false, open: [], readyMs: 0, expandField: 'awards', expectedPage: PAGE };
  const read = await readPage(options);
  assert.equal(page.clicks(), 0);
  assert.equal(page.scrolled, undefined);
  assert.deepEqual(read.partial, ['awards']);
});

test('a passive read of a list with no "Show more" left is complete', async (t) => {
  const page = fakePage((button) => { button.innerText = 'Book now'; button.textContent = 'Book now'; });
  useFakePage(t, page);
  const read = await readPage({ passive: true, expand: false, open: [], readyMs: 0, expandField: 'awards', expectedPage: PAGE });
  assert.equal(read.partial, undefined);
});
