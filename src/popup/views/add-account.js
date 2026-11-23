// 「添加账户」 under the cards: each site that is switched on, with the accounts stored for it and a
// sign-in to another one (login-wait.js `another`). The user signs in to whichever account they
// choose; once read it is added on its own (a member number AwardOwl has not seen is a new card),
// and an account already stored is refreshed. Nothing here removes an account: its card's menu does.

import { CHASE } from '../../lib/chase.js';
import { liveWait } from '../../lib/login-wait.js';
import { memberText } from '../../lib/mask.js';
import { loginText } from '../../lib/next-step.js';
import { syncablePrograms } from '../../lib/programs.js';
import { loginsOf } from '../../lib/signed-in.js';
import { startLogin } from '../actions.js';
import { group, h } from '../dom.js';
import { render, shownMember, ui } from '../ui.js';
import { brandIcon } from './brand.js';

// A sign-in for another account of the program, still waiting.
function waitingForAnother(programId) {
  if (programId === CHASE.id) {
    const wait = ui.chaseLogin;
    return Boolean(wait?.another && wait.status === 'waiting' && wait.expiresAt > Date.now());
  }
  const wait = ui.loginWaits?.[programId];
  return Boolean(wait?.another && liveWait(wait));
}

// What is stored for the program, in words: its one sign-in ("尾号 6789A", a Chase group
// "尾号 0075 等 3 张卡"), how many, or that it has none yet.
function storedText(program, accounts) {
  const mine = accounts.filter((acc) => acc.program === program.id);
  if (!mine.length) return '还没有账户';
  const logins = loginsOf(program, accounts);
  if (logins.length > 1) return `${logins.length} 个账户`;
  return logins.length ? loginText(logins[0], accounts, (suffix) => memberText(shownMember(suffix))) : '已抓取';
}

export function addAccountView() {
  const { accounts = [], hasSavedAccounts } = ui.dashboard || {};
  // Before the first capture the start card says what to do.
  if (!hasSavedAccounts || ui.page !== 'main') return null;
  if (!ui.addingAccount) {
    return h('div', { class: 'add-account-open' },
      h('button', { type: 'button', class: 'link', disabled: ui.busy, onclick: () => {
        ui.addingAccount = true;
        render();
        document.querySelector('.add-account')?.scrollIntoView({ block: 'nearest' });
      } }, '＋ 添加账户'));
  }
  const programs = syncablePrograms(ui.dashboard?.settings);
  const rows = programs.map((program) => {
    const has = accounts.some((acc) => acc.program === program.id);
    const state = waitingForAnother(program.id)
      ? h('span', { class: 'muted small' }, '等待登录…')
      : h('button', { type: 'button', class: 'link', disabled: ui.busy, onclick: () => startLogin(program.id, false, null, true) },
        has ? '登录另一个' : '登录');
    return h('div', { class: 'list-row' },
      h('span', { class: 'site-name' }, brandIcon(program.id, 24),
        h('span', { class: 'site-label' }, program.name, h('span', { class: 'muted small' }, storedText(program, accounts)))),
      state);
  });
  const done = h('button', { type: 'button', class: 'link', onclick: () => {
    ui.addingAccount = false;
    render();
  } }, '完成');
  return group({
    cls: 'add-account',
    head: h('div', { class: 'group-head' }, h('h2', { class: 'group-title' }, '添加账户'), done),
    note: programs.length
      ? '点「登录另一个」会打开网站：退出当前登录的账户，再登录要添加的账户，读完自动加到这里。登录已有的账户就是刷新它。'
      : '先在「设置 › 网站」开启要同步的网站。',
  }, rows);
}
