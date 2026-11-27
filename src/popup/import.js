// Restoring a backup (lib/backup.js), in a tab of its own: a file chooser opened from the popup
// closes the popup. Pick the file, see what restoring it would do, then restore.

import { localDateOf } from '../lib/dates.js';
import { savedLanguagePref, t } from '../lib/i18n.js';
import { h } from './dom.js';
import { applyLanguage, applyTheme, savedTheme, send, writePref } from './ui.js';

// Far more than years of history: a bigger file is not a backup.
const MAX_BYTES = 50 * 1024 * 1024;

const app = document.getElementById('app');
const page = { text: null, preview: null, error: null, done: null, busy: false };

const note = (text, kind = null) => h('p', { class: `group-note${kind ? ` notice ${kind}` : ''}` }, text);

async function pick(event) {
  const file = event.target.files?.[0];
  Object.assign(page, { text: null, preview: null, error: null, done: null });
  if (!file) return draw();
  if (file.size > MAX_BYTES) {
    page.error = t('文件太大，不像是 AwardOwl 的备份。');
    return draw();
  }
  page.text = await file.text();
  const res = await send({ type: 'importData', text: page.text, preview: true }).catch((err) => ({ ok: false, error: err.message }));
  if (res?.ok && res.mode) page.preview = res;
  else page.error = res?.error || t('没能读取这个文件。');
  draw();
}

async function restore() {
  page.busy = true;
  draw();
  const res = await send({ type: 'importData', text: page.text }).catch((err) => ({ ok: false, error: err.message }));
  page.busy = false;
  if (!res?.ok || !res.mode) {
    page.error = res?.error || t('没能恢复。');
    return draw();
  }
  // Into an empty browser the popup's own preferences come back too.
  if (res.popup) {
    writePref('accountOrder', JSON.stringify(res.popup.accountOrder));
    if (res.popup.theme) {
      writePref('theme', res.popup.theme);
      applyTheme(res.popup.theme);
    }
  }
  if (res.language) applyLanguage(res.language);
  Object.assign(page, { preview: null, done: res });
  draw();
}

function previewText({ mode, accounts, localAccounts, exportedAt }) {
  const from = exportedAt ? t('文件里有 {n} 个账户，{date} 导出。', { n: accounts, date: localDateOf(exportedAt) })
    : t('文件里有 {n} 个账户。', { n: accounts });
  return mode === 'replace'
    ? [from, t('这个浏览器里还没有数据：会原样恢复，包括设置和卡片顺序。')]
    : [from, t('这个浏览器里已有 {n} 个账户：同一个账户保留较新的那次读取，历史合在一起，设置不变。', { n: localAccounts })];
}

function doneText({ mode, added, updated, kept }) {
  return mode === 'replace' ? t('已恢复 {n} 个账户。', { n: added })
    : t('新增 {added} 个账户，{updated} 个换成了文件里较新的读取，{kept} 个保留这个浏览器里的。', { added, updated, kept });
}

// One file chooser for the page's life, so the file picked stays named in it.
const fileInput = h('input', { type: 'file', accept: '.json,application/json', onchange: pick });

function draw() {
  const { preview, done } = page;
  fileInput.disabled = page.busy;
  app.replaceChildren(h('div', { class: 'settings' },
    h('h1', { class: 'page-title' }, t('从备份恢复')),
    h('div', { class: 'group' },
      note(t('选一个 AwardOwl 导出的备份文件（.json）。')),
      h('label', { class: 'list-row file-row' }, fileInput)),
    page.error && h('div', { class: 'group' }, note(page.error, 'warn')),
    preview && h('div', { class: 'group' },
      previewText(preview).map((line) => note(line)),
      h('div', { class: 'list-row action' },
        h('button', { type: 'button', class: 'primary', onclick: restore, disabled: page.busy },
          preview.mode === 'replace' ? t('恢复') : t('合并到这个浏览器')))),
    done && h('div', { class: 'group' },
      note(doneText(done), 'ok'),
      note(t('网站的读取权限不随备份恢复：下次抓取时 Chrome 会再问一次。')),
      h('div', { class: 'list-row action' }, h('button', { type: 'button', class: 'primary', onclick: () => window.close() }, t('关闭')))),
  ));
}

applyTheme(savedTheme());
applyLanguage(await savedLanguagePref());
document.title = `AwardOwl · ${t('从备份恢复')}`;
draw();
