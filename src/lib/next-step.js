// What the top of the popup leads with: one state, and at most one action, picked by priority.
//   onboarding    no account captured yet: the three-step start
//   no-programs   saved accounts exist, but all sites are disabled
//   permission    automatic refresh is on but a site's permission is missing
//   new-program   a site is switched on but was never captured
//   stale         some account's data is older than the stale period
//   notify-prompt after the first capture, once: does the user want reminder notifications?
//   auto-prompt   after the first capture, once: offer automatic refresh
// A site that needs signing in again, was blocked by a dialog or timed out is not here: its card
// says so, with the action for that site alone (siteIssue), so one site never holds up the line.
// All is well: no state (null), each card says when it was read. While a run is going the result
// box shows its progress, so there is no state either.
// Pure: no chrome.* here.

import { loginAction } from './login-wait.js';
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

const named = (programs, verb) => (programs.length === 1 ? `${programs[0].name} ${verb}` : `${programs.length} 个网站${verb}`);

// dashboard: what the popup gets from the worker; autoPromptDone / notifyPromptDone: the user
// answered that offer.
export function nextStep({ dashboard, busy = false, autoPromptDone = false, notifyPromptDone = false }) {
  if (busy || !dashboard) return null;
  const { accounts = [], settings, grantedPrograms = [], revokedPrograms = [] } = dashboard;
  if (!accounts.length && !dashboard.hasSavedAccounts) return { kind: 'onboarding' };
  const selected = selectedPrograms(settings);
  if (!selected.length) return { kind: 'no-programs', text: '没有已开启的项目', detail: '在「设置 › 网站」开启项目，已保存的记录会重新显示。' };

  // A site never captured is the next case: its "抓取" asks for the permission itself.
  const captured = new Set(accounts.map((acc) => acc.program));
  // A permission the user took back is their choice: not asked for here.
  const ungranted = syncablePrograms(settings)
    .filter((p) => !grantedPrograms.includes(p.id) && !revokedPrograms.includes(p.id) && captured.has(p.id));
  if (autoEnabled(settings) && ungranted.length) {
    return { kind: 'permission', text: '自动刷新需要读取网站的权限', programs: ungranted.map((p) => p.id),
      action: { type: 'grant', label: '授权', programs: ungranted } };
  }

  const uncaptured = selected.filter((p) => !captured.has(p.id));
  if (uncaptured.length) {
    return { kind: 'new-program', text: named(uncaptured, '还没抓取'), programs: uncaptured.map((p) => p.id),
      action: { type: 'one-click', label: '抓取', prominent: true } };
  }

  // Stale is either old (refreshAge ≥ the stale period) or never read: a site with awards whose
  // award page was never read (only its overview, on a visit), so refreshAge is null.
  const stale = accounts.filter((acc) => acc.stale);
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
