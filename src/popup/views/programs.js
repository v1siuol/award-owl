// A switch per program: which sites to sync. In the start card and in settings.

import { PROGRAMS, selectedPrograms } from '../../lib/programs.js';
import { setAllPrograms, setSyncProgram } from '../actions.js';
import { h } from '../dom.js';
import { ui } from '../ui.js';
import { brandIcon } from './brand.js';
import { t } from '../../lib/i18n.js';

export function programSwitches({ indent = false, scope = null } = {}) {
  const programs = selectedPrograms(ui.dashboard?.settings);
  // Not disabled while a change is saved: a dimmed list for that fraction of a second only flickers.
  return h('fieldset', { class: `sync-programs${indent ? ' sub-list' : ''}`, disabled: !ui.dashboard || ui.busy, 'aria-busy': String(ui.savingPrograms) },
    h('legend', { class: 'visually-hidden' }, t('显示和同步的网站')),
    // Turning sites on one by one takes a click each: one row does all of them, or none.
    h('div', { class: 'list-row select-all' },
      h('span', { class: 'muted small' }, t('已选 {n} / {total} 个网站', { n: programs.length, total: PROGRAMS.length })),
      h('button', { type: 'button', class: 'link', onclick: () => setAllPrograms(programs.length < PROGRAMS.length, scope) },
        programs.length < PROGRAMS.length ? t('全选') : t('全不选'))),
    PROGRAMS.map((program) => h('label', { class: 'list-row check' },
      h('span', { class: 'site-name' }, brandIcon(program.id, 24), program.name),
      h('input', {
        id: `sync-${program.id}`, type: 'checkbox', role: 'switch', checked: programs.includes(program),
        onchange: (event) => setSyncProgram(program.id, event.target.checked, scope),
      }),
    )));
}
