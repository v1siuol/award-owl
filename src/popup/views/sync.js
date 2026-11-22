// The sync card: which programs to sync, each program's trackers, and the one-click button.

import { oneClickStatus } from '../../lib/one-click-status.js';
import { PROGRAMS, activeTrackers, selectedPrograms, syncablePrograms } from '../../lib/programs.js';
import { h } from '../dom.js';
import { programsWithoutPermission, requestHostPermission, siteNames } from '../permissions.js';
import { render, send, showError, ui } from '../ui.js';

async function oneClick() {
  const programs = syncablePrograms(ui.dashboard?.settings);
  if (!programs.length || ui.busy || ui.savingPrograms) return;
  ui.busy = true;
  render();
  try {
    const missing = programsWithoutPermission(programs);
    if (missing.length) {
      // Arm the run before the prompt, which can close the popup.
      send({ type: 'armOneClick', programIds: programs.map((program) => program.id) });
      if (!(await requestHostPermission(missing))) {
        await send({ type: 'disarmOneClick' });
        ui.status = { kind: 'error', text: `请授予读取 ${siteNames(missing)} 的权限再抓取。` };
        return;
      }
    }
    ui.status = { kind: 'ok', text: '抓取中…', details: ['正在打开后台标签页'], progress: 0 };
    render();
    const res = await send({ type: 'oneClick' });
    if (res?.dashboard) ui.dashboard = res.dashboard;
    ui.status = oneClickStatus(res);
  } catch (err) {
    showError(err);
  } finally {
    ui.busy = false;
    render();
  }
}

// Saves a settings change in the background, then puts focus back on the control.
async function saveChoice(msg, { focusId, clearStatus, failure }) {
  ui.savingPrograms = true;
  render();
  try {
    const res = await send(msg);
    if (!res?.ok) throw new Error(res?.error || failure);
    ui.dashboard = res.dashboard;
    if (clearStatus()) ui.status = null; // asked after the save: a run may have started meanwhile
  } catch (err) {
    showError(err);
  } finally {
    ui.savingPrograms = false;
    render();
    document.getElementById(focusId)?.focus();
  }
}

const setSyncProgram = (programId, enabled) =>
  saveChoice({ type: 'setSyncProgram', programId, enabled }, { focusId: `sync-${programId}`, clearStatus: () => !ui.busy, failure: '无法保存同步项目。' });
const setTracker = (program, trackerId, enabled) =>
  saveChoice({ type: 'setTracker', programId: program.id, trackerId, enabled },
    { focusId: `track-${program.id}-${trackerId}`, clearStatus: () => true, failure: '无法更新追踪项。' });

// A program's switchable parts (program.trackers), folded behind a "manage" link.
function trackingView(program, disabled) {
  const { title, items } = program.trackers;
  const active = activeTrackers(program, ui.dashboard?.settings);
  const open = ui.openTrackers === program.id;
  const toggleId = `manage-${program.id}-tracking`;
  return h('div', { class: 'tracking-options' },
    h('div', { class: 'tracking-toolbar' },
      h('button', { class: 'link', 'aria-expanded': String(open), id: toggleId, onclick: () => {
        ui.openTrackers = open ? null : program.id;
        render();
        document.getElementById(toggleId)?.focus();
      } }, title),
      h('span', { class: 'muted small' }, `已追踪 ${active.length} 项`)),
    open ? h('ul', { class: 'tracking-list' }, items.map(({ id, label }) => {
      const enabled = active.includes(id);
      const action = enabled ? '移除' : '添加';
      return h('li', null, h('span', null, label),
        h('button', { id: `track-${program.id}-${id}`, class: enabled ? 'link' : 'link tracking-add',
          'aria-label': `${action} ${label}`, disabled, onclick: () => setTracker(program, id, !enabled) }, action));
    })) : null,
  );
}

export function syncView() {
  const programs = selectedPrograms(ui.dashboard?.settings);
  const syncable = syncablePrograms(ui.dashboard?.settings);
  const blocked = !ui.dashboard || ui.busy || ui.savingPrograms;
  return h('section', { class: 'card tab' },
    h('p', { class: 'tab-title' }, '抓取积分、里程和券'),
    h('fieldset', { class: 'sync-programs', disabled: blocked },
      h('legend', null, '同步项目'),
      h('div', { class: 'row' }, PROGRAMS.map((program) => h('label', { class: 'check' },
        h('input', {
          id: `sync-${program.id}`, type: 'checkbox', checked: programs.includes(program),
          onchange: (event) => setSyncProgram(program.id, event.target.checked),
        }),
        program.name,
      ))),
    ),
    programs.filter((program) => program.trackers).map((program) => trackingView(program, blocked)),
    h('div', { class: 'row' },
      h('button', { class: 'primary', disabled: blocked || !syncable.length, onclick: oneClick }, ui.busy ? '抓取中…' : '一键抓取'),
    ),
  );
}
