// What expires soon, as a conclusion ("3 项快到期"), one line per thing (identical ones merged,
// "×2"), each line leading to its account card. With nothing soon it says so and names the next
// thing to expire, unless some account's data is too old to be sure: then the status line above
// says which, and this stays out of the way.

import {
  UPCOMING_EXPIRY_DAYS, nextExpirationFor, staleAccountsFor, upcomingCount, upcomingExpirationsFor,
} from '../../lib/store.js';
import { group, h } from '../dom.js';
import { brandIcon } from './brand.js';
import { spanText } from '../../lib/dates.js';
import { badgeText, shownAccount, shownNumber, shownReward, ui } from '../ui.js';
import { revealAccount } from './accounts.js';
import { t } from '../../lib/i18n.js';

// "TravelBank $22.45", with the value masked in hide-numbers mode.
function itemName(item) {
  const { name, value } = shownReward(item);
  return { name, value: item.balance != null ? shownNumber(item.balance) : value };
}

// One line: whose it is (the program's icon), the name, and how long is left; a click goes to its
// card, which has the date. A second line only for a deadline that isn't the expiry ("预订截止"). The member
// number only shows when the program has more than one account.
function itemRow({ item, count, accountKey, programName, memberSuffix, program }, showMember) {
  const { name, value } = itemName(item);
  const who = showMember && memberSuffix ? shownAccount(accountKey, memberSuffix) : null;
  const date = `${t(item.deadlineLabel || '到期')} ${item.expiresAt}${item.expiresInferred ? t('（推算）') : ''}`;
  return h('li', null,
    h('button', {
      type: 'button', class: `list-row expiry-summary-item ${item.urgency}`,
      'data-award-program': item.type !== 'points' ? program : null,
      'aria-label': t('{what}，{program}，{date}，{left}。查看账户', { what: `${name}${value ? ` ${value}` : ''}${count > 1 ? t('，{n} 项', { n: count }) : ''}`,
        program: programName, date, left: badgeText(item) }),
      onclick: () => revealAccount(accountKey, item.id),
    },
    brandIcon(program, 24),
    h('span', { class: 'expiry-summary-main' },
      h('span', { class: 'award-label' }, name,
        value ? h('b', { class: 'award-value' }, ` ${value}`) : null,
        count > 1 ? h('span', { class: 'count' }, ` ×${count}`) : null,
        who ? h('span', { class: 'muted' }, ` ${who}`) : null),
      item.deadlineLabel ? h('span', { class: 'expiry-summary-meta' }, t(item.deadlineLabel)) : null,
    ),
    h('span', { class: 'badge' }, badgeText(item))));
}

// "下一项：Suite Upgrade Award，3 个月 7 天后到期"
function nextNote(next) {
  if (!next) return null;
  const { name } = itemName(next.item);
  const left = spanText(ui.dashboard?.today, next.item.expiresAt);
  return h('p', { class: 'group-note', 'data-award-program': next.item.type !== 'points' ? next.program : null },
    left ? t('下一项：{name}，{span}后{what}', { name, span: left, what: t(next.item.deadlineLabel || '到期') }) : t('下一项：{name}', { name }));
}

export function expirySummaryView() {
  // While a card is edited, what it showed then (views/account.js startEdit).
  const accounts = (ui.editing && ui.summaryAccounts) || ui.dashboard?.accounts;
  // Nothing to sum up before the first capture.
  if (!accounts?.length) return null;
  const upcoming = upcomingExpirationsFor(accounts);
  const total = upcomingCount(upcoming);
  // With old data an empty list proves nothing, so say nothing (the status line names the account).
  if (!total && staleAccountsFor(accounts).length) return null;
  const title = total ? t('{n} 项快到期', { n: total }) : t('{n} 天内没有到期', { n: UPCOMING_EXPIRY_DAYS });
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
