// Turns page HTML into readable text lines without needing a DOM, so the parser
// runs the same way in the extension and in Node tests.

const NAMED_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—',
  reg: '®', trade: '™', copy: '©', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·',
};

export function decodeEntities(input) {
  return String(input || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    }
    const value = NAMED_ENTITIES[code.toLowerCase()];
    return value === undefined ? whole : value;
  });
}

// Tags that start a new line. Inline tags (span, a, strong...) become a space instead,
// so "Expires <span>Dec 10, 2026</span>" stays on one line.
const BLOCK_TAGS =
  'address|article|aside|blockquote|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul|button|label';
const BLOCK_TAG_RE = new RegExp(`</?(?:${BLOCK_TAGS})\\b[^>]*>`, 'gi');

// Removes comments and elements whose contents are not visible page text. Inline scripts
// often contain HTML templates, which would otherwise look like real markup.
export function stripNonContent(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ');
}

export function htmlToLines(html) {
  const text = stripNonContent(html)
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(BLOCK_TAG_RE, '\n')
    .replace(/<[^>]*>/g, ' ');
  return decodeEntities(text)
    .split('\n')
    .map((line) => line.replace(/[\s​﻿]+/g, ' ').trim())
    .filter(Boolean);
}

// Returns the contents of the first element whose class contains a known component name.
export function htmlWithinClass(html, fragment) {
  const escaped = fragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return htmlElements(html, new RegExp(`\\sclass=["'][^"']*${escaped}[^"']*["']`, 'i')).next().value?.contents ?? null;
}

// Yields complete elements whose opening tags match `attributes`, including nested same-name tags.
export function* htmlElements(html, attributes) {
  const openings = /<([a-z][\w-]*)(?=[\s>])[^>]*>/gi;
  for (const opening of html.matchAll(openings)) {
    if (!attributes.test(opening[0])) continue;
    const start = opening.index + opening[0].length;
    const tags = new RegExp(`<\\/?${opening[1]}(?=[\\s>])[^>]*>`, 'gi');
    tags.lastIndex = start;
    let depth = 1;
    for (let tag = tags.exec(html); tag; tag = tags.exec(html)) {
      depth += tag[0].startsWith('</') ? -1 : 1;
      if (depth) continue;
      yield { html: html.slice(opening.index, tags.lastIndex), contents: html.slice(start, tag.index) };
      break;
    }
  }
}

// An element's text on one line: its lines joined, runs of white space as one space.
export const flatText = (html) => htmlToLines(html).join(' ').replace(/\s+/g, ' ').trim();
