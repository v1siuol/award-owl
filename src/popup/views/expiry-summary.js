// "30 天内到期": everything across accounts that expires within 30 days, soonest first.

import { rewardParts } from '../../lib/awards.js';
import { UPCOMING_EXPIRY_DAYS, upcomingExpirationsFor } from '../../lib/store.js';
import { group, h } from '../dom.js';
import { badgeText, shownMember, shownMoney, shownNumber, ui } from '../ui.js';

export function expirySummaryView() {
  // Nothing to sum up before the first capture; "Good" would only mislead.
  if (!ui.dashboard?.accounts.length) return null;
  const upcoming = upcomingExpirationsFor(ui.dashboard.accounts);
  return group({
    cls: `expiry-summary${upcoming.length ? '' : ' is-clear'}`,
    head: h('header', { class: 'group-head' },
      h('h2', { class: 'group-title', id: 'expiry-summary-title' }, `${UPCOMING_EXPIRY_DAYS} 天内到期`),
      upcoming.length ? null : h('strong', { class: 'expiry-summary-good' }, 'Good')),
  },
  upcoming.length ? h('ol', { class: 'expiry-summary-list', role: 'list', 'aria-labelledby': 'expiry-summary-title' },
    upcoming.map(({ item, programName, memberLast4 }) => {
      const { name, value } = rewardParts(item);
      const displayValue = item.balance != null ? shownNumber(item.balance) : item.amount != null ? shownMoney(item) : value;
      return h('li', { class: `list-row expiry-summary-item ${item.urgency}` },
        h('span', { class: 'dot', 'aria-hidden': 'true' }),
        h('div', { class: 'expiry-summary-main' },
          h('span', { class: 'award-label' }, name, displayValue ? h('b', { class: 'award-value' }, ` ${displayValue}`) : null),
          h('span', { class: 'expiry-summary-meta' },
            `${programName}${memberLast4 ? ` ··${shownMember(memberLast4)}` : ''}`,
            h('span', null, `${item.deadlineLabel || '到期'} `, h('time', { datetime: item.expiresAt }, item.expiresAt),
              item.expiresInferred ? '（推算）' : null),
          ),
        ),
        h('span', { class: 'badge' }, badgeText(item)),
      );
    })) : null);
}
