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
import { sectionShown } from '../../lib/sections.js';
import { tierTone } from '../../lib/tiers.js';
import { deleteAccounts, oneClick, setSectionShown, startLogin } from '../actions.js';
import { flashTip, h, hideTip, icon } from '../dom.js';
import { badgeText, readPref, render, shownAccount, shownMember, shownMoney, shownNumber, shownReward, timeLeft, ui, writePref } from '../ui.js';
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
      // Only part of the balance expires then (JAL lists its miles by month): how many, before the date.
      line(h('span', { class: `date info${p.expiresInferred ? ' inferred' : ''}`, 'data-tip': tip },
        p.expiringBalance != null && p.expiringBalance < p.balance
          ? t('{n} 于 {date} 到期', { n: shownNumber(p.expiringBalance), date: p.expiresAt }) : t('{date} 到期', { date: p.expiresAt })),
        p.expiresInferred ? h('span', { class: 'tag' }, t(' · 推算')) : null),
      timeLeft(p.expiresAt) ? line(timeLeft(p.expiresAt)) : null,
    ];
  }
  // Hover only where the program says why ("有效期未知" says the rest).
  const note = program?.pointsNote;
  return [line(h('span', { class: `unknown${note ? ' info' : ''}`, 'data-tip': note || null }, t('有效期未知')))];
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
// While the card is edited every balance has its box, for its switch.
function balanceStats(acc, edit) {
  return extraBalances(acc)
    .filter(({ entriesCoverBalance: covered, credit }) => edit || !(covered && credit.entries?.length === 1 && entriesCoverBalance(credit)))
    .filter(({ key }) => edit || sectionShown(acc, key))
    .map(({ key, label, money, balance, credit, expiryNote }) => part(edit, key, h('div', null,
      h('dt', null, label, staleMark(credit.capturedAt)),
      h('dd', null, money ? shownMoney(balance) : shownNumber(balance)),
      expiryNote && (money ? balance.amount : balance) > 0
        ? h('div', { class: 'expiry' }, h('span', { class: 'line' },
          h('span', { class: 'unknown info', 'data-tip': expiryNote.tip }, expiryNote.text)))
        : null)));
}

// Small boxes share one row (two or three columns, by how many there are); wide ones follow.
function statsGrid(boxes, ...wide) {
  const small = boxes.filter(Boolean);
  if (!small.length && !wide.some(Boolean)) return null;
  const columns = Math.min(3, Math.max(1, small.length));
  return h('dl', { class: 'stats', style: `grid-template-columns: repeat(${columns}, minmax(0, 1fr)); --columns: ${columns}` },
    small, wide.filter(Boolean));
}

// --- Choosing what the card shows (lib/sections.js) ----------------------------------------------
// The card's "…" › 调整显示内容 puts it in edit mode (ui.editing: the menu's key): each part can be
// clicked anywhere to turn it off or on, and shows a small check in the blank space at its left, so
// nothing on the card moves for it. A part turned off stays where it is, faded, so the user sees what
// it was and turns it back on right there (an expired award, faded too, is struck through). In the
// list each row shows, and turns, the part it belongs to. 完成 or Escape leaves. Out of
// edit mode a part turned off is not on the card at all. A sign-in's cards (groupView) are edited
// together, from the group's menu: each card's rows under its line, each card its own choice.

// Whether the card has a quarter's row: Chase's or Discover's 5%, or BofA's spending.
const discoverEligible = (account) => account.program === DISCOVER.id &&
  (account.discoverQuarterlyCard ?? ['active', 'inactive'].includes(account.discoverQuarterly?.status));
const hasQuarter = (account) => Boolean(account.chaseQuarterlyCard && listed(account)) || discoverEligible(account) || account.program === 'boa';

// The rows under a card's line in a sign-in's card (groupView): its quarter, its hotel credit.
const lineSections = (account) => (listed(account) ? [
  hasQuarter(account) ? 'quarterly' : null,
  hasHotelCredit(account.chaseCardName) ? 'chaseHotelCredit' : null,
].filter(Boolean) : []);

// The parts the card can show, in its order: each with something to show, and tier progress turned
// off (its pages are skipped then, so there may be nothing to show yet).
function cardSections(acc, program) {
  return [
    program?.tracksPoints !== false && acc.points ? 'points' : null,
    ...extraBalances(acc).map(({ key }) => key),
    acc.tierProgress || acc.premierProgress || !sectionShown(acc, 'progress') ? 'progress' : null,
    ...lineSections(acc),
    acc.program === 'amex' && acc.amexCredits?.length ? 'amexCredits' : null,
    program?.tracksAwards !== false || acc.awards.some(({ section }) => section === 'awards') ? 'awards' : null,
  ].filter(Boolean);
}

// How many of a card's parts are turned off, for its menu ("调整显示内容 · 已关 2 项"): what is gone
// from the card is said where it is brought back, and nowhere on the card itself.
const partsOff = (accounts) => (accounts.length > 1
  ? accounts.flatMap((account) => lineSections(account).filter((key) => !sectionShown(account, key)))
  : cardSections(accounts[0], programById(accounts[0].program)).filter((key) => !sectionShown(accounts[0], key))).length;

// Whether a card has something to choose: a single card two parts or more (one must stay); a
// sign-in's cards a row under any line (each line keeps its name and figure).
export const canChooseSections = (accounts) => (accounts.length > 1
  ? accounts.some((account) => lineSections(account).length)
  : cardSections(accounts[0], programById(accounts[0].program)).length > 1);

function sectionName(acc, program, key) {
  if (key === 'points') return program?.balanceLabel || t('积分');
  if (key === 'progress') return t('会籍进度');
  if (key === 'quarterly') return t('本季进度');
  if (key === 'amexCredits') return t('每月额度');
  if (key === 'chaseHotelCredit') return t('Chase Travel 酒店额度');
  if (key === 'awards') return t('券列表');
  return extraBalances(acc).find((balance) => balance.key === key)?.label || key;
}

const checkId = (edit, key) => `${edit.acc.accountKey}|${key}`;
const checkOf = (id) => document.querySelector(`input[data-section="${CSS.escape(id)}"]`);

// The part's check: one per part, the keyboard's way to it. The last part shown on a single card
// can't be turned off: a card needs something on it. edit.line: the card's name on its line in a
// sign-in's card, for the check's label.
function sectionCheck(edit, key, shown) {
  const { acc, program, line } = edit;
  const id = checkId(edit, key);
  const name = sectionName(acc, program, key);
  return h('input', {
    type: 'checkbox', class: 'part-check', checked: shown, disabled: shown && edit.shownCount === 1, 'data-section': id,
    'aria-label': t('显示{name}', { name: line ? `${line} ${name}` : name }),
    onchange: async (event) => {
      showPart(id, event.target.checked);
      await setSectionShown(acc.accountKey, key, event.target.checked, FADE_MS);
      checkOf(id)?.focus({ preventScroll: true });
    },
  });
}

// The part fades, or comes back, at once on the page as it is, so the change is seen happening (a
// short transition, popup.css: FADE_MS); the page drawn once it is saved, and the fade is over, says
// the same.
const FADE_MS = 150;
function showPart(id, shown) {
  for (const el of document.querySelectorAll(`[data-part="${CSS.escape(id)}"]`)) {
    el.classList.toggle('section-off', !shown);
    el.querySelector(':scope > span.part-check')?.classList.toggle('checked', shown);
  }
}

// A click anywhere on a part turns it, through its check (which may be elsewhere: a list row's part
// is a balance's box, or the first row of the list).
function turnedByClick(el, id) {
  el.dataset.part = id;
  el.addEventListener('click', (event) => {
    if (event.target.matches?.('input.part-check')) return;
    checkOf(id)?.click();
  });
  return el;
}

// A part of the card while the card is edited (edit: null otherwise): its check, at its left, and the
// whole of it clickable. Tier progress drawn in two boxes has one check, on the first.
function part(edit, key, el, withCheck = true) {
  if (!edit || !el) return el;
  const shown = sectionShown(edit.acc, key);
  el.classList.add('section');
  if (!shown) el.classList.add('section-off');
  if (withCheck) {
    const check = sectionCheck(edit, key, shown);
    if (check.disabled) el.dataset.tip = t('至少要留一项');
    el.prepend(check);
  }
  return turnedByClick(el, checkId(edit, key));
}

// A list row while the card is edited: the state of the part it belongs to, as a check that only
// shows it (the part's own check is elsewhere), or that check itself (host: the list's first row).
function listRow(edit, key, li, host) {
  const shown = sectionShown(edit.acc, key);
  li.classList.add('part-row');
  li.prepend(host ? sectionCheck(edit, key, shown) : h('span', { class: `part-check${shown ? ' checked' : ''}`, 'aria-hidden': 'true' }));
  return turnedByClick(li, checkId(edit, key));
}

// While a card is edited the summary at the top keeps what it showed (views/expiry-summary.js):
// each switch would make it longer or shorter, moving the card, and the next switch, under the
// pointer. It catches up at 完成.
function startEdit(key) {
  hintSeen();
  ui.editing = key;
  ui.summaryAccounts = ui.dashboard?.accounts || null;
  render();
}

// The card keeps its place on screen while the summary above catches up and the parts turned off
// fold away; focus goes back to its "…" (focus: false, for a click that went elsewhere).
function leaveEdit({ focus = true } = {}) {
  const key = ui.editing;
  const card = () => document.querySelector(`.account[data-key="${CSS.escape(key.replace(/^group@/, ''))}"]`);
  const before = card()?.getBoundingClientRect().top;
  ui.editing = null;
  ui.summaryAccounts = null;
  render();
  const after = card()?.getBoundingClientRect().top;
  if (before != null && after != null && after !== before) window.scrollBy(0, after - before);
  if (focus) menuButton(key)?.focus({ preventScroll: true });
}

// A click anywhere but the card being edited (another card, the summary, the settings button, the
// popup's background) ends the editing first, as a click outside closes a menu, then does what it
// does: caught on its way down, so what it does meets the card as it is after 完成. The menu item
// that started the editing is gone from the page by then (its menu closed).
document.addEventListener('click', (event) => {
  const target = event.target;
  if (!ui.editing || !target.isConnected || target.closest?.('.account.editing, .account-menu')) return;
  leaveEdit({ focus: false });
}, true);

// 完成 takes the place of the "…" it was opened from, so the card's head does not move.
const doneButton = () => h('button', { type: 'button', class: 'link edit-done', onclick: () => leaveEdit() }, t('完成'));
// One quiet line at the card's foot, under everything, so it moves nothing above it.
const editNote = () => h('p', { class: 'card-note edit-note' }, t('关掉的项目不在卡片上显示，到期也不再提醒。'));

// Once, on the first card that has parts to choose from, until it is closed or the card is edited.
const HINT_PREF = 'sectionsHint';
export const sectionsHintDue = () => readPref(HINT_PREF) !== 'seen';
const hintSeen = () => writePref(HINT_PREF, 'seen');
function sectionsHint() {
  return h('p', { class: 'card-note section-hint' },
    h('span', null, t('不关心的项目，可以在右上角「…」›「调整显示内容」里关掉；关掉的项目到期不再提醒。')),
    h('button', { type: 'button', class: 'ghost icon-button', 'aria-label': t('知道了'), onclick: () => {
      hintSeen();
      render();
    } }, icon('close')));
}

// One line: the name and how long is left; the date is in the badge's hover hint. A second line
// only when it says something the badge can't: a deadline that isn't the expiry ("预订截止 …"),
// or the page's own words when it gives no date.
// How long an expired award stays on its card (greyed) before it is dropped.
const EXPIRED_SHOWN_DAYS = 30;

// off: its part is turned off, while the card is edited.
function awardView(a, off = false) {
  const when = a.expiresAt ? `${t(a.deadlineLabel || '到期')} ${a.expiresAt}` : a.expiresText || t('页面没写过期日');
  const { name, value } = shownReward(a);
  const expired = a.urgency === 'expired';
  const dateShown = Boolean(a.deadlineLabel || !a.expiresAt || expired);
  return h('li', { class: `award ${a.urgency}${off ? ' section-off' : ''}`, 'data-id': a.id },
    h('div', { class: 'award-main' },
      h('span', { class: `award-label${a.details?.length ? ' info' : ''}`, 'data-tip': a.details?.join('\n') || null },
        name, value ? h('b', { class: 'award-value' }, ` ${value}`) : null),
      dateShown ? h('span', { class: 'award-date' }, when) : null,
    ),
    // The date on hover, unless it is written right there.
    h('span', { class: 'badge', 'data-tip': dateShown ? null : when }, badgeText(a)),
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
  if (event.key !== 'Escape') return;
  if (ui.openMenu) closeMenu({ focus: true });
  else if (ui.editing) leaveEdit();
});
document.addEventListener('scroll', () => closeMenu(), true);

// The card's menu: choosing what the card shows (a card with parts to choose), a sign-in to add another account of
// the program (login-wait.js `another`), and deleting it. Nothing deletes an account but this: a
// single card's record, a Chase sign-in's cards (`group`, the group's own menu), or one Chase card
// (`line`: a card gone from its list, whose line's menu only deletes it; a card still on its list
// has no menu of its own, since the next read of the list would only bring a deleted one back).
function accountActions(acc, label = acc.programName, { group = null, line = false } = {}) {
  const menuKey = group ? `group@${acc.accountKey}` : acc.accountKey;
  const remove = async () => {
    const member = (suffix) => memberText(shownMember(suffix));
    const who = group ? loginText(group, ui.dashboard?.accounts || group, member) : acc.account?.memberSuffix ? member(acc.account.memberSuffix) : '';
    if (!confirm(t('删除 {what} 的本地数据？', { what: who ? `${acc.programName} ${who}` : acc.programName }))) return;
    await deleteAccounts((group || [acc]).map(({ accountKey }) => accountKey));
  };
  const off = partsOff(group || [acc]);
  const adjust = !line && canChooseSections(group || [acc]) ? [{ label: off ? t('调整显示内容 · 已关 {n} 项', { n: off }) : t('调整显示内容'), run: () => {
    startEdit(menuKey);
    document.querySelector(`.account[data-key="${CSS.escape(acc.accountKey)}"] input[data-section]:not(:disabled)`)?.focus();
  } }] : [];
  const another = line ? [] : [{ label: t('登录另一个账户'), run: () => startLogin(acc.program, false, null, true) }];
  menuItems.set(menuKey, [...adjust, ...another, { label: group ? t('删除这组卡') : t('删除这条记录'), cls: 'destructive', run: remove }]);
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
  if (!discoverEligible(account)) return null;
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
// hint: this card carries the one-time hint about choosing what it shows.
export function groupView(accounts, handle, { hint = false } = {}) {
  const [first] = accounts;
  const program = programById(first.program);
  const editing = ui.editing === `group@${first.accountKey}`;
  const figure = lineFigure(program, accounts);
  // A card gone from its list (chase.js markMissingChaseCards) is not in the total or its age.
  const shown = accounts.filter(listed);
  const total = figure && shown.map(figure.value).filter((v) => v != null).reduce((sum, v) => sum + v, null);
  const capturedAt = shown.map((account) => account.pointsCapturedAt ?? account.capturedAt).filter(Boolean).sort()[0];
  const name = program?.name || first.programName;
  // The group's own menu: choosing what the cards show, another sign-in, or deleting this one's cards.
  const actions = accountActions(first, name, { group: accounts });
  const totalBox = !figure ? null : program?.tracksPoints !== false
    ? balanceStat({ points: { balance: total }, capturedAt }, program, figure.label)
    : h('div', null, h('dt', null, figure.label, staleMark(capturedAt)), h('dd', null, figure.show(total)));
  return h('article', { class: `card account${editing ? ' editing' : ''}`, 'data-key': first.accountKey },
    h('div', { class: 'acc-head' }, handle, brandIcon(first.program, 28), h('span', { class: 'acc-title' }, name),
      refreshView(first.program, accounts.map((account) => account.capturedAt).filter(Boolean).sort().at(-1), accounts),
      editing ? doneButton() : actions.button),
    otherAccountView(accounts),
    statsGrid([totalBox]),
    h('ul', { class: 'group-cards', 'aria-label': t('{name} 卡片明细', { name }) }, accounts.map((account) => {
      const suffix = memberText(shownMember(account.account.memberSuffix));
      // The card's name as the site lists it ("Sapphire Preferred"), before its ending. With numbers
      // hidden the name alone (an ending says nothing then), unless the site showed none.
      const cardName = program?.cardName?.(account);
      const title = cardName ? h('span', { class: 'card-line-name' }, cardName) : null;
      const number = ui.masked && title ? null : suffix;
      const value = figure?.value(account);
      if (!listed(account)) {
        const since = localDateOf(account.chaseMissingSince);
        const tip = t('{since} 起 {name} 的卡片列表里没有这张卡（销卡或换了卡号）。上次读到 {last}，不计入合计，也不用再刷新。不需要了，点右边的「…」删除这条记录。',
          { since, name, last: value == null ? '—' : figure.show(value) });
        return h('li', { class: 'missing' },
          h('div', { class: 'card-line' }, title, number && h('span', { class: 'card-line-number' }, number),
            h('span', { class: 'card-line-figure info', 'data-tip': tip }, t('已不在列表')),
            editing ? null : accountActions(account, `${name} ${cardName ? `${cardName} ` : ''}${suffix}`, { line: true }).button));
      }
      // While the cards are edited every row is drawn, each with its switch (part()).
      const edit = editing ? { acc: account, program, line: cardName || suffix } : null;
      const drawn = (key) => editing || sectionShown(account, key);
      return h('li', null,
        h('div', { class: 'card-line' }, title, h('span', { class: 'card-line-number' }, number,
          staleMark(account.pointsCapturedAt ?? account.capturedAt)),
          figure && value != null ? h('span', { class: 'card-line-figure' }, figure.show(value)) : null),
        drawn('quarterly') ? part(edit, 'quarterly', quarterlyCardProgress(account) || discoverQuarterlyView(account) || boaRewardsView(account)) : null,
        drawn('chaseHotelCredit') ? part(edit, 'chaseHotelCredit', chaseHotelCreditView(account)) : null,
        sectionShown(account, 'amexCredits') ? amexCreditsView(account) : null);
    })),
    editing ? editNote() : hint ? sectionsHint() : null);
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
// the clipboard, which Chrome words as reading everything the user copies. Its icon says what it
// does, so it has no hover text; a hint says it worked.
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
    type: 'button', class: 'ghost icon-button copy-member', 'aria-label': label,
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
        delete button.dataset.tip;
        hideTip();
      }, COPIED_MS);
    },
  }, icon('copy'));
  return button;
}

// hint: this card carries the one-time hint about choosing what it shows.
export function accountView(acc, handle = null, { hint = false } = {}) {
  const program = programById(acc.program);
  const tracksAwards = program?.tracksAwards !== false;
  const actions = accountActions(acc);
  const sections = cardSections(acc, program);
  // Edit mode: every part drawn, each with its switch (part()).
  const edit = ui.editing === acc.accountKey && sections.length > 1
    ? { acc, program, shownCount: sections.filter((key) => sectionShown(acc, key)).length } : null;
  const drawn = (key) => Boolean(edit) || sectionShown(acc, key);
  const premier = drawn('progress') && acc.premierProgress;
  const progress = [
    premier ? premierProgressMetric(premier, acc.account?.tier, staleMark(premier.capturedAt ?? acc.capturedAt)) : null,
    drawn('progress') ? tierProgressMetric(acc, acc.tierProgress ? staleMark(acc.tierProgress.capturedAt ?? acc.capturedAt) : null) : null,
  ].filter(Boolean);
  // Tier progress turned off before any was read: its place, to turn it back on.
  if (edit && !progress.length && sections.includes('progress')) {
    progress.push(h('div', { class: 'wide' }, h('dt', null, t('会籍进度')), h('dd', { class: 'muted' }, t('待同步'))));
  }
  progress.forEach((el, i) => part(edit, 'progress', el, i === 0));
  // Marriott's Awards panel keeps listing certificates after they expire. One that expired lately
  // stays on the card, greyed and struck through with its date (sorted last), so the user sees
  // where it went; after EXPIRED_SHOWN_DAYS it is dropped.
  // A hotel credit's entry is said by its own row (chaseHotelCreditView).
  const shown = acc.awards.filter((a) => (a.daysLeft == null || a.daysLeft >= -EXPIRED_SHOWN_DAYS) && drawn(a.section) &&
    !(a.section === 'chaseHotelCredit' && sections.includes('chaseHotelCredit')));
  const current = shown.filter((a) => a.urgency !== 'expired');
  const awardsOn = sectionShown(acc, 'awards');
  // While the card is edited the list's own part has its check on its first row; with no row, a row
  // of its own says so. Editing folds nothing: the list stays as it is shown, so nothing moves when
  // editing starts, and a row fading shows just what turning its part off takes away. (Should the
  // list ever fold its far-off rows, editing keeps the fold as it is, and a part whose rows are all
  // folded keeps its check on the fold's row.)
  const rows = shown.map((a, i) => {
    const li = awardView(a, Boolean(edit) && !sectionShown(acc, a.section));
    return edit ? listRow(edit, a.section, li, a.section === 'awards' && shown.findIndex(({ section }) => section === 'awards') === i) : li;
  });
  if (edit && sections.includes('awards') && !shown.some(({ section }) => section === 'awards')) {
    rows.push(listRow(edit, 'awards', h('li', { class: `award${awardsOn ? '' : ' section-off'}` },
      h('span', { class: 'award-main muted' }, t('没有券'))), true));
  }
  const member = acc.account?.memberSuffix ? shownAccount(acc.accountKey, acc.account.memberSuffix) : null;
  return h('article', { class: `card account${edit ? ' editing' : ''}`, 'data-key': acc.accountKey },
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
      edit ? doneButton() : actions.button,
    ),
    otherAccountView([acc]),
    // A record without points is one whose balance the user does not track (United's miles).
    statsGrid([program?.tracksPoints !== false && acc.points && drawn('points') ? part(edit, 'points', balanceStat(acc, program)) : null,
      ...balanceStats(acc, edit)], ...progress),
    drawn('quarterly') ? part(edit, 'quarterly', quarterlyCardProgress(acc) || discoverQuarterlyView(acc) || boaRewardsView(acc)) : null,
    drawn('chaseHotelCredit') ? part(edit, 'chaseHotelCredit', chaseHotelCreditView(acc)) : null,
    drawn('amexCredits') ? part(edit, 'amexCredits', amexCreditsView(acc)) : null,
    // No awards: nothing to list, so nothing is said; the card just ends. Only an award list
    // never read, or one read long ago, gets a line, since an empty card can't tell those apart.
    awardsOn && tracksAwards && acc.awardsCapturedAt && staleMark(acc.awardsCapturedAt)
      ? h('p', { class: 'awards-head' }, current.length ? t('券列表') : t('没有券'), staleMark(acc.awardsCapturedAt))
      : null,
    rows.length
      ? h('ul', { class: 'awards' }, rows)
      : awardsOn && tracksAwards && !acc.awardsCapturedAt ? h('p', { class: 'muted small' }, t('还没读到券。')) : null,
    edit ? editNote() : hint ? sectionsHint() : null,
  );
}
