// What the top of the popup leads with: one state, and at most one action, picked by priority.
//   onboarding    no account captured yet: the three-step start
//   profile-empty the profile shown has no accounts yet, other profiles do: read this one's
//   no-programs   saved accounts exist, but all sites are disabled
//   permission    automatic refresh is on but a site's permission is missing
//   new-program   a site is switched on but was never captured (for any profile)
//   stale         some account's data is older than the stale period
//   stale-switch  ...and every such account's site is signed in as another account: switch first
//   notify-prompt after the first capture, once: does the user want reminder notifications?
//   auto-prompt   after the first capture, once: offer automatic refresh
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
import { refreshPaused } from './schedule.js';

export const AUTO_PROMPT_DAYS = 15;

const autoEnabled = (settings) => Boolean(settings?.autoCapture || settings?.autoRefreshDays > 0);

// "刚刚", "12 分钟前", "3 小时前", "2 天前".
export function agoText(iso, now) {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

// What a site's last run left, for its card's hover text (with a paused scheduled refresh, or where
// a run timed out). The card still shows when it was read. Signed out, the card's refresh icon
// signs in first (action); otherwise it reads the site again.
const ISSUES = {
  'login-needed': (p, a) => ({
    text: `上次抓取时没登录${refreshPaused(a) ? '。定时刷新已暂停，登录后自动恢复' : ''}`,
    action: { ...loginAction(p), label: '登录并抓取' },
  }),
  'blocked-by-dialog': () => ({ text: '上次被网页弹窗挡住了' }),
  timeout: (p, a) => {
    const page = a.lastTimeout?.detail && (p.pages.find(({ page: id }) => id === a.lastTimeout.page)?.label || a.lastTimeout.page);
    return { text: `上次抓取超时${page ? `（${page}：${a.lastTimeout.detail}）` : ''}` };
  },
};

// status: the site's refresh status (dashboard.auto[program.id]).
export function siteIssue(program, status) {
  const issue = program && ISSUES[status?.lastResult];
  return issue ? { result: status.lastResult, ...issue(program, status) } : null;
}

// A sign-in in words: "尾号 6789A", or for a Chase group "尾号 0075 等 3 张卡".
export const loginText = (login, accounts, member = memberText) =>
  `${member(namingAccount(login, accounts).account.memberSuffix)}${login.length > 1 ? ` 等 ${login.length} 张卡` : ''}`;

// A card's own issue. With one sign-in of the program stored it is the site's (siteIssue). With
// several (lib/signed-in.js) the site may be signed in as another of them: the card says whose,
// and its action, like a signed-out site's, signs in as this card's account (expect) and reads.
// login: the card's accounts (one, or a Chase group); accounts: every profile's (dashboard
// allAccounts); member: how a member ending is shown (the popup masks it); whose(other, login): how
// another profile's sign-in is named before its ending ("老婆的", lib/profiles.js whoseText).
export function accountIssue(program, status, login, accounts, member = memberText, whose = () => '') {
  const issue = siteIssue(program, status);
  if (!tellsAccountsApart(program, accounts)) return issue;
  // A Chase card gone from its list never comes back in a read: the wait expects one still listed.
  const expect = (login.find(listed) ?? login[0]).accountKey;
  const mine = login.length > 1 ? `有${loginText(login, accounts, member)}的账号` : loginText(login, accounts, member);
  if (issue) {
    return issue.action ? { ...issue, action: { ...issue.action, expect, detail: `打开 ${program.site}，登录${mine} 后会自动读取。` } } : issue;
  }
  const other = otherSignedIn(status, login, accounts);
  if (!other) return null;
  return {
    result: 'other-account', text: `网站当前登录的是${whose(other, login)}${loginText(other, accounts, member)}`,
    action: { ...loginAction(program, '切换账户并抓取'), label: '切换账户并抓取', expect, detail: `打开 ${program.site}，退出后登录${mine}，会自动读取。` },
  };
}

const named = (programs, verb) => (programs.length === 1 ? `${programs[0].name} ${verb}` : `${programs.length} 个网站${verb}`);

// dashboard: what the popup gets from the worker; autoPromptDone / notifyPromptDone: the user
// answered that offer.
// The sign-in a stored account is part of: its Chase group, or itself.
const loginOf = (acc, everyone) => loginsOf(programById(acc.program), everyone).find((login) =>
  login.some(({ accountKey }) => accountKey === acc.accountKey)) || [acc];

// dashboard: what the popup gets from the worker (accounts: the current profile's; allAccounts:
// every profile's); autoPromptDone / notifyPromptDone: the user answered that offer.
export function nextStep({ dashboard, busy = false, autoPromptDone = false, notifyPromptDone = false }) {
  if (busy || !dashboard) return null;
  const { accounts = [], settings, grantedPrograms = [], revokedPrograms = [] } = dashboard;
  const everyone = dashboard.allAccounts ?? accounts;
  if (!accounts.length && !dashboard.hasSavedAccounts) return { kind: dashboard.anySavedAccounts ? 'profile-empty' : 'onboarding' };
  const selected = selectedPrograms(settings);
  if (!selected.length) return { kind: 'no-programs', text: '没有已开启的项目', detail: '在「设置 › 网站」开启项目，已保存的记录会重新显示。' };

  // A site never captured (for any profile) is the next case: its "抓取" asks for the permission
  // itself. A profile need not have an account on every site: another profile's adds its sites
  // from its own "抓取账户".
  const captured = new Set(everyone.map((acc) => acc.program));
  // A permission the user took back is their choice: not asked for here.
  const ungranted = syncablePrograms(settings)
    .filter((p) => !grantedPrograms.includes(p.id) && !revokedPrograms.includes(p.id) && captured.has(p.id));
  if (autoEnabled(settings) && ungranted.length) {
    return { kind: 'permission', text: '自动刷新需要读取网站的权限', programs: ungranted.map((p) => p.id),
      action: { type: 'grant', label: '授权', programs: ungranted } };
  }

  const uncaptured = selected.filter((p) => !captured.has(p.id));
  if (uncaptured.length) {
    const programIds = uncaptured.map((program) => program.id);
    return { kind: 'new-program', text: named(uncaptured, '还没抓取'), programs: programIds,
      action: { type: 'one-click', label: '抓取', prominent: true, programIds } };
  }

  // Stale is either old (refreshAge ≥ the stale period) or never read: a site with awards whose
  // award page was never read (only its overview, on a visit), so refreshAge is null.
  const stale = accounts.filter((acc) => acc.stale);
  // Each one's site signed in as another stored account: a refresh would read that one. The card's
  // switch is the way, and the line offers the first.
  const switches = stale.map((acc) => {
    const program = programById(acc.program);
    const issue = accountIssue(program, dashboard.auto?.[acc.program], loginOf(acc, everyone), everyone);
    return issue?.result === 'other-account' ? issue : null;
  });
  if (stale.length && switches.every(Boolean)) {
    const names = [...new Set(stale.map((acc) => programById(acc.program)?.name || acc.programName))];
    const [one] = stale;
    const text = stale.length === 1
      ? (one.refreshAge == null ? `${names[0]} 还没读到券` : `${names[0]} ${one.refreshAge} 天没更新`)
      : `${names.length <= 2 ? names.join('、') : `${stale.length} 个账户`}需要刷新`;
    return { kind: 'stale-switch', text, detail: '网站当前登录的是别的账户。点按钮打开网站，退出后登录这个账户，会自动读取。',
      programs: [...new Set(stale.map((acc) => acc.program))], action: { ...switches[0].action, prominent: true } };
  }
  if (stale.length) {
    const unread = stale.filter((acc) => acc.refreshAge == null);
    const names = [...new Set(stale.map((acc) => programById(acc.program)?.name || acc.programName))];
    const who = names.length <= 2 ? `${names.join('、')} ` : `${stale.length} 个账户`; // "World of Hyatt 需要刷新"
    const reason = unread.length === stale.length ? 'no-awards' : unread.length ? 'mixed' : 'old';
    const [one] = stale;
    const text = reason === 'no-awards' ? `${who}还没读到券`
      : stale.length === 1 ? `${names[0]} ${one.refreshAge} 天没更新`
        : `${who}需要刷新`;
    const detail = reason === 'no-awards' ? `券页还没读成功，到期汇总里还不包括${stale.length === 1 ? '它' : '它们'}的券` : undefined;
    return { kind: 'stale', text, ...(detail && { detail }), reason, programs: [...new Set(stale.map((acc) => acc.program))],
      action: { type: 'one-click', label: '全部刷新', prominent: true } };
  }

  // Notifications turned off in settings are an answer too.
  if (!notifyPromptDone && settings?.notifications !== false) {
    return { kind: 'notify-prompt', text: '需要到期提醒通知吗？', detail: '券、积分快到期或数据该刷新时，用系统通知提醒你' };
  }

  // Refresh on visit is on by default, so the offer is about the scheduled refresh alone.
  if (!(settings?.autoRefreshDays > 0) && !autoPromptDone) {
    return { kind: 'auto-prompt', text: '要自动保持最新吗？', detail: `每 ${AUTO_PROMPT_DAYS} 天在后台刷新一次`,
      action: { type: 'enable-auto', label: '开启' } };
  }

  // All is well: nothing to say. Each card says when it was read, and whether the scheduled refresh
  // is on is a setting, not news.
  return null;
}
