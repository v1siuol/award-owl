// One account card: the points box, the program's other balances, tier progress and awards.
// Nothing here asks which program it is: labels, balances and rules come from the adapter.

import { rewardParts } from '../../lib/awards.js';
import { entriesCoverBalance, extraBalances } from '../../lib/balances.js';
import { localDateOf, spanText } from '../../lib/dates.js';
import { expiryIsFar, firstReminderDays } from '../../lib/expiry.js';
import { pointsExpiryExempt, programById } from '../../lib/programs.js';
import { staleAge } from '../../lib/store.js';
import { tierTone } from '../../lib/tiers.js';
import { h, icon } from '../dom.js';
import { badgeText, refresh, render, send, shownMember, shownMoney, shownNumber, timeLeft, ui } from '../ui.js';
import { brandIcon } from './brand.js';
import { premierProgressMetric, tierProgressMetric } from './progress.js';

// Nothing to say while data is fresh. A piece not read for the stale period (30 days by default)
// gets a small amber "1 个月 2 天前" right where it is shown, so only that piece looks out of date.
function staleMark(timestamp) {
  const today = ui.dashboard?.today;
  const staleDays = ui.dashboard?.settings?.staleDays ?? 30;
  if (staleAge(timestamp, today, staleDays) == null) return null;
  const day = localDateOf(timestamp);
  return h('span', { class: 'stale-mark', 'data-tip': `上次更新 ${day}，超过 ${staleDays} 天。点「一键抓取」刷新` },
    `${spanText(day, today)}前`);
}

// How long the points last. A date the site shows is plain; an inferred one is labelled
// "· 推算", underlined, and its formula is in the hover text instead of a paragraph under the card.
function expiryLines(p, program, tier) {
  const today = ui.dashboard?.today;
  const line = (...parts) => h('span', { class: 'line' }, parts);
  if (pointsExpiryExempt(program, tier, p)) return [line(program?.pointsNeverExpireLabel || '不过期')];
  // An active account: the date keeps moving out, so no countdown until a reminder is near.
  if (expiryIsFar(p, today, ui.dashboard?.settings)) {
    const ago = spanText(p.lastActivity, today);
    const tip = [
      `${program?.name || ''} ${program?.inactivityRule || '一段时间没有活动，积分才会过期'}。`,
      `按最近一次活动 ${p.lastActivity}，最早 ${p.expiresAt} 过期${p.expiresInferred ? '（推算）' : ''}；有新活动会往后推。`,
      `离过期不到 ${firstReminderDays(ui.dashboard?.settings)} 天时才显示日期并提醒。`,
    ].join('\n');
    return [line(h('span', { class: 'calm info', 'data-tip': tip }, '持续有效')), line(`最近活动 ${ago ? `${ago}前` : '今天'}`)];
  }
  if (p.expiresAt) {
    const tip = p.expiresInferred
      ? `推算：${program?.inferredNote?.(p.lastActivity) || `最后一次积分活动 ${p.lastActivity}。`}`
      : `网站显示的过期日${p.lastActivity ? `\n最后一次积分活动 ${p.lastActivity}` : ''}`;
    return [
      line(h('span', { class: `date info${p.expiresInferred ? ' inferred' : ''}`, 'data-tip': tip }, `${p.expiresAt} 到期`),
        p.expiresInferred ? h('span', { class: 'tag' }, ' · 推算') : null),
      timeLeft(p.expiresAt) ? line(timeLeft(p.expiresAt)) : null,
    ];
  }
  return [line(h('span', { class: 'unknown info', 'data-tip': program?.pointsNote || '还没读到过期日。' }, '有效期未知'))];
}

// The balance box: the number, and under it how long the points last.
function balanceStat(acc, program, label = program?.balanceLabel || '积分') {
  const p = acc.points || {};
  return h('div', null,
    h('dt', null, label, staleMark(acc.pointsCapturedAt ?? acc.capturedAt)),
    h('dd', null, shownNumber(p.balance)),
    h('div', { class: 'expiry' }, expiryLines(p, program, acc.account?.tier)));
}

// The program's other balances (program.balances). A balance made of a single dated entry is
// already listed below with its date.
function balanceStats(acc) {
  return extraBalances(acc)
    .filter(({ entriesCoverBalance: covered, credit }) => !(covered && credit.entries?.length === 1 && entriesCoverBalance(credit)))
    .map(({ label, money, balance, credit }) => h('div', null,
      h('dt', null, label, staleMark(credit.capturedAt)),
      h('dd', null, money ? shownMoney(balance) : shownNumber(balance))));
}

// Small boxes share one row (two or three columns, by how many there are); wide ones follow.
function statsGrid(boxes, ...wide) {
  const small = boxes.filter(Boolean);
  const columns = Math.min(3, Math.max(1, small.length));
  return h('dl', { class: 'stats', style: `grid-template-columns: repeat(${columns}, minmax(0, 1fr)); --columns: ${columns}` },
    small, wide.filter(Boolean));
}

// One line: the name and how long is left; the date is in the badge's hover hint. A second line
// only when it says something the badge can't: a deadline that isn't the expiry ("预订截止 …"),
// or the page's own words when it gives no date.
function awardView(a) {
  const when = a.expiresAt ? `${a.deadlineLabel || '到期'} ${a.expiresAt}` : a.expiresText || '页面没写过期日';
  const { name, value } = rewardParts(a);
  return h('li', { class: `award ${a.urgency}`, 'data-id': a.id },
    h('div', { class: 'award-main' },
      h('span', { class: `award-label${a.details?.length ? ' info' : ''}`, 'data-tip': a.details?.join('\n') || null },
        name, value ? h('b', { class: 'award-value' }, ` ${a.amount != null ? shownMoney(a) : value}`) : null),
      a.deadlineLabel || !a.expiresAt ? h('span', { class: 'award-date' }, when) : null,
    ),
    h('span', { class: 'badge', 'data-tip': a.expiresAt ? when : null }, badgeText(a)),
  );
}

function accountActions(acc, label = acc.programName) {
  const remove = async () => {
    const who = acc.account?.memberLast4 ? ` ··${acc.account.memberLast4}` : '';
    if (!confirm(`删除 ${acc.programName}${who} 的本地数据？`)) return;
    await send({ type: 'deleteAccount', accountKey: acc.accountKey });
    await refresh();
  };
  // Deleting is rare: it waits behind the card's "…" button.
  const menuOpen = ui.openMenu === acc.accountKey;
  const toggleMenu = () => {
    ui.openMenu = menuOpen ? null : acc.accountKey;
    render();
    document.querySelector(`button[data-account-menu="${CSS.escape(acc.accountKey)}"]`)?.focus();
  };
  return {
    button: h('button', { type: 'button', class: 'ghost icon-button more', 'aria-label': `${label} 的更多操作`,
      'aria-expanded': String(menuOpen), 'data-account-menu': acc.accountKey, onclick: toggleMenu }, icon('more')),
    footer: menuOpen ? h('div', { class: 'acc-foot' }, h('button', { class: 'link destructive', onclick: remove }, '删除这条记录')) : null,
  };
}

export function chaseGroupView(accounts, handle) {
  const [first] = accounts;
  const balance = accounts.reduce((sum, account) => sum + (account.points?.balance ?? 0), 0);
  const capturedAt = accounts.map((account) => account.pointsCapturedAt ?? account.capturedAt).filter(Boolean).sort()[0];
  return h('article', { class: 'card account', 'data-key': first.accountKey },
    h('div', { class: 'acc-head' }, handle, brandIcon(first.program, 28), h('span', { class: 'acc-title' }, first.programName)),
    statsGrid([balanceStat({ points: { balance }, capturedAt }, programById(first.program), '积分合计')]),
    h('ul', { class: 'chase-cards', 'aria-label': 'Chase 卡片明细' }, accounts.map((account) => {
      const suffix = `··${shownMember(account.account.memberLast4)}`;
      const actions = accountActions(account, `Chase ${suffix}`);
      return h('li', null,
        h('div', { class: 'chase-card-line' }, h('span', { class: 'chase-card-number' }, suffix,
          staleMark(account.pointsCapturedAt ?? account.capturedAt)),
          h('span', { class: 'chase-card-points' }, shownNumber(account.points?.balance)), actions.button),
        actions.footer);
    })));
}

export function accountView(acc, handle = null) {
  const program = programById(acc.program);
  const tracksAwards = program?.tracksAwards !== false;
  const actions = accountActions(acc);
  const premier = acc.premierProgress;
  // Marriott's Awards panel keeps listing certificates after they expire; they can't be used, so hide them.
  const current = acc.awards.filter((a) => a.daysLeft == null || a.daysLeft >= 0);
  const expired = acc.awards.length - current.length;
  return h('article', { class: 'card account', 'data-key': acc.accountKey },
    h('div', { class: 'acc-head' },
      handle,
      brandIcon(acc.program, 28),
      h('div', { class: 'acc-title' },
        h('span', { class: 'acc-name' }, acc.programName),
        acc.account?.memberLast4 ? h('span', { class: 'acc-member' }, `··${shownMember(acc.account.memberLast4)}`) : null),
      acc.account?.tier ? h('span', { class: `chip${tierTone(acc.account.tier) ? ` tier-${tierTone(acc.account.tier)}` : ''}` }, acc.account.tier) : null,
      actions.button,
    ),
    // A record without points is one whose balance the user does not track (United's miles).
    statsGrid([acc.points ? balanceStat(acc, program) : null, ...balanceStats(acc)],
      premier ? premierProgressMetric(premier, acc.account?.tier, staleMark(premier.capturedAt ?? acc.capturedAt)) : null,
      tierProgressMetric(acc, acc.tierProgress ? staleMark(acc.tierProgress.capturedAt ?? acc.capturedAt) : null)),
    tracksAwards && acc.awardsCapturedAt && staleMark(acc.awardsCapturedAt)
      ? h('p', { class: 'awards-head' }, '券列表', staleMark(acc.awardsCapturedAt))
      : null,
    current.length
      ? h('ul', { class: 'awards' }, current.map(awardView))
      : tracksAwards ? h('p', { class: 'muted small' }, acc.awardsCapturedAt ? '账户里没有能用的券。' : '还没读到券的数据。') : null,
    expired ? h('p', { class: 'muted small' }, `另有 ${expired} 项已过期。`) : null,
    actions.footer,
  );
}
