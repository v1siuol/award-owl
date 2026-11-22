// What expires soon, as a conclusion ("3 项快到期"), one line per thing (identical ones merged,
// "×2"), each line leading to its account card. With nothing soon it says so and names the next
// thing to expire, unless some account's data is too old to be sure: then the status line above
// says which, and this stays out of the way.

import { rewardParts } from '../../lib/awards.js';
import {
  UPCOMING_EXPIRY_DAYS, nextExpirationFor, staleAccountsFor, upcomingCount, upcomingExpirationsFor,
} from '../../lib/store.js';
import { group, h } from '../dom.js';
import { brandIcon } from './brand.js';
import { spanText } from '../../lib/dates.js';
import { memberText } from '../../lib/mask.js';
import { badgeText, shownMember, shownMoney, shownNumber, ui } from '../ui.js';
import { revealAccount } from './accounts.js';

// "TravelBank $22.45", with the value masked in hide-numbers mode.
function itemName(item) {
  const { name, value } = rewardParts(item);
  const shown = item.balance != null ? shownNumber(item.balance) : item.amount != null ? shownMoney(item) : value;
  return { name, value: shown };
}

// One line: whose it is (the program's icon), the name, and how long is left. The date is in the
// hover hint; a second line only for a deadline that isn't the expiry ("预订截止"). The member
// number only shows when the program has more than one account.
function itemRow({ item, count, accountKey, programName, memberSuffix, program }, showMember) {
  const { name, value } = itemName(item);
  const date = `${item.deadlineLabel || '到期'} ${item.expiresAt}${item.expiresInferred ? '（推算）' : ''}`;
  return h('li', null,
    h('button', {
      type: 'button', class: `list-row expiry-summary-item ${item.urgency}`,
      'data-award-program': item.type !== 'points' ? program : null,
      'aria-label': `${name}${value ? ` ${value}` : ''}${count > 1 ? `，${count} 项` : ''}，${programName}，${date}，${badgeText(item)}。查看账户`,
      'data-tip': `${programName}，${date}`,
      onclick: () => revealAccount(accountKey, item.id),
    },
    brandIcon(program, 24),
    h('span', { class: 'expiry-summary-main' },
      h('span', { class: 'award-label' }, name,
        value ? h('b', { class: 'award-value' }, ` ${value}`) : null,
        count > 1 ? h('span', { class: 'count' }, ` ×${count}`) : null,
        showMember && memberSuffix ? h('span', { class: 'muted' }, ` ${memberText(shownMember(memberSuffix))}`) : null),
      item.deadlineLabel ? h('span', { class: 'expiry-summary-meta' }, item.deadlineLabel) : null,
    ),
    h('span', { class: 'badge' }, badgeText(item))));
}

// "下一项：Suite Upgrade Award，3 个月 7 天后到期"
function nextNote(next) {
  if (!next) return null;
  const { name } = itemName(next.item);
  const left = spanText(ui.dashboard?.today, next.item.expiresAt);
  return h('p', { class: 'group-note', 'data-award-program': next.item.type !== 'points' ? next.program : null,
    'data-tip': `${next.programName}，${next.item.deadlineLabel || '到期'} ${next.item.expiresAt}` },
    `下一项：${name}${left ? `，${left}后${next.item.deadlineLabel || '到期'}` : ''}`);
}

export function expirySummaryView() {
  const accounts = ui.dashboard?.accounts;
  // Nothing to sum up before the first capture.
  if (!accounts?.length) return null;
  const upcoming = upcomingExpirationsFor(accounts);
  const total = upcomingCount(upcoming);
  // With old data an empty list proves nothing, so say nothing (the status line names the account).
  if (!total && staleAccountsFor(accounts).length) return null;
  const title = total ? `${total} 项快到期` : `${UPCOMING_EXPIRY_DAYS} 天内没有到期`;
  const programs = accounts.map((acc) => acc.program);
  const shared = (key) => programs.filter((p) => key.startsWith(`${p}:`)).length > 1;
  return group({
    cls: `expiry-summary${total ? '' : ' is-clear'}`,
    head: h('header', { class: 'group-head' }, h('h2', { class: 'group-title', id: 'expiry-summary-title' }, title)),
    note: total ? null : nextNote(nextExpirationFor(accounts)),
  },
  total ? h('ol', { class: 'expiry-summary-list', role: 'list', 'aria-labelledby': 'expiry-summary-title' },
    upcoming.map((line) => itemRow(line, shared(line.accountKey)))) : null);
}
