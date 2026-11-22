// Host permissions for the programs' sites, as the popup asks for them.

import { ui } from './ui.js';

export const autoEnabled = (s) => Boolean(s?.autoCapture || s?.autoRefreshDays > 0);
export const siteNames = (programs) => programs.map((program) => program.site).join(' 和 ');
export const programsWithoutPermission = (programs) =>
  programs.filter((program) => !ui.dashboard?.grantedPrograms?.includes(program.id));

// chrome.permissions.request needs a fresh user click, so it is always the first await in a
// click handler. On some platforms the permission prompt closes the popup; anything that must
// happen regardless (saving settings) is sent to the background before the prompt opens.
export const requestHostPermission = (programs) =>
  chrome.permissions.request({ origins: programs.flatMap((program) => program.origins) });
