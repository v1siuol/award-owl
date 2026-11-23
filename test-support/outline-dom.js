// A DOM rebuilt from a page's structure as the debug log keeps it (read-page.js pageOutline): its
// first line the page's address, then one line per element ("<tag attr="value">"), text ("…") or
// open shadow root ("#shadow-root"), indented two spaces per level. The texts are shapes only
// ("Aaaa (...9999)"), so what such a page can check is the structure: which elements, classes and
// kept attributes the site has where, and which selectors still find them.

import { JSDOM } from 'jsdom';

export function outlineDom(outline) {
  const [address, ...lines] = outline.replace(/\n+$/, '').split('\n');
  const { window } = new JSDOM('<!doctype html><html><body></body></html>', { url: address });
  const { document } = window;
  // The open node at each depth: lines nest under the last node one level up.
  const stack = [{ depth: -1, node: document.body }];
  for (const line of lines) {
    const depth = line.match(/^ */)[0].length / 2;
    const item = line.trim();
    while (stack.at(-1).depth >= depth) stack.pop();
    const parent = stack.at(-1).node;
    if (item === '#shadow-root') {
      stack.push({ depth, node: parent.attachShadow({ mode: 'open' }) });
    } else if (item.startsWith('"')) {
      parent.append(document.createTextNode(` ${item.slice(1, -1)} `));
    } else if (item.startsWith('<')) {
      const [, tag, attrs = ''] = item.match(/^<([\w-]+)\s*(.*?)>$/);
      const element = document.createElement(tag);
      for (const [, name, value] of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) element.setAttribute(name, value);
      parent.append(element);
      stack.push({ depth, node: element });
    }
  }
  return window;
}

// Every element `selector` finds, in the document and in every open shadow root under it.
export function findDeep(root, selector) {
  return [...root.querySelectorAll(selector),
    ...[...root.querySelectorAll('*')].flatMap((el) => (el.shadowRoot ? findDeep(el.shadowRoot, selector) : []))];
}

// `selector` without the attribute conditions on attributes the outline does not keep (pageOutline
// keeps a short list): "button.x[wa_lnk="open"]" → "button.x" when no element in it has wa_lnk.
export function checkableSelector(selector, document) {
  const kept = new Set(findDeep(document, '*').flatMap((el) => el.getAttributeNames()));
  return selector.replace(/\[([\w-]+)(?:[~|^$*]?="[^"]*")?\]/g, (condition, name) => (kept.has(name) ? condition : ''));
}
