// What a capture and a refresh run mean: the decisions the service worker acts on.
// Pure: no chrome.* here, so every branch can be tested with plain objects.

import { captureChangeDetails } from './capture-changes.js';
import { CHASE, CHASE_LOGIN_ACTION } from './chase.js';
import { loginAction } from './login-wait.js';
import { memberText } from './mask.js';
import { blockedFields, stepSummary, unblockStep, withoutBlockedAwards } from './dialog-block.js';

export const CAPTURE_TIMEOUT_ERROR = '抓取超时（1 分钟）。';

export function syncDisabled(program) {
  return { ok: false, reason: 'not-selected', error: `请先选择同步 ${program.name}。` };
}

// What readPage returned and the parse, turned into the record to save or the reason not to.
// readOnly: a balance-only read of a tab the user has open (it must match expectedMember).
// partial: lists a passive read left unexpanded; like a blocked one, an incomplete award list never
// replaces the stored one, but it is not the site's fault, so nothing is reported.
export function capturedRecord({ program, read, parsed, source, readOnly = false, expectedMember = null }) {
  const partial = (read.partial || []).filter((field) => field === 'awards');
  const diagnostics = {
    ...parsed.diagnostics,
    ready: read.ready, opened: read.opened, expandClicks: read.expandClicks, lazyLoaded: read.lazyLoaded, waitedMs: read.waitedMs,
    dataAfterMs: read.dataAfterMs ?? null, ...(read.checks && { checks: read.checks }), ...(read.anchors && { anchors: read.anchors }),
  };
  const onAccountPage = program.pages.some(({ matches }) => matches(read.url));
  const blocked = blockedFields(read.blocked, parsed, onAccountPage);
  if (!parsed.ok) {
    const error = onAccountPage ? parsed.error : '这个页面上没有积分和券的信息。点插件右上角的刷新图标，插件会自己去账户页面读。';
    return { ...parsed, error, blocked, reason: onAccountPage ? parsed.reason || 'no-data' : 'not-account-page', diagnostics };
  }
  let record = withoutBlockedAwards({ ...parsed.record, captureSource: source }, [...blocked, ...partial]);
  if (readOnly) {
    const member = record.account.memberSuffix;
    if (record.points.balance == null || !member || (expectedMember && member !== expectedMember)) {
      return { ok: false, reason: 'no-balance' };
    }
    record = { ...record, sourcePage: 'other', awards: [] };
  }
  // Never replace a saved award list with an empty one from a page that had not finished rendering.
  if (record.sourcePage === 'awards' && !record.awards.length && !read.ready) {
    return { ok: false, reason: 'no-data', error: '券列表还没加载出来，等页面加载完再试。', diagnostics };
  }
  if (!onAccountPage) return { ok: false, reason: 'not-account-page', error: '不在账户页面。' };
  return { ok: true, record, blocked, diagnostics, ...(partial.length && { partial }) };
}

// What a parsed record holds, as codes for the debug log: a page whose parse lost one of these
// (the site changed what the parser looks for) shows it missing next to the earlier runs.
export function recordFound(record) {
  if (!record) return [];
  return [
    record.account?.memberSuffix && 'member', record.account?.tier && 'tier', record.points?.balance != null && 'balance',
    record.points?.expiresAt && 'expiry', record.points?.lastActivity && 'activity',
    (record.tierProgress || record.premierProgress || record.discoverQuarterly || record.boaSpending || record.amexCredits?.length) && 'progress', record.sourcePage === 'awards' && 'awards',
    Object.keys(record.credits || {}).length > 0 && 'credits', record.chaseCardName && 'cardName',
  ].filter(Boolean);
}

// Whether this page of the program shows its award list, so that a read of it decides the stored
// list (a single-page program shows it on that page).
export function listsAwards(program, url) {
  if (program.tracksAwards === false) return false;
  return program.pages.length === 1 || program.pages.find(({ matches }) => matches(url))?.page === 'awards';
}

// The debug log's account of what a read of such a page did to the stored award list: replaced it
// (with a current list, or a confirmed empty one) or kept it (a site dialog was in the way, a
// passive read saw only part of it, or the list was not complete).
export function awardsApplied({ program, source, outcome, incoming, saved }) {
  const { record, blocked = [], partial = [] } = outcome;
  const replaced = record.sourcePage === 'awards';
  const keepReason = blocked.includes('awards') ? 'blocked-by-dialog' : partial.includes('awards') ? 'partial' : 'incomplete';
  return {
    program: program.id, source, action: replaced ? 'replace' : 'keep',
    reason: replaced ? (record.awards.length ? 'current-list' : 'confirmed-empty') : keepReason,
    incoming, before: saved.before?.awards?.length ?? 0, after: saved.after.awards.length,
  };
}

// A sign-in page by its address: "/member/sign-in", "/signIn.mi", "/guest/login/",
// "/united-mileageplus-signin" (the path only; a query can mention anything).
export function isSignInUrl(url) {
  let path;
  try {
    path = new URL(url).pathname;
  } catch {
    return false;
  }
  return /(?:^|[/_.-])(?:sign-?in|log-?in)(?:[/_.-]|$)/i.test(path);
}

// A tab a run opened that is on its way to a sign-in page: the run need not wait for that page to
// finish loading to know the site wants a sign-in. (A tab on a host AwardOwl may not see, whose
// address Chrome hides, may only be passing through, as on a single sign-on hop: that one is
// waited for.)
export const leftForSignIn = (tab) => isSignInUrl(tab.pendingUrl || tab.url);

// The tab did not end up on the page a run opened. Either the site sent it back to an account
// page because there is nothing to show (a note, and the run goes on), or it wants a sign-in.
export function offPageStep(page, program, loadedUrl) {
  if (page.returnsToAccount && program.isAccountPage(loadedUrl)) {
    return { step: { page: page.page, ok: true, warnings: [page.returnsToAccount] }, stop: false };
  }
  const signIn = isSignInUrl(loadedUrl);
  const error = signIn ? '新开的后台页面要求重新登录。' : '新开的后台页面跳转到了其他页面，请检查登录状态。';
  // For the debug log: what kind of page it went to (a hidden address: a host AwardOwl may not see).
  const landed = signIn ? 'sign-in' : !loadedUrl ? 'hidden' : program.isSiteUrl?.(loadedUrl) ? 'same-site' : 'other-site';
  if (program.id === 'discover' && page.page === 'quarterly' && landed === 'same-site') {
    return { step: { page: page.page, ok: false, reason: 'page-redirect', error: '未能读取 Discover 季度返现页，请打开奖励页后重试。', landed }, stop: true };
  }
  // BoA sends a card's Rewards address it can't show back to the accounts overview, signed in.
  if (program.id === 'boa' && page.page === 'rewards' && landed === 'same-site') {
    return { step: { page: page.page, ok: false, reason: 'page-redirect', error: 'BofA 没有打开这张卡的 Rewards 页，转回了账户总览。', landed }, stop: true };
  }
  if (program.id === 'bilt' && !signIn) {
    const error = page.page === 'profile'
      ? '未能打开 Bilt 个人信息页核对会员号，本次未同步。'
      : `未能打开 Bilt 的 ${page.label} 页面。`;
    return { step: { page: page.page, ok: false, reason: 'page-redirect', error, landed }, stop: true };
  }
  return { step: { page: page.page, ok: false, reason: 'login-needed', error, landed }, stop: true };
}

// The points balance came from an account tab the user had open (program.openTabBalance).
export function withOpenTabBalance(steps, currentPage, backup, program) {
  const { note, replacesWarning } = program.openTabBalance;
  const [first, ...rest] = steps;
  const backupStep = { ...stepSummary(currentPage, backup), warnings: [] };
  if (!first) return [backupStep];
  if (first.ok) {
    const warnings = [...first.warnings.filter((warning) => warning !== replacesWarning), note];
    return [unblockStep({ ...first, warnings }, 'points-balance'), ...rest];
  }
  return [backupStep, { ...first, error: `${first.error} ${note}` }, ...rest];
}

// --- Diagnostics ----------------------------------------------------------------------------
// A run moves through phases per page: opening the tab, waiting for it to load, reading it
// (readPage, which has its own stages), saving. Each step keeps how long those took, and a
// timeout keeps where it stopped, so a slow site can be told apart from a page that never loads.

const PHASES = {
  opening: '打开页面', loading: '等标签页加载完成', reading: '读取页面', saving: '保存数据', 'open-tab': '从已打开的页面补读积分',
};
const READ_STAGES = {
  ready: '等账户数据出现', settle: '等页面稳定', balance: '补读积分余额', open: '点开面板', expand: '展开列表',
  lazy: '触发懒加载', html: '取页面内容', done: '已读完',
};
const seconds = (ms) => `${Math.max(0, Math.round(ms / 1000))} 秒`;

// How long a finished page took: tab load, the read, and when the account data showed up in it.
export function stepTiming({ loadMs = null, readMs = null }, diagnostics) {
  return { loadMs, readMs, dataAfterMs: diagnostics?.dataAfterMs ?? null, waitedMs: diagnostics?.waitedMs ?? null, ready: diagnostics?.ready ?? null };
}

// Where a run stopped when its time ran out, in words:
// "等标签页加载完成时超时（这一步用了 48 秒，标签页还在加载）".
// diag: { phase, phaseMs, tabStatus?, read? } where read is readPage's progress ({ stage, startedAt, stageAt, dataAt, signedOut }).
export function timeoutDetail({ phase, phaseMs, tabStatus, read }) {
  const notes = [];
  if (phaseMs != null) notes.push(`这一步用了 ${seconds(phaseMs)}`);
  if (phase === 'loading' && tabStatus === 'loading') notes.push('标签页还在加载');
  if (phase === 'reading') {
    if (!read) notes.push('读取脚本没有开始运行');
    else {
      notes.push(`停在「${READ_STAGES[read.stage] || read.stage}」`);
      if (read.signedOut) notes.push('页面出现了登录框');
      else if (read.dataAt != null) notes.push(`账户数据在读取开始后 ${seconds(read.dataAt - read.startedAt)}出现`);
      else if (read.stage === 'ready') notes.push('账户数据还没出现');
      if (tabStatus === 'loading') notes.push('标签页还在加载');
    }
  }
  const where = `${PHASES[phase] || '准备'}时超时`;
  return notes.length ? `${where}（${notes.join('，')}）` : where;
}

export function timeoutStep(page, diag) {
  return { page, ok: false, reason: 'timeout', error: CAPTURE_TIMEOUT_ERROR, detail: timeoutDetail(diag), diagnostics: diag };
}

// One word for a run, and the step a site dialog blocked, if any.
export function runResult(steps, timedOut) {
  const [first] = steps;
  const blocker = steps.find(({ reason }) => reason === 'blocked-by-dialog') || null;
  let result = 'failed';
  if (timedOut) result = 'timeout';
  else if (blocker) result = 'blocked-by-dialog';
  else if (first?.ok) result = steps.every((step) => step.ok) ? 'ok' : 'partial';
  else if (first?.reason === 'login-needed' || first?.reason === 'no-data') result = 'login-needed';
  return { result, blocker };
}

// Change lines for every account a run updated; with several accounts each line names its member.
export function runChanges(updates, today, settings) {
  let added = 0;
  let removed = 0;
  const changes = [...updates.values()].flatMap((saved) => {
    const diff = captureChangeDetails(saved, today, settings);
    added += diff.added;
    removed += diff.removed;
    const lines = diff.changes;
    const member = saved.after.account?.memberSuffix;
    return updates.size > 1 && member ? lines.map((line) => `${memberText(member)} ${line}`) : lines;
  });
  return { changes, added, removed };
}

// One line per program for the popup and the notification. A signed-out site is skipped,
// not an error, and comes with a sign-in link.
export function programSummary(program, res) {
  const { changes, result, steps } = res;
  const base = { programId: program.id, programName: program.name, result, steps, changes };
  const blocker = steps.find(({ reason }) => reason === 'blocked-by-dialog');
  const first = steps[0];
  if (program.id === CHASE.id && (result === 'login-needed' || first?.reason === 'balance-unavailable')) {
    return { ...base, ok: false, skipped: true, text: 'Chase 尚未显示可用积分。在官网登录后会自动继续。', action: CHASE_LOGIN_ACTION };
  }
  if (program.id === CHASE.id && first?.reason === 'card-list-incomplete') {
    return { ...base, ok: false, text: first.error, action: { label: '打开 Chase 账户列表', url: CHASE.selectorUrl } };
  }
  const login = loginAction(program, `登录 ${program.site}`);
  if (result === 'login-needed') {
    return {
      ...base,
      ok: false,
      skipped: true,
      text: `${program.name}：没登录，已跳过。登录 ${program.site} 后再点刷新。`,
      action: login,
    };
  }
  if (blocker) {
    const summary = [result === 'timeout' && CAPTURE_TIMEOUT_ERROR, blocker.error, ...changes].filter(Boolean).join(' · ');
    return { ...base, ok: Boolean(first?.ok), text: `${program.name}：${summary}`,
      action: { label: `打开 ${program.name} 账户页`, url: program.pages.find(({ page }) => page === blocker.page)?.url || program.openUrl } };
  }
  if (result === 'timeout') {
    return { ...base, ok: Boolean(first?.ok), text: `${program.name}：${CAPTURE_TIMEOUT_ERROR}${changes.join(' · ')}` };
  }
  if (!first?.ok) {
    return { ...base, ok: false, text: `${program.name}：抓取失败${first?.error ? `：${first.error}` : '。'}` };
  }
  const needsLogin = steps.some((step) => step.reason === 'login-needed');
  return { ...base, ok: true, ...(needsLogin && { action: login }), text: `${program.name}：${changes.join(' · ') || '本次无变化'}` };
}

// The one-click notification title, shown when no popup is open to show the result.
export function oneClickTitle(results) {
  if (results.some((r) => r.changes.length)) return 'AwardOwl：已更新';
  if (results.some((r) => r.result === 'timeout')) return 'AwardOwl：抓取超时';
  return results.some((r) => r.ok) ? 'AwardOwl：抓取完成' : 'AwardOwl：没抓到';
}
