// Profiles (lib/profiles.js): the switch above the cards, the list of sites to sign in to for one
// profile ("抓取老婆的账户"), and the settings group that adds, renames and deletes them.

import { liveWait } from '../../lib/login-wait.js';
import { memberText } from '../../lib/mask.js';
import { MAX_PROFILE_NAME, whoseText } from '../../lib/profiles.js';
import { syncablePrograms } from '../../lib/programs.js';
import { CHASE } from '../../lib/chase.js';
import { addProfile, captureProfile, deleteProfile, renameProfile, startLogin, switchProfile } from '../actions.js';
import { group, h } from '../dom.js';
import { render, shownMember, ui } from '../ui.js';
import { brandIcon } from './brand.js';

const profilesOf = () => ui.dashboard?.profiles || [];
const nameOf = (id) => profilesOf().find((profile) => profile.id === id)?.name ?? '';

// "老婆的" before another profile's member ending, so a line says whose account it means.
export function whoseKey(key) {
  const owner = (ui.dashboard?.allAccounts || []).find((acc) => acc.accountKey === key)?.profile;
  return owner && owner !== ui.dashboard?.currentProfile ? whoseText(profilesOf(), owner) : '';
}

// Above the cards, with two profiles or more: which one the popup shows. Another profile's tab
// carries a dot when something there needs a look (orange: expiring soon; grey: out of date).
export function profileTabs() {
  const { currentProfile, profileStats = {} } = ui.dashboard || {};
  const profiles = profilesOf();
  if (profiles.length < 2) return null;
  return h('nav', { class: 'profile-tabs', 'aria-label': '切换 profile' },
    h('div', { class: 'segmented', role: 'group' }, profiles.map(({ id, name }) => {
      const stats = profileStats[id] || {};
      const note = [stats.expiringSoon ? `${stats.expiringSoon} 项快到期` : null, stats.stale ? `${stats.stale} 个账户需要刷新` : null]
        .filter(Boolean).join(' · ');
      const mark = id !== currentProfile && note;
      return h('button', {
        type: 'button', 'aria-pressed': String(id === currentProfile), disabled: ui.busy, onclick: () => switchProfile(id),
        'data-tip': mark ? note : null, 'aria-label': mark ? `${name}：${note}` : name,
      }, name, mark ? h('span', { class: `profile-dot${stats.expiringSoon ? ' soon' : ''}`, 'aria-hidden': 'true' }) : null);
    })));
}

// One profile's sites to sign in to, on the main page: shown for a profile without accounts, or
// after "抓取账户" in settings. Each site's button opens it and waits for this profile's account
// (login-wait.js): the user signs out of whoever is signed in there, then in as this profile's.
export function profileCaptureView() {
  const { currentProfile, accounts = [], hasSavedAccounts } = ui.dashboard || {};
  const empty = profilesOf().length > 1 && !accounts.length && !hasSavedAccounts && ui.dashboard?.anySavedAccounts;
  if (!empty && (ui.captureFor == null || ui.captureFor !== currentProfile)) return null;
  const name = nameOf(currentProfile);
  const programs = syncablePrograms(ui.dashboard?.settings);
  const waitFor = (programId) => {
    const wait = programId === CHASE.id ? ui.chaseLogin : ui.loginWaits?.[programId];
    return wait?.profile === currentProfile && (programId === CHASE.id ? wait.status === 'waiting' && wait.expiresAt > Date.now() : liveWait(wait));
  };
  const rows = programs.map((program) => {
    const mine = accounts.filter((acc) => acc.program === program.id);
    const suffix = mine.find((acc) => acc.account?.memberSuffix)?.account.memberSuffix;
    const state = mine.length
      ? h('span', { class: 'muted small' }, suffix ? memberText(shownMember(suffix)) : '已抓取')
      : waitFor(program.id)
        ? h('span', { class: 'muted small' }, '等待登录…')
        : h('button', { type: 'button', class: 'link', disabled: ui.busy, onclick: () => startLogin(program.id, false, null, currentProfile) }, '登录并抓取');
    return h('div', { class: 'list-row' }, h('span', { class: 'site-name' }, brandIcon(program.id, 24), program.name), state);
  });
  const done = !empty && h('button', { type: 'button', class: 'link', onclick: () => {
    ui.captureFor = null;
    render();
  } }, '完成');
  return group({
    cls: 'profile-capture',
    head: h('div', { class: 'group-head' }, h('h2', { class: 'group-title' }, `抓取「${name}」的账户`), done || null),
    note: programs.length
      ? `点「登录并抓取」会打开网站：退出当前登录的账户，再登录${name}的账户，读完自动记到这里。没有账户的网站不用管。`
      : '先在「设置 › 网站」开启要同步的网站。',
  }, rows);
}

// Settings: the profiles, each with "抓取账户", 改名 and 删除 (not the last one), and a row to add one.
export function profileSettings(notice) {
  const { profileStats = {}, currentProfile } = ui.dashboard || {};
  const profiles = profilesOf();
  const rows = profiles.map(({ id, name }) => {
    if (ui.renamingProfile === id) return renameRow(id, name);
    const count = profileStats[id]?.accounts ?? 0;
    const current = profiles.length > 1 && id === currentProfile;
    // With two profiles or more, the current one is marked and another's name switches to it.
    const label = profiles.length > 1 && !current
      ? h('button', { type: 'button', class: 'profile-switch', disabled: ui.busy, onclick: () => switchProfile(id) }, name)
      : name;
    return h('div', { class: `list-row profile-row${current ? ' current' : ''}` },
      h('span', { class: 'profile-name' }, label, h('span', { class: 'muted small' }, count ? ` · ${count} 个账户` : ' · 还没有账户'),
        current ? h('span', { class: 'badge profile-current' }, '当前') : null),
      h('span', { class: 'row' },
        h('button', { type: 'button', class: 'link', disabled: ui.busy, onclick: () => captureProfile(id) }, '抓取账户'),
        h('button', { type: 'button', class: 'link quiet', onclick: () => {
          ui.renamingProfile = id;
          render();
          document.querySelector('.profile-rename input')?.select();
        } }, '改名'),
        profiles.length > 1
          ? h('button', { type: 'button', class: 'link quiet', disabled: ui.busy, onclick: () => deleteProfile(id, 'profiles') }, '删除')
          : null));
  });
  const input = h('input', { type: 'text', maxlength: MAX_PROFILE_NAME, placeholder: '名字，比如：老婆', 'aria-label': '新 profile 的名字' });
  const add = async () => {
    if (await addProfile(input.value, 'profiles')) input.value = '';
  };
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    add();
  });
  return group({
    title: 'Profile',
    note: notice,
  }, rows, h('div', { class: 'list-row field profile-add' }, input,
    h('button', { type: 'button', class: 'link', disabled: ui.busy, onclick: add }, '添加')));
}

function renameRow(id, name) {
  const input = h('input', { type: 'text', value: name, maxlength: MAX_PROFILE_NAME, 'aria-label': `「${name}」的新名字` });
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    ui.renamingProfile = null;
    const value = input.value.trim();
    if (save && value && value !== name) await renameProfile(id, value, 'profiles');
    else render();
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
  return h('div', { class: 'list-row field profile-rename' }, input,
    h('button', { type: 'button', class: 'link', onmousedown: (event) => event.preventDefault(), onclick: () => finish(true) }, '保存'));
}
