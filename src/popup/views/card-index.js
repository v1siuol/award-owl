// A row of the cards' icons under the title bar, in the cards' own order: a click goes to that card.
// Only when the cards run past what the popup shows at once (Chrome caps a popup at 600px), and
// there are three or more: with two, however tall, the other is one scroll away.
// A red dot on an icon: something on that card expires within 7 days (the summary's red lines).
// Not the orange ones: within 60 days is most cards most of the time (a month's credits), and a
// dot on most icons marks none.

import { programById } from '../../lib/programs.js';
import { upcomingExpirationsFor } from '../../lib/store.js';
import { h } from '../dom.js';
import { shownAccount, ui } from '../ui.js';
import { revealAccount, shownGroups } from './accounts.js';
import { brandIcon } from './brand.js';
import { t } from '../../lib/i18n.js';

export const POPUP_MAX_PX = 600;

// Whether one of the card's lines in the summary is red.
function urgent(group, upcoming) {
  const keys = new Set(group.map((acc) => acc.accountKey));
  return upcoming.some((line) => keys.has(line.accountKey) && line.item.urgency === 'critical');
}

export function cardIndexView() {
  const groups = shownGroups();
  if (groups.length < 3) return null;
  const upcoming = upcomingExpirationsFor(ui.dashboard?.accounts || []);
  // A program on two cards (two members' accounts) tells them apart by the ending.
  const perProgram = new Map();
  for (const [first] of groups) perProgram.set(first.program, (perProgram.get(first.program) || 0) + 1);
  return h('nav', { class: 'card-index', 'aria-label': t('跳到卡片') }, groups.map((group) => {
    const [first] = group;
    const name = programById(first.program)?.name || first.programName;
    const ending = group.length === 1 && perProgram.get(first.program) > 1
      ? shownAccount(first.accountKey, first.account?.memberSuffix) : null;
    const label = ending ? `${name} · ${ending}` : name;
    const soon = urgent(group, upcoming);
    return h('button', {
      type: 'button', class: `card-index-item${soon ? ' critical' : ''}`, 'data-key': first.accountKey,
      'data-tip': label, 'aria-label': soon ? t('{name}，有即将到期的项目', { name: label }) : label, onclick: () => revealAccount(first.accountKey),
    }, brandIcon(first.program, 20), soon ? h('span', { class: 'dot', 'aria-hidden': 'true' }) : null);
  }));
}

// Puts the row into the title bar when the cards end below the popup's first screen. The page is
// drawn without it first, so whether it shows never depends on its own height; this runs before
// the page is painted, so it appears with the page rather than a moment after.
export function placeCardIndex(app) {
  const header = app.querySelector(':scope > header.top:not(.nav)');
  const cards = app.querySelector(':scope > .accounts');
  if (!header || !cards) return;
  const bottom = cards.getBoundingClientRect().bottom + window.scrollY;
  if (bottom > POPUP_MAX_PX) {
    const index = cardIndexView();
    if (index) header.append(index);
  }
  // A card it leads to stops clear of the title bar, however tall the row makes it.
  app.style.setProperty('--top-height', `${header.offsetHeight}px`);
}
