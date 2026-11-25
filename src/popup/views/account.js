// One account card: the points box, the program's other balances, tier progress and awards.
// Nothing here asks which program it is: labels, balances and rules come from the adapter.

import { amexCreditName, monthEnd } from '../../lib/amex.js';
import { creditAmount } from '../../lib/awards.js';
import { entriesCoverBalance, extraBalances } from '../../lib/balances.js';
import { daysBetween, localDateOf, quarterOf, spanText } from '../../lib/dates.js';
import { DISCOVER } from '../../lib/discover.js';
import { expiryIsFar, firstReminderDays } from '../../lib/expiry.js';
import { pointsExpiryExempt, programById } from '../../lib/programs.js';
import { hasHotelCredit } from '../../lib/chase-benefits.js';
import { listed } from '../../lib/chase.js';
import { staleAge, urgencyOf } from '../../lib/store.js';
import { accountIssue, agoText, loginText, siteIssue } from '../../lib/next-step.js';
import { memberText } from '../../lib/mask.js';
import { tierTone } from '../../lib/tiers.js';
import { deleteAccounts, oneClick, setProgressTracking, startLogin } from '../actions.js';
import { flashTip, h, hideTip, icon } from '../dom.js';
import { badgeText, render, shownAccount, shownMember, shownMoney, shownNumber, shownReward, timeLeft, ui } from '../ui.js';
import { brandIcon } from './brand.js';
import { act } from './next-step.js';
import { premierProgressMetric, tierProgressMetric } from './progress.js';
import { t } from '../../lib/i18n.js';

// Nothing to say while data is fresh. A piece not read for the stale period (30 days by default)
// gets a small amber "1 个月 2 天前" right where it is shown, so only that piece looks out of date.
function staleMark(timestamp) {
  const today = ui.dashboard?.today;
  const staleDays = ui.dashboard?.settings?.staleDays ?? 30;
  if (staleAge(timestamp, today, staleDays) == null) return null;
  const day = localDateOf(timestamp);
  return h('span', { class: 'stale-mark', 'aria-label': t('上次更新 {date}', { date: day }) }, t('{span}前', { span: spanText(day, today) }));
}

// How long the points last. A date the site shows is plain; an inferred one is labelled
// "· 推算", underlined, and its formula is in the hover text instead of a paragraph under the card.
function expiryLines(p, program, tier) {
  const today = ui.dashboard?.today;
  const line = (...parts) => h('span', { class: 'line' }, parts);
  if (pointsExpiryExempt(program, tier, p)) return [line(program?.pointsNeverExpireLabel || t('不过期'))];
  // An active account: the date keeps moving out, so one calm line and no countdown until a
  // reminder is near. The rule, the last activity and the date it gives are on hover.
  if (expiryIsFar(program, p, today, ui.dashboard?.settings)) {
    const tip = [
      t('{rule}。', { rule: program.inactivityRule }),
      p.lastActivity ? t('最近活动 {last}，最早 {date} 过期。', { last: p.lastActivity, date: p.expiresAt }) : t('网站显示最早 {date} 过期。', { date: p.expiresAt }),
      t('过期前 {n} 天开始提醒。', { n: firstReminderDays(ui.dashboard?.settings) }),
    ].join('\n');
    return [line(h('span', { class: 'calm info', 'data-tip': tip }, t('持续有效')))];
  }
  if (p.expiresAt) {
    const tip = p.expiresInferred
      ? t('推算：{how}', { how: program?.inferredNote?.(p.lastActivity) || t('最后一次积分活动 {date}。', { date: p.lastActivity }) })
      : `${t('网站显示的过期日')}${p.lastActivity ? `\n${t('最后一次积分活动 {date}', { date: p.lastActivity })}` : ''}`;
    return [
      line(h('span', { class: `date info${p.expiresInferred ? ' inferred' : ''}`, 'data-tip': tip }, t('{date} 到期', { date: p.expiresAt })),
        p.expiresInferred ? h('span', { class: 'tag' }, t(' · 推算')) : null),
      timeLeft(p.expiresAt) ? line(timeLeft(p.expiresAt)) : null,
    ];
  }
  return [line(h('span', { class: 'unknown info', 'data-tip': program?.pointsNote || t('还没读到过期日。') }, t('有效期未知')))];
}

// The balance box: the number, and under it how long the points last.
function balanceStat(acc, program, label = program?.balanceLabel || t('积分')) {
  const p = acc.points || {};
  return h('div', null,
    h('dt', null, label, staleMark(acc.pointsCapturedAt ?? acc.capturedAt)),
    h('dd', null, shownNumber(p.balance)),
    h('div', { class: 'expiry' }, expiryLines(p, program, acc.account?.tier)));
}

// The program's other balances (program.balances). A balance made of a single dated entry is
// already listed below with its date. One whose expiry the site does not show says where it is
// (expiryNote), under a balance that has something to expire.
function balanceStats(acc) {
  return extraBalances(acc)
    .filter(({ entriesCoverBalance: covered, credit }) => !(covered && credit.entries?.length === 1 && entriesCoverBalance(credit)))
    .map(({ label, money, balance, credit, expiryNote }) => h('div', null,
      h('dt', null, label, staleMark(credit.capturedAt)),
      h('dd', null, money ? shownMoney(balance) : shownNumber(balance)),
      expiryNote && (money ? balance.amount : balance) > 0
        ? h('div', { class: 'expiry' }, h('span', { class: 'line' },
          h('span', { class: 'unknown info', 'data-tip': expiryNote.tip }, expiryNote.text)))
        : null));
}

// Small boxes share one row (two or three columns, by how many there are); wide ones follow.
function statsGrid(boxes, ...wide) {
  const small = boxes.filter(Boolean);
  if (!small.length && !wide.some(Boolean)) return null;
  const columns = Math.min(3, Math.max(1, small.length));
  return h('dl', { class: 'stats', style: `grid-template-columns: repeat(${columns}, minmax(0, 1fr)); --columns: ${columns}` },
    small, wide.filter(Boolean));
}

// One line: the name and how long is left; the date is in the badge's hover hint. A second line
// only when it says something the badge can't: a deadline that isn't the expiry ("预订截止 …"),
// or the page's own words when it gives no date.
// How long an expired award stays on its card (greyed) before it is dropped.
const EXPIRED_SHOWN_DAYS = 30;

function awardView(a) {
  const when = a.expiresAt ? `${t(a.deadlineLabel || '到期')} ${a.expiresAt}` : a.expiresText || t('页面没写过期日');
  const { name, value } = shownReward(a);
  const expired = a.urgency === 'expired';
  return h('li', { class: `award ${a.urgency}`, 'data-id': a.id },
    h('div', { class: 'award-main' },
      h('span', { class: `award-label${a.details?.length ? ' info' : ''}`, 'data-tip': a.details?.join('\n') || null },
        name, value ? h('b', { class: 'award-value' }, ` ${value}`) : null),
      a.deadlineLabel || !a.expiresAt || expired ? h('span', { class: 'award-date' }, when) : null,
    ),
    h('span', { class: 'badge', 'data-tip': a.expiresAt ? when : null }, badgeText(a)),
  );
}

// --- The card's "…" menu ------------------------------------------------------------------------
// Deleting is rare, so it waits behind a "…" button. Its menu floats over the page under the
// button, like any menu: opening it moves nothing (a row added inside the card would push the
// cards below down). Outside click, Escape and scrolling close it.

const menuItems = new Map(); // account key -> its menu's actions, from the last render
let menuEl = null;

const menuButton = (key) => document.querySelector(`button[data-account-menu="${CSS.escape(key)}"]`);
function closeMenu({ focus = false } = {}) {
  const key = ui.openMenu;
  if (!key) return;
  ui.openMenu = null;
  render();
  if (focus) menuButton(key)?.focus();
}

// Called after every render: shows the open menu next to its button, or none.
export function placeAccountMenu() {
  menuEl?.remove();
  menuEl = null;
  const key = ui.openMenu;
  const button = key && menuButton(key);
  if (!button) {
    ui.openMenu = null;
    return;
  }
  menuEl = h('div', { class: 'account-menu', role: 'menu', 'aria-label': button.getAttribute('aria-label') },
    menuItems.get(key).map(({ label, cls, run }) => h('button', { type: 'button', role: 'menuitem', class: cls, onclick: () => {
      ui.openMenu = null;
      render();
      run();
    } }, label)));
  document.body.append(menuEl);
  const box = button.getBoundingClientRect();
  const left = Math.max(8, Math.min(box.right - menuEl.offsetWidth, document.documentElement.clientWidth - menuEl.offsetWidth - 8));
  const below = box.bottom + 4;
  const top = below + menuEl.offsetHeight <= window.innerHeight - 8 ? below : box.top - menuEl.offsetHeight - 4;
  Object.assign(menuEl.style, { left: `${left}px`, top: `${Math.max(8, top)}px` });
  menuEl.querySelector('button')?.focus({ preventScroll: true });
}

document.addEventListener('click', (event) => {
  if (ui.openMenu && !event.target.closest?.('.account-menu, button[data-account-menu]')) closeMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && ui.openMenu) closeMenu({ focus: true });
});
document.addEventListener('scroll', () => closeMenu(), true);

// The card's menu: its tier progress (an account that has some), a sign-in to add another account of
// the program (login-wait.js `another`), and deleting it. Nothing deletes an account but this: a
// single card's record, a Chase sign-in's cards (`group`, the group's own menu), or one Chase card
// (`line`, its line in the group, whose menu only deletes it).
function accountActions(acc, label = acc.programName, { group = null, line = false } = {}) {
  const menuKey = group ? `group@${acc.accountKey}` : acc.accountKey;
  const remove = async () => {
    const member = (suffix) => memberText(shownMember(suffix));
    const who = group ? loginText(group, ui.dashboard?.accounts || group, member) : acc.account?.memberSuffix ? member(acc.account.memberSuffix) : '';
    if (!confirm(t('删除 {what} 的本地数据？', { what: who ? `${acc.programName} ${who}` : acc.programName }))) return;
    await deleteAccounts((group || [acc]).map(({ accountKey }) => accountKey));
  };
  // Tier progress, for an account that has some (or had it turned off): not everyone chases a tier.
  const progress = !group && (acc.tierProgress || acc.premierProgress || acc.progressOff)
    ? [{ label: acc.progressOff ? t('跟踪会籍进度') : t('不跟踪会籍进度'), run: () => setProgressTracking(acc.accountKey, Boolean(acc.progressOff)) }]
    : [];
  const another = line ? [] : [{ label: t('登录另一个账户'), run: () => startLogin(acc.program, false, null, true) }];
  menuItems.set(menuKey, [...progress, ...another, { label: group ? t('删除这组卡') : t('删除这条记录'), cls: 'destructive', run: remove }]);
  const menuOpen = ui.openMenu === menuKey;
  const toggleMenu = () => {
    ui.openMenu = menuOpen ? null : menuKey;
    render();
    if (!ui.openMenu) menuButton(menuKey)?.focus();
  };
  return {
    button: h('button', { type: 'button', class: 'ghost icon-button more', 'aria-label': t('{name} 的更多操作', { name: label }),
      'aria-haspopup': 'menu', 'aria-expanded': String(menuOpen), 'data-account-menu': menuKey, onclick: toggleMenu }, icon('more')),
  };
}

// "2026 Q4" → "Q4": a quarter row shows the current quarter only.
const shortQuarter = (quarter) => quarter.split(' ').pop();

// The quarter's categories, on a line of their own under the row's title: cut to one line, the whole
// text on hover (the line itself holds all of it, for a screen reader).
const categoriesLine = (text) => (text ? h('span', { class: 'quarter-categories', 'data-tip': text }, text) : null);

// amount: already masked in hide-numbers mode ("$••• / $75": the cap is the card's, not the
// member's). The bar is not shown then: against a known cap it would tell the amount.
function quarterlyMeter(label, capturedAt, value, max, amount, categories = null) {
  return h('div', { class: 'flex-quarter' },
    h('span', null, label, staleMark(capturedAt)),
    h('span', null, amount),
    categoriesLine(categories),
    ui.masked ? null : h('progress', { max, value, 'aria-label': label, 'aria-valuetext': amount }));
}

function quarterlyCardProgress(account) {
  if (!account.chaseQuarterlyCard || !listed(account)) return null;
  const quarter = quarterOf(ui.dashboard?.today);
  const progress = account.chaseQuarterlyProgress;
  // The card's line above already names it, when Chase showed its name.
  const label = account.chaseCardName ? `${shortQuarter(quarter)} 5%` : `Freedom · ${shortQuarter(quarter)} 5%`;
  const categories = account.chaseQuarterlyCategories?.quarter === quarter ? account.chaseQuarterlyCategories.text : null;
  if (!progress || progress.quarter !== quarter) {
    return h('div', { class: 'flex-quarter' }, h('span', null, label),
      h('span', { class: 'muted' }, t('待同步')),
      categoriesLine(categories));
  }
  // Chase counts cash or spending, so the amount says which.
  const { value, unit } = progress;
  const max = unit === 'percent' ? 100 : unit === 'cash' ? 75 : 1500;
  const amount = unit === 'percent' ? `${ui.masked ? '•••' : value}%` :
    `${unit === 'cash' ? t('返现') : t('消费')} ${shownMoney({ amount: value, currency: 'USD' })} / $${max.toLocaleString('en-US')}`;
  return quarterlyMeter(label, progress.capturedAt, value, max, amount, categories);
}

function boaRewardsView(account) {
  if (account.program !== 'boa') return null;
  const quarter = quarterOf(ui.dashboard?.today);
  const progress = account.boaSpending;
  const label = t('{quarter} 合并消费', { quarter: shortQuarter(quarter) });
  // The cap is the card's (shown even with numbers hidden); what was spent is the member's.
  const amount = progress && `${shownMoney({ amount: progress.spent, currency: 'USD' })} / ${creditAmount({ amount: progress.cap, currency: 'USD' })}`;
  return h('div', null,
    account.boaChoiceCategory && h('div', { class: 'flex-quarter' }, h('span', null, t('3% 自选类别')), h('span', null, account.boaChoiceCategory)),
    progress?.quarter === quarter
      ? quarterlyMeter(label, progress.capturedAt, progress.spent, progress.cap, amount)
      : h('div', { class: 'flex-quarter' }, h('span', null, label), h('span', { class: 'muted' }, t('待同步'))));
}

// A statement credit used within a period: its name, with a badge on the right like an award's
// (the time left, coloured while some is unused: what is not used by then is gone; "已用完" once it
// all is), and under them its bar with the amount used on the bar's right. Without a read for this
// period (current false), "待同步" there instead: the card's refresh icon gets one. Without a deadline (a period
// the page does not name), no badge: what was read, as it was read.
function creditMeter({ name, deadline = null, left, current, value, max, capturedAt }) {
  const usedUp = current && value >= max;
  const days = left ? t('剩 {span}', { span: spanText(ui.dashboard.today, deadline) || t('{n} 天', { n: left }) }) : t('今天截止');
  const badge = usedUp ? t('已用完') : deadline ? days : null;
  const row = (...rest) => h('div', { class: `flex-quarter credit-meter ${usedUp ? 'ok' : deadline ? urgencyOf(left) : ''}` },
    h('span', null, name, current ? staleMark(capturedAt) : null),
    badge ? h('span', { class: 'badge', 'data-tip': deadline ? t('{date} 截止', { date: deadline }) : null }, badge) : null,
    h('div', { class: 'credit-meter-bar' }, ...rest));
  if (!current) return row(h('span', { class: 'muted' }, t('待同步')));
  // With numbers hidden: "$••• / $25" (the cap is the card's) and no bar, as for a quarter's.
  const amount = `${shownMoney({ amount: value, currency: 'USD' })} / $${max.toLocaleString('en-US')}`;
  return row(ui.masked ? null : h('progress', { max, value, 'aria-label': name, 'aria-valuetext': amount }), h('span', null, amount));
}

// Amex's monthly credits: each bar is for one month. A bar from an earlier month is no longer this
// one's: it waits for a read. A bar that names no month is shown as read, with no month-end.
function amexCreditsView(account) {
  const today = ui.dashboard?.today;
  if (account.program !== 'amex' || !account.amexCredits?.length || !today) return null;
  const deadline = monthEnd(today);
  return h('div', null, account.amexCredits.map((c) => creditMeter({
    name: amexCreditName(c), value: c.value, max: c.max, capturedAt: c.capturedAt,
    ...(c.month == null ? { current: true } : {
      deadline, left: daysBetween(today, deadline), current: c.month === today.slice(0, 7),
    }),
  })));
}

// A Sapphire Preferred's Chase Travel hotel credit, per account anniversary year (chase-benefits.js).
// Past the year's end, or never read, it waits for the next Chase refresh, which reads it.
function chaseHotelCreditView(account) {
  const today = ui.dashboard?.today;
  if (!hasHotelCredit(account.chaseCardName) || !today) return null;
  const credit = account.credits?.chaseHotelCredit;
  const current = Boolean(credit?.renewsAt) && today <= credit.renewsAt;
  if (!current) return h('div', { class: 'flex-quarter' }, h('span', null, t('Chase Travel 酒店额度')), h('span', { class: 'muted' }, t('待同步')));
  return creditMeter({ name: t('Chase Travel 酒店额度'), deadline: credit.renewsAt, left: daysBetween(today, credit.renewsAt), current,
    value: credit.earned, max: credit.max, capturedAt: credit.capturedAt });
}

function discoverQuarterlyView(account) {
  const progress = account.discoverQuarterly;
  const eligible = account.discoverQuarterlyCard ?? ['active', 'inactive'].includes(progress?.status);
  if (account.program !== DISCOVER.id || !eligible) return null;
  const quarter = quarterOf(ui.dashboard?.today);
  const categories = progress?.quarter === quarter ? progress.categories : null;
  const label = `${shortQuarter(quarter)} 5%`;
  if (progress?.quarter !== quarter || progress.status !== 'active') {
    const status = progress?.quarter === quarter ? progress.status : null;
    return h('div', { class: 'flex-quarter' },
      h('span', null, label, status && staleMark(progress.capturedAt)),
      h('span', { class: 'muted' }, status === 'inactive' ? t('待激活') : t('待同步')),
      categoriesLine(categories));
  }
  // The bar says it is cash back: the amount needs no word for it.
  const { earned, cap, capturedAt } = progress;
  const amount = `${shownMoney({ amount: earned, currency: 'USD' })} / $${cap.toLocaleString('en-US')}`;
  return quarterlyMeter(label, capturedAt, earned, cap, amount, categories);
}

// The figure on a card's line, and its group's total: points, or a program without them its first
// money balance (BofA's Cash Rewards, Discover's). Null: nothing to sum (Amex).
function lineFigure(program, accounts) {
  if (program?.tracksPoints !== false) return { label: t('积分合计'), value: (acc) => acc.points?.balance ?? null, show: shownNumber };
  const balance = program?.balances?.find((b) => b.money);
  if (!balance) return null;
  return { label: t('{label}合计', { label: balance.label }), value: (acc) => acc.credits?.[balance.key]?.balance?.amount ?? null,
    show: (amount) => shownMoney({ amount, currency: accounts.map((acc) => acc.credits?.[balance.key]?.balance?.currency).find(Boolean) || 'USD' }) };
}

// The cards of one sign-in (programs.js groupsCards: Chase, BofA, Discover) as one card: the
// program's name and the sign-in's refresh and menu on top, their total, then a line for each card
// (its name and ending, its own figure and menu) with its own rows under it.
export function groupView(accounts, handle) {
  const [first] = accounts;
  const program = programById(first.program);
  const figure = lineFigure(program, accounts);
  // A card gone from its list (chase.js markMissingChaseCards) is not in the total or its age.
  const shown = accounts.filter(listed);
  const total = figure && shown.map(figure.value).filter((v) => v != null).reduce((sum, v) => sum + v, null);
  const capturedAt = shown.map((account) => account.pointsCapturedAt ?? account.capturedAt).filter(Boolean).sort()[0];
  const name = program?.name || first.programName;
  // The group's own menu: another sign-in, or deleting this one's cards.
  const actions = accountActions(first, name, { group: accounts });
  const totalBox = !figure ? null : program?.tracksPoints !== false
    ? balanceStat({ points: { balance: total }, capturedAt }, program, figure.label)
    : h('div', null, h('dt', null, figure.label, staleMark(capturedAt)), h('dd', null, figure.show(total)));
  return h('article', { class: 'card account', 'data-key': first.accountKey },
    h('div', { class: 'acc-head' }, handle, brandIcon(first.program, 28), h('span', { class: 'acc-title' }, name),
      refreshView(first.program, accounts.map((account) => account.capturedAt).filter(Boolean).sort().at(-1), accounts),
      actions.button),
    otherAccountView(accounts),
    statsGrid([totalBox]),
    h('ul', { class: 'group-cards', 'aria-label': t('{name} 卡片明细', { name }) }, accounts.map((account) => {
      const suffix = memberText(shownMember(account.account.memberSuffix));
      // The card's name as the site lists it ("Sapphire Preferred"), before its ending. With numbers
      // hidden the name alone (an ending says nothing then), unless the site showed none.
      const cardName = program?.cardName?.(account);
      const title = cardName ? h('span', { class: 'card-line-name' }, cardName) : null;
      const number = ui.masked && title ? null : suffix;
      const actions = accountActions(account, `${name} ${cardName ? `${cardName} ` : ''}${suffix}`, { line: true });
      const value = figure?.value(account);
      if (!listed(account)) {
        const since = localDateOf(account.chaseMissingSince);
        const tip = t('{since} 起 {name} 的卡片列表里没有这张卡（销卡或换了卡号）。上次读到 {last}，不计入合计，也不用再刷新。不需要了，点右边的「…」删除这条记录。',
          { since, name, last: value == null ? '—' : figure.show(value) });
        return h('li', { class: 'missing' },
          h('div', { class: 'card-line' }, title, number && h('span', { class: 'card-line-number' }, number),
            h('span', { class: 'card-line-figure info', 'data-tip': tip }, t('已不在列表')), actions.button));
      }
      return h('li', null,
        h('div', { class: 'card-line' }, title, h('span', { class: 'card-line-number' }, number,
          staleMark(account.pointsCapturedAt ?? account.capturedAt)),
          figure && value != null ? h('span', { class: 'card-line-figure' }, figure.show(value)) : null, actions.button),
        quarterlyCardProgress(account),
        chaseHotelCreditView(account),
        discoverQuarterlyView(account),
        boaRewardsView(account),
        amexCreditsView(account));
    })));
}

// A card's issue (lib/next-step.js): its site's, or, with several sign-ins of the program stored,
// that the site is signed in as another one. login: the card's accounts (one, or a Chase group).
function issueFor(programId, login) {
  const program = programById(programId);
  const status = ui.dashboard?.auto?.[programId];
  return login
    ? accountIssue(program, status, login, ui.dashboard?.accounts || [], (suffix) => memberText(shownMember(suffix)))
    : siteIssue(program, status);
}

// The card's top right: when its data was last read ("3 分钟前更新"), every time, so a read that found
// nothing new still shows it happened (a failed last run is in the hover text); then the refresh
// icon, which reads this site alone. Signed out, it goes to the sign-in instead, and the site is
// read once the user has signed in, whether that was known before or this read found it. Signed
// in as another of the user's accounts, it opens the site to switch to this card's, then reads.
function refreshView(programId, capturedAt, login = null) {
  const program = programById(programId);
  const issue = issueFor(programId, login);
  const ago = capturedAt && agoText(capturedAt, Date.now());
  const turning = ui.busy && ui.runPrograms?.includes(programId);
  const refreshSite = async () => {
    if (issue?.action) return act(issue.action);
    await oneClick([programId]);
    const after = issueFor(programId, login);
    if (!after?.action) return null;
    // The sign-in line replaces the result box that would say the same.
    ui.status = null;
    return act(after.action);
  };
  return h('span', { class: 'acc-refresh' },
    // Hover says something only when the last read did not work ("上次抓取时没登录").
    ago ? h('span', { class: `acc-updated${issue?.text ? ' info' : ''}`, 'data-tip': issue?.text || null },
      ago === t('刚刚') ? t('刚刚更新') : t('{ago}更新', { ago })) : null,
    h('button', {
      type: 'button', class: `ghost icon-button card-refresh${turning ? ' spinning' : ''}`, disabled: ui.busy,
      'aria-label': `${issue?.action?.label || t('重新抓取')} ${program?.name || ''}`.trim(), onclick: refreshSite,
    }, icon('refresh')));
}

// Signed in as another of the user's accounts: said on the card, since its refresh icon then
// switches accounts instead of reading. Plain text, like the note below.
function otherAccountView(login) {
  const issue = issueFor(login[0].program, login);
  return issue?.result === 'other-account'
    ? h('p', { class: 'card-note' }, h('span', { class: 'info', 'data-tip': t('要更新这张卡，点右上角的刷新图标：{how}', { how: issue.action.detail }) }, issue.text))
    : null;
}

// An airline's or hotel's whole member number (kept when a page showed it whole: member-suffix.js
// memberNumberOf), copied by a small button after its ending; the card still shows the ending only.
// The button is its own small target, not the ending itself, so a stray click on the card does not
// replace what the user had copied: the popup cannot put that back without the permission to read
// the clipboard, which Chrome words as reading everything the user copies. The hint says it worked.
const copyTip = () => t('复制完整会员号');
// Where the async clipboard is refused (a page without the permission), the older copy of a
// selection, from a field put in and taken out at once; focus goes back to the button.
function copyBySelection(text, back) {
  const field = document.body.appendChild(h('textarea', { readonly: true, 'aria-hidden': 'true', style: 'position:fixed;opacity:0;pointer-events:none' }));
  field.value = text;
  field.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {}
  field.remove();
  back.focus({ preventScroll: true });
  return copied;
}
const COPIED_MS = 1500;
function copyMemberButton(acc) {
  const number = acc.account?.memberNumber;
  if (!number || ui.masked) return null;
  const label = t('复制 {name} 完整会员号', { name: acc.programName });
  const button = h('button', {
    type: 'button', class: 'ghost icon-button copy-member', 'aria-label': label, 'data-tip': copyTip(),
    onclick: async () => {
      const copied = await navigator.clipboard.writeText(number).then(() => true, () => copyBySelection(number, button));
      button.replaceChildren(icon(copied ? 'check' : 'copy'));
      button.classList.toggle('copied', copied);
      button.setAttribute('aria-label', copied ? t('已复制完整会员号') : label);
      flashTip(button, copied ? t('已复制完整会员号') : t('没能复制，请再点一次'));
      clearTimeout(button.reset);
      button.reset = setTimeout(() => {
        button.replaceChildren(icon('copy'));
        button.classList.remove('copied');
        button.setAttribute('aria-label', label);
        button.dataset.tip = copyTip();
        if (button.matches(':hover, :focus-visible')) flashTip(button, copyTip());
        else hideTip();
      }, COPIED_MS);
    },
  }, icon('copy'));
  return button;
}

export function accountView(acc, handle = null) {
  const program = programById(acc.program);
  const tracksAwards = program?.tracksAwards !== false;
  const actions = accountActions(acc);
  // Tier progress the user does not track (its menu): not shown.
  const premier = !acc.progressOff && acc.premierProgress;
  // Marriott's Awards panel keeps listing certificates after they expire. One that expired lately
  // stays on the card, greyed and struck through with its date (sorted last), so the user sees
  // where it went; after EXPIRED_SHOWN_DAYS it is dropped.
  const shown = acc.awards.filter((a) => a.daysLeft == null || a.daysLeft >= -EXPIRED_SHOWN_DAYS);
  const current = shown.filter((a) => a.urgency !== 'expired');
  const member = acc.account?.memberSuffix ? shownAccount(acc.accountKey, acc.account.memberSuffix) : null;
  return h('article', { class: 'card account', 'data-key': acc.accountKey },
    h('div', { class: 'acc-head' },
      handle,
      brandIcon(acc.program, 28),
      // The name has the first line to itself (two, when too long for one); the member number and the
      // tier share the next, so a long name ("American Airlines") and a long tier ("Executive Platinum") both fit.
      // With numbers hidden the member number is left out (shownAccount).
      h('div', { class: 'acc-title' },
        h('span', { class: 'acc-name' }, acc.programName),
        member || acc.account?.tier ? h('span', { class: 'acc-sub' },
          member ? h('span', { class: 'acc-member' }, member, copyMemberButton(acc)) : null,
          acc.account?.tier ? h('span', { class: `chip${tierTone(acc.account.tier) ? ` tier-${tierTone(acc.account.tier)}` : ''}` }, acc.account.tier) : null)
          : null),
      refreshView(acc.program, acc.capturedAt, [acc]),
      actions.button,
    ),
    otherAccountView([acc]),
    // A record without points is one whose balance the user does not track (United's miles).
    statsGrid([program?.tracksPoints !== false && acc.points ? balanceStat(acc, program) : null, ...balanceStats(acc)],
      premier ? premierProgressMetric(premier, acc.account?.tier, staleMark(premier.capturedAt ?? acc.capturedAt)) : null,
      acc.progressOff ? null : tierProgressMetric(acc, acc.tierProgress ? staleMark(acc.tierProgress.capturedAt ?? acc.capturedAt) : null)),
    quarterlyCardProgress(acc),
    discoverQuarterlyView(acc),
    boaRewardsView(acc),
    amexCreditsView(acc),
    // No awards: nothing to list, so nothing is said; the card just ends. Only an award list
    // never read, or one read long ago, gets a line, since an empty card can't tell those apart.
    tracksAwards && acc.awardsCapturedAt && staleMark(acc.awardsCapturedAt)
      ? h('p', { class: 'awards-head' }, current.length ? t('券列表') : t('没有券'), staleMark(acc.awardsCapturedAt))
      : null,
    shown.length
      ? h('ul', { class: 'awards' }, shown.map(awardView))
      : tracksAwards && !acc.awardsCapturedAt ? h('p', { class: 'muted small' }, t('还没读到券。')) : null,
  );
}
