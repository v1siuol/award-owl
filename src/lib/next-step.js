// What the top of the popup leads with: one state, and at most one action, picked by priority.
//   onboarding    no account captured yet: the three-step start
//   no-programs   saved accounts exist, but all sites are disabled
//   permission    refresh on visit is on but a site's permission is missing
//   new-program   a site is switched on but was never captured
//   stale         some account's data is older than the stale period
//   stale-switch  ...and every such account's site is signed in as another account: switch first
//   notify-prompt after the first capture, once: does the user want reminder notifications?
// A site that needs signing in again, was blocked by a dialog or timed out is not here: its card
// says so, with the action for that site alone (siteIssue), so one site never holds up the line.
// All is well: no state (null), each card says when it was read. While a run is going the result
// box shows its progress, so there is no state either.
// Pure: no chrome.* here.

import { listed } from './chase.js';
import { loginAction } from './login-wait.js';
import { memberText } from './mask.js';
import { loginsOf, namingAccount, otherSignedIn, tellsAccountsApart } from './signed-in.js';
import { programById, selectedPrograms, syncablePrograms } from './programs.js';
import { listText, t } from './i18n.js';

// "刚刚", "12 分钟前", "3 小时前", "2 天前".
export function agoText(iso, now) {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return t('刚刚');
  if (minutes < 60) return t('{n} 分钟前', { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('{n} 小时前', { n: hours });
  return t('{n} 天前', { n: Math.floor(hours / 24) });
}

// What a site's last run left, for its card's hover text (signed out, or where a run timed out). The card still shows when it was read. Signed out, the card's refresh icon
// signs in first (action); otherwise it reads the site again.
const ISSUES = {
  'login-needed': (p) => ({
    text: t('上次抓取时没登录'),
    action: { ...loginAction(p), label: t('登录并抓取') },
  }),
  'blocked-by-dialog': () => ({ text: t('上次被网页弹窗挡住了') }),
  // Where it stopped is in the debug log, not here.
  timeout: () => ({ text: t('上次抓取超时') }),
};

// status: the site's refresh status (dashboard.auto[program.id]).
export function siteIssue(program, status) {
  const issue = program && ISSUES[status?.lastResult];
  return issue ? { result: status.lastResult, ...issue(program, status) } : null;
}

// A sign-in in words: "尾号 6789A", or for a Chase group "尾号 0075 等 3 张卡".
export const loginText = (login, accounts, member = memberText) =>
  (login.length > 1 ? t('{member} 等 {n} 张卡', { member: member(namingAccount(login, accounts).account.memberSuffix), n: login.length })
    : member(namingAccount(login, accounts).account.memberSuffix));

// A card's own issue. With one sign-in of the program stored it is the site's (siteIssue). With
// several (lib/signed-in.js) the site may be signed in as another of them: the card says whose,
// and its action, like a signed-out site's, signs in as this card's account (expect) and reads.
// login: the card's accounts (one, or a Chase group); accounts: every stored account; member: how a
// member ending is shown (the popup masks it).
export function accountIssue(program, status, login, accounts, member = memberText) {
  const issue = siteIssue(program, status);
  if (!tellsAccountsApart(program, accounts)) return issue;
  // A Chase card gone from its list never comes back in a read: the wait expects one still listed.
  const expect = (login.find(listed) ?? login[0]).accountKey;
  const mine = login.length > 1 ? t('有{cards}的账号', { cards: loginText(login, accounts, member) }) : loginText(login, accounts, member);
  if (issue) {
    return issue.action ? { ...issue, action: { ...issue.action, expect, detail: t('打开 {site}，登录{who} 后会自动读取。', { site: program.site, who: mine }) } } : issue;
  }
  const other = otherSignedIn(status, login, accounts);
  if (!other) return null;
  return {
    result: 'other-account', text: t('网站当前登录的是{who}', { who: loginText(other, accounts, member) }),
    action: { ...loginAction(program, t('切换账户并抓取')), label: t('切换账户并抓取'), expect, detail: t('打开 {site}，退出后登录{who}，会自动读取。', { site: program.site, who: mine }) },
  };
}

const named = (programs) => (programs.length === 1 ? t('{name} 还没抓取', { name: programs[0].name }) : t('{n} 个网站还没抓取', { n: programs.length }));

// The sign-in a stored account is part of: its Chase group, or itself.
const loginOf = (acc, everyone) => loginsOf(programById(acc.program), everyone).find((login) =>
  login.some(({ accountKey }) => accountKey === acc.accountKey)) || [acc];

// dashboard: what the popup gets from the worker; notifyPromptDone: the user answered that offer.
export function nextStep({ dashboard, busy = false, notifyPromptDone = false }) {
  if (busy || !dashboard) return null;
  const { accounts = [], settings, grantedPrograms = [], revokedPrograms = [] } = dashboard;
  if (!accounts.length && !dashboard.hasSavedAccounts) return { kind: 'onboarding' };
  const selected = selectedPrograms(settings);
  if (!selected.length) return { kind: 'no-programs', text: t('没有已开启的项目'), detail: t('在「设置 › 网站」开启项目，已保存的记录会重新显示。') };

  // A site never captured is the next case: its "抓取" asks for the permission itself.
  const captured = new Set(accounts.map((acc) => acc.program));
  // A permission the user took back is their choice: not asked for here. Nor is one for a site a
  // visit never reads (programs.js refreshOnVisit): its refresh icon asks for it.
  const ungranted = syncablePrograms(settings).filter((p) => p.refreshOnVisit !== false
    && !grantedPrograms.includes(p.id) && !revokedPrograms.includes(p.id) && captured.has(p.id));
  if (settings?.autoCapture && ungranted.length) {
    return { kind: 'permission', text: t('自动刷新需要读取网站的权限'), programs: ungranted.map((p) => p.id),
      action: { type: 'grant', label: t('授权'), programs: ungranted } };
  }

  const uncaptured = selected.filter((p) => !captured.has(p.id));
  if (uncaptured.length) {
    const programIds = uncaptured.map((program) => program.id);
    // A site whose last run found it signed out would only be skipped again: its way is to sign in.
    const signedOut = uncaptured.filter((p) => dashboard.auto?.[p.id]?.lastResult === 'login-needed');
    const ready = uncaptured.filter((p) => !signedOut.includes(p));
    if (!ready.length) {
      const [first] = signedOut;
      return { kind: 'new-program', text: named(uncaptured), programs: programIds,
        detail: signedOut.length === 1 ? t('上次抓取时没登录。打开 {site}，登录后会自动读取。', { site: first.site })
          : t('上次抓取时都没登录。先打开 {site}，登录后会自动读取。', { site: first.site }),
        action: { ...loginAction(first), label: t('登录并抓取'), prominent: true } };
    }
    return { kind: 'new-program', text: named(uncaptured), programs: programIds,
      ...(signedOut.length && { detail: t('{names} 上次抓取时没登录，先登录它再抓取。', { names: listText(signedOut.map((p) => p.name)) }) }),
      action: { type: 'one-click', label: t('抓取'), prominent: true, programIds: ready.map((p) => p.id) } };
  }

  // Stale is either old (refreshAge ≥ the stale period) or never read: a site with awards whose
  // award page was never read (only its overview, on a visit), so refreshAge is null.
  const stale = accounts.filter((acc) => acc.stale);
  // Each one's site signed in as another stored account: a refresh would read that one. The card's
  // switch is the way, and the line offers the first.
  const switches = stale.map((acc) => {
    const program = programById(acc.program);
    const issue = accountIssue(program, dashboard.auto?.[acc.program], loginOf(acc, accounts), accounts);
    return issue?.result === 'other-account' ? issue : null;
  });
  if (stale.length && switches.every(Boolean)) {
    const names = [...new Set(stale.map((acc) => programById(acc.program)?.name || acc.programName))];
    const [one] = stale;
    const text = stale.length === 1
      ? (one.refreshAge == null ? t('{who} 还没读到券', { who: names[0] }) : t('{name} {n} 天没更新', { name: names[0], n: one.refreshAge }))
      : names.length <= 2 ? t('{who} 需要刷新', { who: listText(names) }) : t('{n} 个账户需要刷新', { n: stale.length });
    return { kind: 'stale-switch', text, detail: t('网站当前登录的是别的账户。点按钮打开网站，退出后登录这个账户，会自动读取。'),
      programs: [...new Set(stale.map((acc) => acc.program))], action: { ...switches[0].action, prominent: true } };
  }
  if (stale.length) {
    const unread = stale.filter((acc) => acc.refreshAge == null);
    const names = [...new Set(stale.map((acc) => programById(acc.program)?.name || acc.programName))];
    const few = names.length <= 2; // "World of Hyatt 需要刷新", or "3 个账户需要刷新"
    const reason = unread.length === stale.length ? 'no-awards' : unread.length ? 'mixed' : 'old';
    const [one] = stale;
    const text = reason === 'no-awards'
      ? (few ? t('{who} 还没读到券', { who: listText(names) }) : t('{n} 个账户还没读到券', { n: stale.length }))
      : stale.length === 1 ? t('{name} {n} 天没更新', { name: names[0], n: one.refreshAge })
        : few ? t('{who} 需要刷新', { who: listText(names) }) : t('{n} 个账户需要刷新', { n: stale.length });
    const detail = reason === 'no-awards'
      ? (stale.length === 1 ? t('券页还没读成功，到期汇总里还不包括它的券') : t('券页还没读成功，到期汇总里还不包括它们的券')) : undefined;
    // Only the sites it names: the popup's own button is the one that reads them all.
    const programs = [...new Set(stale.map((acc) => acc.program))];
    return { kind: 'stale', text, ...(detail && { detail }), reason, programs,
      action: { type: 'one-click', label: t('刷新'), prominent: true, programIds: programs } };
  }

  // Notifications turned off in settings are an answer too.
  if (!notifyPromptDone && settings?.notifications !== false) {
    return { kind: 'notify-prompt', text: t('需要到期提醒通知吗？'), detail: t('券、积分快到期或数据该刷新时，用系统通知提醒你') };
  }

  // All is well: nothing to say. Each card says when it was read.
  return null;
}
