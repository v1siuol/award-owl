// The popup's status box for a one-click run, from the run's result or its live progress.
// Pure, so the wording can be tested without a popup.

import { canSyncProgram, programById } from './programs.js';

const pageName = (programId, page) =>
  programById(programId)?.pages.find((p) => p.page === page)?.label || (page === 'error' ? '出错' : page);

// One line per program, that program's page errors and warnings under it, and a sign-in
// button for each site that was skipped.
export function oneClickStatus(res, settings) {
  const allResults = res?.results || [];
  const results = settings ? allResults.filter((item) => canSyncProgram(settings, item.programId)) : allResults;
  if (allResults.length && !results.length) return null;
  const filtered = results.length < allResults.length;
  const ok = filtered ? results.some((item) => item.ok) : res?.ok;
  const details = [];
  const actions = [];
  let hilton;
  const changed = results.some((r) => r.changes?.length);
  let clean = true;
  for (const r of results) {
    const blocked = r.steps?.some((step) => step.reason === 'blocked-by-dialog');
    const changeCount = r.changes?.length ?? 0;
    const listed = !blocked && r.result !== 'timeout' && changeCount > 1;
    if (listed) {
      details.push({ text: r.programName, items: r.changes });
    } else {
      details.push(changeCount ? { text: r.text } : r.text);
    }
    if (!r.ok || r.result === 'timeout' || blocked) clean = false;
    if (r.action) actions.push(r.action);
    const extra = new Set();
    for (const step of r.steps || []) {
      if (step.reason === 'timeout' && step.detail) {
        extra.add(`${pageName(r.programId, step.page)}：${step.detail}`);
      } else if (step.reason === 'blocked-by-dialog' && step.error && !r.text?.includes(step.error)) {
        extra.add(`${pageName(r.programId, step.page)}：${step.error}`);
      } else if (!step.ok && step.error && !r.skipped && !['timeout', 'blocked-by-dialog'].includes(step.reason)) {
        extra.add(`${pageName(r.programId, step.page)}：${step.error}`);
      }
      for (const w of step.warnings || []) extra.add(w);
    }
    if (extra.size) clean = false;
    for (const e of extra) details.push(`　${e}`);
    if (r.programId === 'hilton') {
      hilton = { result: r.result, layout: listed ? 'list' : 'inline', changes: changeCount, extra: extra.size };
    }
  }
  const allSkipped = results.length > 0 && results.every((r) => r.skipped);
  const chaseNeedsAction = results.length === 1 && results[0].action?.type === 'chase-login';
  const timedOut = results.some((r) => r.result === 'timeout');
  let text = (filtered ? null : res?.message) || res?.error || '抓取失败。';
  const resumed = res?.resumedLogin && results.find((item) => item.programId === res.resumedProgramId);
  if (resumed?.ok) text = `${res.resumedLogin} 登录后已完成抓取`;
  else if (changed) text = '已更新';
  else if (timedOut) text = '抓取超时';
  else if (chaseNeedsAction) text = '继续读取 Chase 积分';
  else if (allSkipped) text = '都没登录，已跳过';
  else if (ok) text = clean ? '本次无变化' : '抓取完成';
  else if (results.length) text = '没抓到';
  return {
    kind: ok && clean ? 'ok' : ok || allSkipped ? 'warn' : 'error',
    text,
    details,
    actions,
    ...(hilton && { hilton, finishedAt: res.finishedAt }),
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
