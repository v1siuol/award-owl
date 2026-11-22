// Host permissions for the programs' sites, as the popup asks for them.

import { ui } from './ui.js';

export const autoEnabled = (s) => Boolean(s?.autoCapture || s?.autoRefreshDays > 0);
export const siteNames = (programs) => programs.map((program) => program.site).join(' 和 ');
export const programsWithoutPermission = (programs) =>
  programs.filter((program) => !ui.dashboard?.grantedPrograms?.includes(program.id));
// Of those, the ones the user took back: asked for only when they say so (重新授权), never as a
// side effect of another click, since Chrome would give them back without a prompt.
export const revokedPrograms = (programs) =>
  programsWithoutPermission(programs).filter((program) => ui.dashboard?.revokedPrograms?.includes(program.id));
const revokedIds = () => ui.dashboard?.revokedPrograms || [];
export const askablePrograms = (programs) =>
  programsWithoutPermission(programs).filter((program) => !revokedIds().includes(program.id));

// The result box for sites left unread because their permission was taken back.
export const revokedStatus = (programs) => ({
  kind: 'warn', text: `${programs.map((program) => program.name).join('、')} 的读取权限已收回`,
  actions: [{ type: 'regrant', label: '重新授权并抓取', programIds: programs.map((program) => program.id) }],
});

// chrome.permissions.request needs a fresh user click, so it is always the first await in a
// click handler. On some platforms the permission prompt closes the popup; anything that must
// happen regardless (saving settings) is sent to the background before the prompt opens.
export const requestHostPermission = (programs) =>
  chrome.permissions.request({ origins: programs.flatMap((program) => program.origins) });
