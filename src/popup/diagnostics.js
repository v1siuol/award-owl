import { send } from './ui.js';

const lastReports = new Map();

function report(event, fields, revision) {
  // A render can be repeated by progress or appearance updates. Revisions stay in the popup.
  const signature = JSON.stringify([revision, fields]);
  if (lastReports.get(event) === signature) return;
  lastReports.set(event, signature);
  send({ type: 'popupDiagnostic', event, fields }).catch(() => {});
}

export function reportHiltonRender(root, dashboard, status) {
  if (dashboard) {
    const accounts = dashboard.accounts.filter((account) => account.program === 'hilton');
    if (accounts.length || dashboard.settings.syncPrograms.includes('hilton') || lastReports.has('awards.view')) {
      const cards = root.querySelectorAll('.account[data-key^="hilton:"]');
      const awards = accounts.flatMap((account) => account.awards);
      report('awards.view', {
        cards: cards.length,
        stored: awards.length,
        shown: root.querySelectorAll('.account[data-key^="hilton:"] .awards > .award').length,
        expired: awards.filter((award) => award.daysLeft < 0).length,
        unread: accounts.filter((account) => !account.awardsCapturedAt).length,
        upcomingRows: root.querySelectorAll('.expiry-summary-item[data-award-program="hilton"]').length,
        next: Boolean(root.querySelector('.expiry-summary .group-note[data-award-program="hilton"]')),
      }, accounts.map(({ capturedAt }) => capturedAt));
    }
  }
  if (status?.hilton) report('awards.status', status.hilton, status.finishedAt);
}
