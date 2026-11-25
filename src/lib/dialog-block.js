// What to do when a site's own dialog covers a control readPage needs: keep what was read,
// keep the stored value for the blocked part, and tell the user. readPage never closes it.

import { listText, t } from './i18n.js';

export const DIALOG_BLOCKED_LABELS = Object.freeze({
  awards: '券或额度列表',
  'points-balance': '积分余额',
  activity: '账户活动',
  'tier-progress': '会籍进度',
});

export const dialogBlockMessage = (fields) =>
  t('网页弹窗挡住了{what}的读取。已有的数据已保留。', { what: listText(fields.map((field) => t(DIALOG_BLOCKED_LABELS[field]))) });

// The fields readPage reported as blocked that the parse did not manage to fill anyway.
// A failed parse keeps every known field; a page off the account pages or a sign-in page keeps none.
export function blockedFields(pageBlocked, parsed, onAccountPage) {
  if (!onAccountPage || parsed.reason === 'login-needed') return [];
  return (pageBlocked || []).filter((field) => {
    if (!parsed.ok) return Boolean(DIALOG_BLOCKED_LABELS[field]);
    if (field === 'points-balance') return parsed.record.points?.balance == null;
    if (field === 'activity') return !parsed.record.points?.lastActivity;
    if (field === 'tier-progress') return !parsed.record.tierProgress;
    return field === 'awards';
  });
}

// A blocked panel or pagination control can leave a real but incomplete list in the DOM.
// Drop the list so the stored one stays, and only update fields read independently of it.
export function withoutBlockedAwards(record, blocked) {
  if (!blocked.includes('awards')) return record;
  return {
    ...record,
    sourcePage: record.sourcePage === 'awards' ? 'overview' : record.sourcePage,
    awards: [],
    noAwards: false,
  };
}

export function stepSummary(page, res) {
  const blocked = res.blocked || [];
  return {
    page,
    ok: Boolean(res.ok),
    reason: blocked.length ? 'blocked-by-dialog' : res.reason || null,
    error: blocked.length ? dialogBlockMessage(blocked) : res.error || null,
    ...(blocked.length && { blocked }),
    warnings: res.record?.warnings || [],
  };
}

// Another source filled `field` (e.g. Marriott's balance from an open tab): it is no longer blocked.
export function unblockStep(step, field) {
  if (!step.blocked?.includes(field)) return step;
  const blocked = step.blocked.filter((f) => f !== field);
  return {
    ...step,
    blocked: blocked.length ? blocked : undefined,
    reason: blocked.length ? 'blocked-by-dialog' : null,
    error: blocked.length ? dialogBlockMessage(blocked) : null,
  };
}
