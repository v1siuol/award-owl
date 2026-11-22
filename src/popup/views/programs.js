// A switch per program: which sites to sync. In the start card and in settings.

import { PROGRAMS, selectedPrograms } from '../../lib/programs.js';
import { setSyncProgram } from '../actions.js';
import { h } from '../dom.js';
import { ui } from '../ui.js';

export function programSwitches({ indent = false } = {}) {
  const programs = selectedPrograms(ui.dashboard?.settings);
  return h('fieldset', { class: `sync-programs${indent ? ' sub-list' : ''}`, disabled: !ui.dashboard || ui.busy || ui.savingPrograms },
    h('legend', { class: 'visually-hidden' }, '同步的网站'),
    PROGRAMS.map((program) => h('label', { class: 'list-row check' },
      h('span', null, program.name),
      h('input', {
        id: `sync-${program.id}`, type: 'checkbox', role: 'switch', checked: programs.includes(program),
        onchange: (event) => setSyncProgram(program.id, event.target.checked),
      }),
    )));
}
