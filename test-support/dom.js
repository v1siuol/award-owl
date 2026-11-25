// A page for readPage to run in, in Node: jsdom for the DOM, selectors and open shadow roots, plus
// the little of a browser it leaves out. jsdom draws nothing, so these stand in:
//   innerText     the text with a line break around each block (jsdom has none)
//   getClientRects one box for an element on the page that is not [hidden] or display:none,
//                 none otherwise (jsdom always gives none), so "visible" means attached and shown
//   elementFromPoint nothing there (no layout to hit), so no dialog is taken to cover a control
//   scrollTo      nothing (jsdom only logs that it is missing)
// readPage reads the globals a page script sees (document, location, window, ...): useDom puts the
// page's own there for the test and takes them back after it.

import { JSDOM } from 'jsdom';

const BLOCK = /^(?:address|article|aside|blockquote|dd|div|dl|dt|fieldset|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tr|ul)$/;

function innerText(node) {
  if (node.nodeType === 3) return node.nodeValue;
  if (node.nodeType !== 1 && node.nodeType !== 11) return '';
  if (node.nodeType === 1 && (node.hidden || ['script', 'style', 'template'].includes(node.localName))) return '';
  const inner = [...node.childNodes].map(innerText).join('');
  return node.nodeType === 1 && BLOCK.test(node.localName) ? `\n${inner}\n` : inner;
}
const tidy = (text) => text.replace(/[ \t]+/g, ' ').replace(/ *\n[\n ]*/g, '\n').trim();

// The page at `url` with `html` in its body; `build(document, window)` adds what markup can't
// (shadow roots, click handlers). `json`: what the page's site answers by path (readPage's
// snapshotJson); nothing reaches the network, and any other path fails. Returns the jsdom window.
export function useDom(t, { url, html = '', build = () => {}, json = {} }) {
  const dom = new JSDOM(`<!doctype html><html><head><title>Account</title></head><body>${html}</body></html>`, { url });
  const { window } = dom;
  const { document } = window;
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get() { return tidy(innerText(this)); }, configurable: true });
  window.Element.prototype.getClientRects = function getClientRects() {
    const shown = this.isConnected && !this.closest('[hidden]') && window.getComputedStyle(this).display !== 'none';
    return shown ? [{ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }] : [];
  };
  document.elementFromPoint = () => null;
  window.scrollTo = () => {};
  build(document, window);

  window.fetch = async (address) => {
    const { pathname } = new URL(address, url);
    if (!(pathname in json)) throw new Error(`no network in tests: ${pathname}`);
    return { ok: true, json: async () => structuredClone(json[pathname]) };
  };

  const names = ['document', 'window', 'location', 'MutationObserver', 'getComputedStyle', 'Event', 'Node', 'fetch'];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const name of names) {
    const value = name === 'window' ? window : name === 'getComputedStyle' ? window.getComputedStyle.bind(window) : window[name];
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.after(() => {
    for (const name of names) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
    }
    window.close();
  });
  return window;
}

// An element made from markup, for build(): el(document, '<div class="x">…</div>').
export function el(document, html) {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  return template.content.firstElementChild;
}
