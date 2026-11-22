// What the popup shows of each program's awards, for the debug log: how many cards and award rows
// are on screen against what is stored, and how a run's line was laid out. Counts only.

import { PROGRAMS } from '../lib/programs.js';
import { send } from './ui.js';

const AWARD_PROGRAMS = PROGRAMS.filter((program) => program.tracksAwards !== false);
const lastReports = new Map(); // "event|program" -> what was last sent

function report(event, program, fields, revision) {
  // A render can be repeated by progress or appearance updates. Revisions stay in the popup.
  const key = `${event}|${program}`;
  const signature = JSON.stringify([revision, fields]);
  if (lastReports.get(key) === signature) return;
  lastReports.set(key, signature);
  send({ type: 'popupDiagnostic', event, fields: { ...fields, program } }).catch(() => {});
}

export function reportAwardsRender(root, dashboard, status) {
  for (const { id } of dashboard ? AWARD_PROGRAMS : []) {
    const accounts = dashboard.accounts.filter((account) => account.program === id);
    if (!accounts.length && !dashboard.settings.syncPrograms.includes(id) && !lastReports.has(`awards.view|${id}`)) continue;
    const awards = accounts.flatMap((account) => account.awards);
    report('awards.view', id, {
      cards: root.querySelectorAll(`.account[data-key^="${id}:"]`).length,
      stored: awards.length,
      shown: root.querySelectorAll(`.account[data-key^="${id}:"] .awards > .award`).length,
      expired: awards.filter((award) => award.daysLeft < 0).length,
      unread: accounts.filter((account) => !account.awardsCapturedAt).length,
      upcomingRows: root.querySelectorAll(`.expiry-summary-item[data-award-program="${id}"]`).length,
      next: Boolean(root.querySelector(`.expiry-summary .group-note[data-award-program="${id}"]`)),
    }, accounts.map(({ capturedAt }) => capturedAt));
  }
  for (const [id, fields] of Object.entries(status?.awards || {})) report('awards.status', id, fields, status.finishedAt);
}
