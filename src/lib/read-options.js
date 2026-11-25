// The contract between a program's readOptions(url, settings) and readPage (src/page/read-page.js).
// readPage runs inside the site's tab and cannot import anything, so this file is where the
// options are described, and readOptionsProblems() checks an adapter against it (in the tests,
// for every page of every program).
//
// Patterns are strings, compiled with new RegExp(pattern, 'i') inside the page.
//
// readyMs          ms to wait for `ready` (the worker passes 20000)
// ready            { selector?, text?, selectorText?, shadowHost?, all? }: the page is ready when `selector`
//                  matches (and its text matches `selectorText`), or the page text matches
//                  `text`; with `all`, both must hold
// signedOut        selector that, once present, ends the wait early (a sign-in form)
// settle           false: skip waiting for the page to go quiet once `ready` holds (default true),
//                  for a page whose `ready` element is all the read needs before opening it
// open             [{ selector, text, waitFor?, panelTitle?, titleSelector?, scope?, content?,
//                  shadowHost?, optional?, requireVisible?, field?, close?, closeText?, snapshot? }]: buttons to click
//                  first, for content rendered only on demand. `field` names what the panel holds
//                  (see FIELDS) so a site dialog covering the button is reported; `close` (and
//                  `closeText`) is the panel's own close button, clicked after the read
// open.snapshot    { id, host, row, text }: within the panel, return one match of `text`
//                  per `row` in the list, once every row has a value and the list is stable
// snapshotList     the same list snapshot from the page itself, including open shadow roots
// snapshotLinks    { selector, label, href, wait? }: return [{ label, href }] for the links (open shadow
//                  roots included) whose aria-label (else text) matches `label` and whose address
//                  matches `href`, for a page that lists where its items lead (Chase's cards); up
//                  to 3 seconds are given for one link per listed row, unless `wait` is false
// shadowHost       selector of an open shadow root's host containing the ready element or opener
// expand           click "Show more / Load more" controls (default true)
// expandSelector   the expand controls, when not the usual buttons inside <main>
// expandField      what the expanded list holds (see FIELDS)
// maxClicks        at most this many expand clicks (default 8)
// pointsBalance    { selector, text, fallbackSelector, fallbackText, openFallback, closeFallback }:
//                  read the balance from a widget, else from the account drawer it opens
// snapshotMeter    { label, context, text }: progress phrases and the numeric meter near a matching label, before panels open
// snapshotSelector return only these elements' HTML instead of the whole body
// snapshotHeadings [{ id, title, content }]: also return the text of the sections under matching headings
// snapshotJson     { id, url, fields }: also fetch `url` (a path on the page's own site) as JSON, an
//                  array of objects, and return { json: { [id]: [only `fields` of each item] } }
//                  (null when it does not answer)
// snapshotReadyText return only the visible text matched by ready.text, omitting the page HTML
// deepText         the page text (ready.text, snapshotReadyText) also takes in open shadow roots
// readOnly         set by the worker for a balance-only read: nothing is opened or clicked
// anchors          [{ id, selector }]: more elements to count for the debug log, besides the
//                  selectors above (e.g. the markers a parser looks for)
// passive          set by the worker for a read in the user's own tab: nothing is clicked or scrolled
//                  (the worker also turns `open` and `expand` off); a list with a "Show more"
//                  still on the page comes back as `partial: [expandField]`
// expectedPage     set by the worker to the origin and path of the page it checked; readPage stops
//                  (returns null) once the tab is elsewhere

export const FIELDS = ['awards', 'points-balance', 'activity', 'tier-progress'];

const isString = (v) => typeof v === 'string' && v.length > 0;
const isBool = (v) => typeof v === 'boolean';
const isNumber = (v) => Number.isFinite(v) && v >= 0;
const isPattern = (v) => {
  if (!isString(v)) return false;
  try {
    new RegExp(v, 'i');
    return true;
  } catch {
    return false;
  }
};
const isField = (v) => FIELDS.includes(v);
const shape = (spec) => (v) => v != null && typeof v === 'object' && !Array.isArray(v) && Object.keys(check(v, spec, '')).length === 0;
const list = (test) => (v) => Array.isArray(v) && v.every(test);

const READY = { selector: isString, text: isPattern, selectorText: isPattern, shadowHost: isString, all: isBool };
const CONTENT = { selector: isString, text: isPattern };
const LIST_SNAPSHOT = { id: isString, host: isString, row: isString, text: isPattern };
const isListSnapshot = (v) => shape(LIST_SNAPSHOT)(v) && Object.keys(LIST_SNAPSHOT).every((key) => LIST_SNAPSHOT[key](v[key]));
const OPEN = {
  selector: isString, text: isPattern, waitFor: isString, panelTitle: isPattern, titleSelector: isString, scope: isString, shadowHost: isString,
  content: shape(CONTENT), optional: isBool, requireVisible: isBool, field: isField, close: isString, closeText: isPattern,
  snapshot: isListSnapshot,
};
const POINTS = {
  selector: isString, text: isPattern, fallbackSelector: isString, fallbackText: isPattern, openFallback: isString, closeFallback: isString,
};
const HEADING = { id: isString, title: isPattern, content: isPattern };
const ANCHOR = { id: (v) => isString(v) && /^[a-z]+(?:-[a-z0-9]+)*$/.test(v), selector: isString };
const OPTIONS = {
  readyMs: isNumber,
  ready: shape(READY),
  signedOut: isString,
  settle: isBool,
  open: list(shape(OPEN)),
  expand: isBool,
  expandSelector: isString,
  expandField: isField,
  maxClicks: isNumber,
  pointsBalance: shape(POINTS),
  snapshotMeter: shape({ categoryTile: isString, label: isPattern, context: isPattern, text: isPattern }),
  snapshotSelector: isString,
  snapshotHeadings: list(shape(HEADING)),
  snapshotList: isListSnapshot,
  snapshotLinks: (v) => shape({ selector: isString, label: isPattern, href: isPattern, wait: isBool })(v) && isString(v.selector) && isPattern(v.label) && isPattern(v.href),
  snapshotJson: (v) => shape({ id: isString, url: (u) => isString(u) && u.startsWith('/') && !u.startsWith('//'), fields: list(isString) })(v)
    && isString(v.id) && isString(v.url) && Array.isArray(v.fields) && v.fields.length > 0,
  snapshotReadyText: isBool,
  deepText: isBool,
  readOnly: isBool,
  passive: isBool,
  anchors: list(shape(ANCHOR)),
};
const REQUIRED = { open: ['selector', 'text'], pointsBalance: Object.keys(POINTS), snapshotHeadings: Object.keys(HEADING) };

// { 'open[0].field': 'not valid', ... } for every key that is unknown or has the wrong type.
function check(value, spec, path) {
  const problems = {};
  for (const [key, v] of Object.entries(value)) {
    const where = path ? `${path}.${key}` : key;
    if (!spec[key]) problems[where] = 'unknown option';
    else if (v !== undefined && !spec[key](v)) problems[where] = 'not valid';
  }
  return problems;
}

// A list of "key: problem" strings; empty when the options follow the contract.
export function readOptionsProblems(options) {
  const problems = check(options || {}, OPTIONS, '');
  for (const [key, required] of Object.entries(REQUIRED)) {
    const items = [].concat(options?.[key] ?? []);
    items.forEach((item, i) => {
      for (const name of required) {
        if (item?.[name] == null) problems[`${key}${Array.isArray(options[key]) ? `[${i}]` : ''}.${name}`] = 'missing';
      }
      // Nested objects: report the exact key instead of the whole entry.
      const nested = key === 'open' ? OPEN : key === 'pointsBalance' ? POINTS : HEADING;
      Object.assign(problems, check(item || {}, nested, `${key}${Array.isArray(options[key]) ? `[${i}]` : ''}`));
    });
  }
  if (options?.ready) Object.assign(problems, check(options.ready, READY, 'ready'));
  if (options?.snapshotReadyText && !options.ready?.text) problems['ready.text'] = 'missing';
  return Object.entries(problems).map(([key, problem]) => `${key}: ${problem}`);
}
