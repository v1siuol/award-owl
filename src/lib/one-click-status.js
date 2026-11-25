// The popup's status box for a one-click run, from the run's result or its live progress.
// Pure, so the wording can be tested without a popup.

import { canSyncProgram, programById } from './programs.js';
import { FRESH_READ_MS } from './schedule.js';

const FRESH_WITHIN = `${FRESH_READ_MS / 3_600_000} 小时内`;

const pageName = (programId, page) =>
  programById(programId)?.pages.find((p) => p.page === page)?.label || (page === 'error' ? '出错' : page);

// A site's short name for a button: "hyatt.com", "chase.com".
export const shortSite = (program) => program.site.split('.').slice(-2).join('.');

// One line per program (its name in bold, then what happened), that program's page errors and
// warnings under it. Sites skipped because they were signed out share one line, and one row of
// buttons, one per site, to go and sign in. Sites a run of every site passed over, read in full a
// moment ago (fresh), share one line too.
// details: strings (plain lines) or { name, text } / { name, items, open } (the name in bold).
// A program with several changes is one line, its changes folded under it: sites read one after
// another (signing in to each) would otherwise make the box longer with every one. Unfolded
// (`open`): the site just read after a sign-in, or the only one with changes.
export function oneClickStatus(res, settings) {
  const allResults = res?.results || [];
  const shown = settings ? allResults.filter((item) => canSyncProgram(settings, item.programId)) : allResults;
  if (allResults.length && !shown.length) return null;
  const fresh = shown.filter((item) => item.fresh);
  const freshLine = fresh.length ? [{ name: `${FRESH_WITHIN}读全过`, text: `${fresh.map((r) => r.programName).join('、')}，这次没再读` }] : [];
  if (fresh.length && fresh.length === shown.length) {
    return { kind: 'ok', text: fresh.length === 1 ? `${fresh[0].programName} ${FRESH_WITHIN}读全过` : `都在 ${FRESH_WITHIN}读全过`,
      details: [...freshLine, '要重读某个网站，点它卡片上的刷新。'], actions: [] };
  }
  const results = shown.filter((item) => !item.fresh);
  const filtered = results.length < allResults.length;
  const ok = filtered ? results.some((item) => item.ok) : res?.ok;
  const details = [];
  const actions = [];
  const signIns = []; // [{ program, action }]: skipped, signed out
  const awards = {}; // per program that tracks awards: how its line was shown, for the debug log
  const changed = results.some((r) => r.changes?.length);
  let clean = true;
  for (const r of results) {
    const program = programById(r.programId);
    const blocked = r.steps?.some((step) => step.reason === 'blocked-by-dialog');
    const changeCount = r.changes?.length ?? 0;
    const listed = !blocked && r.result !== 'timeout' && changeCount > 1;
    const signIn = r.skipped && r.action && program;
    if (signIn) signIns.push({ program, action: r.action });
    else if (listed) details.push({ name: r.programName, items: r.changes });
    else {
      const prefix = `${r.programName}：`;
      details.push(r.text?.startsWith(prefix) ? { name: r.programName, text: r.text.slice(prefix.length) } : r.text);
    }
    if (!r.ok || r.result === 'timeout' || blocked) clean = false;
    if (r.action && !signIn) actions.push(r.action);
    const extra = new Set();
    for (const step of r.steps || []) {
      // A timeout says where the run stopped only in the debug log (its `timeout` line): the line
      // "抓取超时" is all the user can act on.
      if (step.reason === 'blocked-by-dialog' && step.error && !r.text?.includes(step.error)) {
        extra.add(`${pageName(r.programId, step.page)}：${step.error}`);
      } else if (!step.ok && step.error && !r.skipped && !['timeout', 'blocked-by-dialog'].includes(step.reason) &&
        // A first page that failed is already the program's line ("抓取失败：…"): not said twice.
        !r.text?.includes(step.error)) {
        extra.add(`${pageName(r.programId, step.page)}：${step.error}`);
      }
      for (const w of step.warnings || []) extra.add(w);
    }
    if (extra.size) clean = false;
    for (const e of extra) details.push(`　${e}`);
    if (program?.tracksAwards !== false) {
      awards[r.programId] = { result: r.result, layout: listed ? 'list' : 'inline', changes: changeCount, extra: extra.size };
    }
  }
  const lists = details.filter((detail) => detail?.items);
  const latest = res?.latestProgramId ?? res?.resumedProgramId;
  const resumedName = latest && results.find((r) => r.programId === latest)?.programName;
  for (const list of lists) list.open = lists.length === 1 || list.name === resumedName;
  details.push(...freshLine);
  if (signIns.length) {
    details.push({ name: '没登录', text: signIns.map(({ program }) => program.name).join('、') });
    signIns.forEach(({ program, action }, i) => actions.push({
      ...action, label: shortSite(program),
      detail: i === 0 ? '点网站去登录，登录后会自动读取：' : undefined,
    }));
  }
  const skipped = results.filter((r) => r.skipped);
  const allSkipped = skipped.length > 0 && skipped.length === results.length;
  const chaseNeedsAction = results.length === 1 && results[0].action?.type === 'chase-login';
  const timedOut = results.some((r) => r.result === 'timeout');
  let text = (filtered ? null : res?.message) || res?.error || '抓取失败。';
  const resumed = res?.resumedLogin && results.find((item) => item.programId === res.resumedProgramId);
  if (resumed?.ok) text = `${res.resumedLogin} 登录后已完成抓取`;
  else if (changed) text = res?.background ? '后台刚更新了' : '已更新';
  else if (res?.background) text = '后台读取完成';
  else if (timedOut) text = '抓取超时';
  else if (chaseNeedsAction) text = '继续读取 Chase 积分';
  else if (allSkipped) text = results.length === 1 ? `已跳过 ${results[0].programName}` : `本次跳过 ${results.length} 个网站`;
  else if (ok) text = clean ? '本次无变化' : '抓取完成';
  else if (results.length === 1 && results[0].steps?.[0]?.reason === 'page-redirect') text = `${results[0].programName} 页面跳转，未完成同步`;
  else if (results.length) text = '没抓到';
  if (skipped.length && !allSkipped) {
    text += skipped.length === 1 ? `，已跳过 ${skipped[0].programName}` : `，已跳过 ${skipped.length} 个网站`;
  }
  return {
    kind: ok && clean ? 'ok' : ok || allSkipped ? 'warn' : 'error',
    text,
    details,
    actions,
    ...(Object.keys(awards).length && { awards, finishedAt: res.finishedAt }),
  };
}

export function progressStatus(progress) {
  return {
    kind: progress.warn ? 'warn' : 'ok',
    text: `抓取中（${progress.done}/${progress.total} 个网站已完成）`,
    details: progress.details,
    progress: progress.done / progress.total,
  };
}
