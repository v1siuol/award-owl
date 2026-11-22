// What the top of the popup leads with: one state, and at most one action, picked by priority.
//   onboarding    no account captured yet: the three-step start
//   no-programs   saved accounts exist, but all sites are disabled
//   attention     a site needs signing in again, a dialog blocked it, or its last run timed out
//   permission    automatic refresh is on but a site's permission is missing
//   new-program   a site is switched on but was never captured
//   stale         some account's data is older than the stale period
//   notify-prompt after the first capture, once: does the user want reminder notifications?
//   auto-prompt   after the first capture, once: offer automatic refresh
//   fresh         all is well: when the data was last read (one-click is the header's button)
// While a run is going the result box shows its progress, so there is no state (null).
// Pure: no chrome.* here.

import { loginAction } from './login-wait.js';
import { shortSite } from './one-click-status.js';
import { programById, selectedPrograms, syncablePrograms } from './programs.js';

export const AUTO_PROMPT_DAYS = 7;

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

// Problems a site's last run left, worst first: [result, what it says, the action for one site].
// Several sites with the same problem are counted in the line and named under it; the button is
// for the first, and says which.
const ATTENTION = [
  ['login-needed', '需要重新登录', (p, a, many) => (many ? loginAction(p, `先登录 ${shortSite(p)}`) : loginAction(p))],
  ['blocked-by-dialog', '有网页弹窗挡住了', (p, a, many) => ({
    type: 'open', label: many ? `打开 ${p.name} 账户页` : '打开账户页',
    url: p.pages.find(({ page }) => page === a.lastBlockedPage)?.url || p.openUrl,
  })],
  ['timeout', '上次抓取超时', () => ({ type: 'one-click', label: '重试' })],
];

const named = (programs, verb) => (programs.length === 1 ? `${programs[0].name} ${verb}` : `${programs.length} 个网站${verb}`);

// dashboard: what the popup gets from the worker; autoPromptDone / notifyPromptDone: the user
// answered that offer.
export function nextStep({ dashboard, busy = false, autoPromptDone = false, notifyPromptDone = false, now = Date.now() }) {
  if (busy || !dashboard) return null;
  const { accounts = [], settings, auto = {}, grantedPrograms = [] } = dashboard;
  if (!accounts.length && !dashboard.hasSavedAccounts) return { kind: 'onboarding' };
  const selected = selectedPrograms(settings);
  if (!selected.length) return { kind: 'no-programs', text: '没有已开启的项目', detail: '在「设置 › 网站」开启项目，已保存的记录会重新显示。' };

  for (const [result, problem, action] of ATTENTION) {
    const hit = selected.filter((p) => auto[p.id]?.lastResult === result);
    if (!hit.length) continue;
    const [first] = hit;
    const many = hit.length > 1;
    const step = { kind: 'attention', text: many ? `${hit.length} 个网站${problem}` : `${first.name} ${problem}`,
      action: action(first, auto[first.id], many) };
    // Chase's own button explains itself; for several sites the list says which they are.
    return many ? { ...step, detail: hit.map((p) => p.name).join('、') } : step;
  }

  // A site never captured is the next case: its "抓取" asks for the permission itself.
  const captured = new Set(accounts.map((acc) => acc.program));
  const ungranted = syncablePrograms(settings).filter((p) => !grantedPrograms.includes(p.id) && captured.has(p.id));
  if (autoEnabled(settings) && ungranted.length) {
    return { kind: 'permission', text: '自动刷新需要读取网站的权限', action: { type: 'grant', label: '授权', programs: ungranted } };
  }

  const uncaptured = selected.filter((p) => !captured.has(p.id));
  if (uncaptured.length) {
    return { kind: 'new-program', text: named(uncaptured, '还没抓取'), action: { type: 'one-click', label: '抓取', prominent: true } };
  }

  const stale = accounts.filter((acc) => acc.stale);
  if (stale.length) {
    const [one] = stale;
    const text = stale.length === 1 && one.refreshAge != null
      ? `${programById(one.program)?.name || one.programName} ${one.refreshAge} 天没更新`
      : `${stale.length} 个账户的数据较旧`;
    return { kind: 'stale', text, action: { type: 'one-click', label: '一键抓取', prominent: true } };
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

  // When the data was last read: the latest successful run of a selected site, else the latest capture.
  const times = [...selected.map((p) => auto[p.id]?.lastSuccessAt), ...accounts.map((acc) => acc.capturedAt)].filter(Boolean);
  const last = times.sort().at(-1);
  const ago = last ? agoText(last, now) : null;
  const updated = ago ? `${ago}更新过` : null;
  // Refresh on visit is the default; only the scheduled refresh is worth a mention.
  const text = settings?.autoRefreshDays > 0 ? `定时刷新已开启${updated ? `，${updated}` : ''}` : updated || '还没有更新时间';
  // One-click itself is the header's button.
  return { kind: 'fresh', text };
}
