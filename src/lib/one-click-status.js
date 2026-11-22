// The popup's status box for a one-click run, from the run's result or its live progress.
// Pure, so the wording can be tested without a popup.

import { programById } from './programs.js';

const pageName = (programId, page) =>
  programById(programId)?.pages.find((p) => p.page === page)?.label || (page === 'error' ? '出错' : page);

// One line per program, that program's page errors and warnings under it, and a sign-in
// button for each site that was skipped.
export function oneClickStatus(res) {
  const details = [];
  const actions = [];
  const changed = res?.results?.some((r) => r.changes?.length);
  let clean = true;
  for (const r of res?.results || []) {
    const blocked = r.steps?.some((step) => step.reason === 'blocked-by-dialog');
    if (!blocked && r.result !== 'timeout' && r.changes?.length > 1) {
      details.push({ text: r.programName, items: r.changes });
    } else {
      details.push(r.changes?.length ? { text: r.text } : r.text);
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
  }
  const allSkipped = res?.results?.length && res.results.every((r) => r.skipped);
  const timedOut = res?.results?.some((r) => r.result === 'timeout');
  let text = res?.message || res?.error || '抓取失败。';
  if (changed) text = '已更新';
  else if (timedOut) text = '抓取超时';
  else if (allSkipped) text = '都没登录，已跳过';
  else if (res?.ok) text = clean ? '本次无变化' : '抓取完成';
  else if (res?.results?.length) text = '没抓到';
  return {
    kind: res?.ok && clean ? 'ok' : res?.ok || allSkipped ? 'warn' : 'error',
    text,
    details,
    actions,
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
