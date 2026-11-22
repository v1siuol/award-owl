// "30 天内到期": everything across accounts that expires within 30 days, soonest first.

import { rewardParts } from '../../lib/awards.js';
import { UPCOMING_EXPIRY_DAYS, upcomingExpirationsFor } from '../../lib/store.js';
import { h } from '../dom.js';
import { badgeText, shownMember, shownMoney, shownNumber, ui } from '../ui.js';

export function expirySummaryView() {
  if (!ui.dashboard) return null;
  const upcoming = upcomingExpirationsFor(ui.dashboard.accounts);
  return h('section', { class: `card expiry-summary${upcoming.length ? '' : ' is-clear'}`, 'aria-labelledby': 'expiry-summary-title' },
    h('header', { class: 'expiry-summary-head' },
      h('h2', { id: 'expiry-summary-title' }, `${UPCOMING_EXPIRY_DAYS} 天内到期`),
      upcoming.length ? null : h('strong', { class: 'expiry-summary-good' }, 'Good'),
    ),
    upcoming.length ? h('ol', { class: 'expiry-summary-list', role: 'list' }, upcoming.map(({ item, programName, memberLast4 }) => {
      const { name, value } = rewardParts(item);
      const displayValue = item.balance != null ? shownNumber(item.balance) : item.amount != null ? shownMoney(item) : value;
      return h('li', { class: `expiry-summary-item ${item.urgency}` },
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
    })) : null,
  );
}
