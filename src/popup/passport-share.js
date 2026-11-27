// The passport's status for one year as a PNG to share: each program's icon, its name and the
// tiers held that year, on a card in the page's theme. It never carries a member number, a balance
// or an amount, so it needs no "hide numbers". Icons are the sites' favicons as Chrome keeps them
// (views/brand.js), unchanged, naming the program; a favicon too small to draw sharp at the image's
// scale (most sites keep only 16 or 32 pixels) gives way to the program's initials on its colour,
// which are drawn as text and stay sharp.

import { programById } from '../lib/programs.js';
import { t } from '../lib/i18n.js';
import { tierTone } from '../lib/tiers.js';
import { brandOf, faviconUrl } from './views/brand.js';

const WIDTH = 560;
const SCALE = 2;
const PAD = 28;
const ROW = 52;
const ICON = 28;

// A colour the page's theme gives (a custom property or a chip's), resolved to rgb().
function themeColours() {
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden';
  document.body.append(probe);
  const resolve = (name) => {
    probe.style.color = `var(${name})`;
    return getComputedStyle(probe).color;
  };
  const colours = { bg: resolve('--bg'), surface: resolve('--surface'), text: resolve('--text'), muted: resolve('--muted'),
    separator: resolve('--fill-strong'), tileEdge: resolve('--tile-edge') };
  const chips = {};
  colours.chip = (tier) => {
    const tone = tierTone(tier) || 'none';
    if (!chips[tone]) {
      probe.className = `chip${tone === 'none' ? '' : ` tier-${tone}`}`;
      probe.style.color = '';
      const style = getComputedStyle(probe);
      chips[tone] = { fill: style.backgroundColor, text: style.color, edge: style.borderTopColor };
    }
    return chips[tone];
  };
  colours.done = () => probe.remove();
  colours.font = getComputedStyle(document.body).fontFamily;
  return colours;
}

const loadImage = (src) => new Promise((resolve) => {
  if (!src) return resolve(null);
  const img = new Image();
  const timer = setTimeout(() => resolve(null), 2000);
  img.onload = () => { clearTimeout(timer); resolve(img); };
  img.onerror = () => { clearTimeout(timer); resolve(null); };
  img.src = src;
});

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

// The name cut with "…" to fit `max` pixels.
function fitted(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > max) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

async function drawIcon(ctx, programId, x, y, family, edge) {
  const program = programById(programId);
  const brand = brandOf(programId);
  const inner = ICON * 0.64;
  const loaded = await loadImage(program && faviconUrl(program.openUrl, 64));
  const favicon = loaded && Math.min(loaded.naturalWidth, loaded.naturalHeight) >= inner * SCALE ? loaded : null;
  roundRect(ctx, x, y, ICON, ICON, ICON * 0.24);
  ctx.fillStyle = favicon ? '#ffffff' : brand.color;
  ctx.fill();
  // A hairline edge, as on the page, so a dark tile holds its shape on a dark card.
  ctx.strokeStyle = edge;
  ctx.lineWidth = 1;
  ctx.stroke();
  if (favicon) {
    ctx.drawImage(favicon, x + (ICON - inner) / 2, y + (ICON - inner) / 2, inner, inner);
    return;
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${brand.initials.length > 2 ? 9 : 12}px ${family}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(brand.initials, x + ICON / 2, y + ICON / 2 + 0.5);
  ctx.textAlign = 'left';
}

// rows: [{ programId, name, tiers }] as the passport lists them for `year`. Resolves to a PNG Blob.
export async function statusImage({ year, rows }) {
  const colours = themeColours();
  const header = 64;
  const footer = 40;
  const height = PAD + header + rows.length * ROW + footer + PAD;
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH * SCALE;
  canvas.height = height * SCALE;
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const font = (weight, size) => `${weight} ${size}px ${colours.font}`;

  ctx.fillStyle = colours.bg;
  ctx.fillRect(0, 0, WIDTH, height);
  // The heading: the owl and the name, then the year.
  const owl = await loadImage(new URL('../../icons/icon-128.png', import.meta.url).href);
  if (owl) ctx.drawImage(owl, PAD, PAD - 1, 20, 20);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = colours.muted;
  ctx.font = font(500, 13);
  ctx.fillText('AwardOwl', PAD + (owl ? 26 : 0), PAD + 9.5);
  ctx.fillStyle = colours.text;
  ctx.font = font(700, 22);
  ctx.fillText(t('{year} 年会籍', { year }), PAD, PAD + 44);

  // The card of rows.
  const top = PAD + header;
  roundRect(ctx, PAD - 12, top, WIDTH - 2 * (PAD - 12), rows.length * ROW, 14);
  ctx.fillStyle = colours.surface;
  ctx.fill();
  for (const [index, row] of rows.entries()) {
    const y = top + index * ROW;
    if (index) {
      ctx.fillStyle = colours.separator;
      ctx.fillRect(PAD + ICON + 12, y, WIDTH - 2 * PAD - ICON - 12, 1);
    }
    await drawIcon(ctx, row.programId, PAD, y + (ROW - ICON) / 2, colours.font, colours.tileEdge);
    // The tiers from the right, then the name in what is left.
    ctx.font = font(600, 12);
    let right = WIDTH - PAD;
    for (const tier of [...row.tiers].reverse()) {
      const { fill, text, edge } = colours.chip(tier);
      const w = ctx.measureText(tier).width + 20;
      roundRect(ctx, right - w, y + ROW / 2 - 12, w, 24, 12);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = edge;
      ctx.lineWidth = 0.75;
      ctx.stroke();
      ctx.fillStyle = text;
      ctx.fillText(tier, right - w + 10, y + ROW / 2 + 0.5);
      right -= w + 6;
    }
    ctx.font = font(500, 15);
    ctx.fillStyle = colours.text;
    const nameX = PAD + ICON + 12;
    ctx.fillText(fitted(ctx, row.name, right - nameX - 12), nameX, y + ROW / 2 + 0.5);
  }
  ctx.fillStyle = colours.muted;
  ctx.font = font(400, 11);
  ctx.fillText(t('AwardOwl 生成，与各计划无关。'), PAD, top + rows.length * ROW + footer / 2 + 4);
  colours.done();
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}
