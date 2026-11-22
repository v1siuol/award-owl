// The top of the main page: the start card before any capture, the one-time offer of automatic
// refresh, or one status line with at most one action (see lib/next-step.js for the order).

import { AUTO_PROMPT_DAYS, nextStep } from '../../lib/next-step.js';
import { selectedPrograms } from '../../lib/programs.js';
import { grantPermission, oneClick, saveSettings } from '../actions.js';
import { group, h } from '../dom.js';
import { readPref, render, ui, writePref } from '../ui.js';
import { programSwitches } from './programs.js';

const act = (action) => {
  if (action.type === 'one-click') return oneClick();
  if (action.type === 'open') return chrome.tabs.create({ url: action.url });
  if (action.type === 'grant') return grantPermission(action.programs);
  return null;
};

// Before the first capture: choose sites, sign in to them, start.
function startView() {
  const chosen = selectedPrograms(ui.dashboard?.settings).length;
  const step = (n, text) => h('div', { class: 'list-row step' }, h('span', { class: 'step-no', 'aria-hidden': 'true' }, n), h('span', null, text));
  return group({ title: '开始使用', cls: 'start' },
    step('1', '选择要同步的网站'),
    programSwitches({ indent: true }),
    step('2', '在 Chrome 里登录这些网站'),
    h('div', { class: 'list-row step' },
      h('span', { class: 'step-no', 'aria-hidden': 'true' }, '3'),
      h('button', { class: 'primary', disabled: !chosen || ui.busy || ui.savingPrograms, onclick: oneClick }, '开始抓取')));
}

// After the first capture, once: keep the data fresh on its own?
function autoPromptView(step) {
  const done = () => {
    writePref('autoPromptDone', '1');
    render();
  };
  return h('section', { class: 'next-step prompt', 'aria-label': step.text },
    h('div', { class: 'prompt-text' }, h('p', { class: 'prompt-title' }, step.text), h('p', { class: 'muted small' }, step.detail)),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'link', onclick: done }, '不用了'),
      h('button', { type: 'button', class: 'secondary', onclick: async () => {
        if (await saveSettings({ autoRefreshDays: AUTO_PROMPT_DAYS })) done();
      } }, step.action.label)));
}

function statusLine(step) {
  const { action } = step;
  const button = action && h('button', { type: 'button', class: action.prominent ? 'primary' : 'link', disabled: ui.busy,
    onclick: () => act(action) }, action.label);
  return h('section', { class: `next-step ${step.kind}`, role: 'status' },
    h('div', { class: 'next-step-line' },
      h('span', { class: 'dot', 'aria-hidden': 'true' }),
      h('p', null, step.text),
      action && !action.prominent ? button : null),
    action?.prominent ? button : null);
}

export function nextStepView() {
  const step = nextStep({ dashboard: ui.dashboard, busy: ui.busy, autoPromptDone: readPref('autoPromptDone') === '1' });
  if (!step) return null;
  if (step.kind === 'onboarding') return startView();
  if (step.kind === 'auto-prompt') return autoPromptView(step);
  return statusLine(step);
}
