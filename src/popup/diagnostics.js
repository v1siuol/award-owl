// What the popup shows, for the debug log: of each program's awards, how many cards and award rows
// are on screen against what is stored, and how a run's line was laid out; and the top line's kind.
// Counts and codes only.

import { profileSlot } from '../lib/profiles.js';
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
  send({ type: 'popupDiagnostic', event, fields: program ? { ...fields, program } : fields }).catch(() => {});
}

// The top line, once per kind / sites / reason while the popup is open. Nothing is said for a popup
// that opens with no line; a line that goes away while it is open is logged as kind=none.
export function reportHint(step, dashboard) {
  if (!step && !lastReports.has('hint|')) return;
  const sites = (accounts) => [...new Set(accounts.map((account) => account.program))];
  report('hint', '', { kind: step?.kind ?? 'none', programs: step?.programs, reason: step?.reason,
    current: profileSlot(dashboard.profiles, dashboard.currentProfile), visible: sites(dashboard.accounts),
    captured: sites(dashboard.allAccounts ?? dashboard.accounts) });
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
