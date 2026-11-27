// A program's icon: the site's own favicon, which Chrome keeps locally for sites the user has
// visited (read through the "favicon" permission, no network), on a tile in the program's colour
// with its initials, which also stand in when the favicon cannot be loaded.

import { programById } from '../../lib/programs.js';
import { h } from '../dom.js';

// Tile colour and initials per program, for the fallback and behind the favicon.
const BRANDS = {
  hyatt: { color: '#1d4e74', initials: 'Hy' },
  marriott: { color: '#2b2b2b', initials: 'M' },
  hilton: { color: '#104c97', initials: 'Hi' },
  ihg: { color: '#d9581e', initials: 'IHG' },
  united: { color: '#005daa', initials: 'U' },
  delta: { color: '#b3172d', initials: 'Δ' },
  american: { color: '#36495a', initials: 'AA' },
  alaska: { color: '#01426a', initials: 'AS' },
  aeroplan: { color: '#d22630', initials: 'AC' },
  cathay: { color: '#006564', initials: 'CX' },
  jal: { color: '#cc0000', initials: 'JL' },
  bilt: { color: '#111111', initials: 'B' },
  chase: { color: '#0f4f9c', initials: 'C' },
  boa: { color: '#a91930', initials: 'BA' },
  amex: { color: '#006fcf', initials: 'AX' },
  discover: { color: '#b5480c', initials: 'D' },
};

// chrome-extension://<id>/_favicon/?pageUrl=…; null where there is no extension (the preview).
export function faviconUrl(pageUrl, size) {
  const base = globalThis.chrome?.runtime?.getURL?.('/_favicon/');
  return base ? `${base}?pageUrl=${encodeURIComponent(pageUrl)}&size=${size}` : null;
}

// Favicons that have loaded once. The popup is redrawn whole after every change, and a new <img>
// loads asynchronously even from cache: without this, every redraw would show the initials for
// a moment before the favicon, a flicker across every icon.
const loadedIcons = new Set();

// A program's tile colour and initials (the share image draws its icons itself).
export const brandOf = (programId) => BRANDS[programId] || { color: '#8e8e93', initials: (programById(programId)?.name || '?').slice(0, 1) };

export function brandIcon(programId, size = 24) {
  const program = programById(programId);
  const brand = brandOf(programId);
  const src = program && faviconUrl(program.openUrl, size * 2);
  const tile = h('span', {
    class: `brand-icon${brand.initials.length > 2 ? ' long' : ''}${src && loadedIcons.has(src) ? ' has-favicon' : ''}`, 'aria-hidden': 'true',
    style: `--brand: ${brand.color}; --size: ${size}px`,
  }, h('span', { class: 'brand-initials' }, brand.initials));
  if (src) {
    const img = h('img', { src, alt: '', width: size, height: size, decoding: 'async' });
    img.addEventListener('load', () => {
      loadedIcons.add(src);
      tile.classList.add('has-favicon');
    });
    img.addEventListener('error', () => {
      loadedIcons.delete(src);
      tile.classList.remove('has-favicon');
      img.remove();
    });
    tile.append(img);
  }
  return tile;
}
