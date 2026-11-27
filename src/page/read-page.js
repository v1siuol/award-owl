// Runs inside a loyalty-program tab via chrome.scripting.executeScript({ func: readPage }).
// Chrome serializes the function source, so it must stay self-contained:
// no imports and no references to anything outside its own body.
//
// What it does, in order (each program's readOptions decides the details; every option is
// described, and checked by the tests, in src/lib/read-options.js):
//   1. waits until the signed-in content has rendered: `options.ready` names a selector and/or
//      a text pattern (e.g. Hyatt's award list or its "no awards" message); either one is
//      enough, or both with `ready.all`;
//   2. clicks the buttons in `options.open` that reveal content only rendered on demand
//      (Marriott's "Awards" panel) and waits for what they reveal;
//   3. clicks "Show more / View all / Load more" style controls inside <main> until nothing new appears;
//   4. scrolls to the bottom once to trigger lazy-loaded lists, then restores the scroll position
//      (a background tab draws nothing, so lazy loading that waits on IntersectionObserver never
//      fires there; one listening to scroll does);
//   5. returns the page snapshot, then closes the panels opened for this read.
// A passive read (the user's own tab, read on a visit) does only 1 and 5: it clicks and scrolls
// nothing, and reports a list it left unexpanded in `partial`.
// It never clicks anything inside a real link (an anchor with an href) or a submit button, and
// stops as soon as the tab is no longer on `options.expectedPage`.
// While it runs it keeps its current stage in globalThis.__awardOwlRead (the extension's
// isolated world), so a worker whose time ran out can ask readProgress() where it stopped.

export async function readPage(options = {}) {
  const onExpectedPage = () => !options.expectedPage || location.origin + location.pathname === options.expectedPage;
  if (!onExpectedPage()) return null;
  const readyMs = options.readyMs ?? 3000;
  const expand = options.expand ?? true;
  const maxClicks = options.maxClicks ?? 8;
  const readySelector = options.ready?.selector || '[data-locator="points-balance"], [data-locator="type"]';
  const readyText = options.ready?.text ? new RegExp(options.ready.text, 'i') : null;
  const readyValue = options.ready?.selectorText ? new RegExp(options.ready.selectorText, 'i') : null;
  const started = Date.now();
  const deadline = options.deadline ?? Infinity;
  // Stages: ready (waiting for account data), settle, balance, open, expand, lazy, html, done.
  // `checks`: the wait's conditions as last seen (see readyChecks).
  const progress = { stage: 'ready', startedAt: started, stageAt: started, dataAt: null, signedOut: false, checks: null };
  globalThis.__awardOwlRead = progress;
  const stage = (name) => {
    progress.stage = name;
    progress.stageAt = Date.now();
  };

  const limitWait = (ms) => Math.max(0, Math.min(ms, deadline - Date.now()));
  const checkDeadline = () => {
    if (Date.now() >= deadline) throw new Error('Capture timed out');
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, limitWait(ms))).then(checkDeadline);

  // Resolves once the DOM has been quiet for `quietMs`, or after `maxMs` at the latest.
  const settle = (quietMs, maxMs) =>
    new Promise((resolve) => {
      let quietTimer = null;
      let capTimer = null;
      const observer = new MutationObserver(() => {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(finish, quietMs);
      });
      function finish() {
        observer.disconnect();
        clearTimeout(quietTimer);
        clearTimeout(capTimer);
        resolve();
      }
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
      quietTimer = setTimeout(finish, quietMs);
      capTimer = setTimeout(finish, limitWait(maxMs));
    }).then(checkDeadline);

  // The page's visible text; with `deepText`, also the text inside open shadow roots (innerText
  // leaves web components' own content out).
  const shadowTexts = (root) => [...(root.querySelectorAll?.('*') || [])].filter((el) => el.shadowRoot).flatMap((el) =>
    [...el.shadowRoot.children].map((child) => child.innerText || '').concat(shadowTexts(el.shadowRoot)));
  const bodyText = () => {
    if (!document.body) return '';
    return options.deepText ? [document.body.innerText, ...shadowTexts(document.body)].join('\n') : document.body.innerText;
  };
  const searchRoot = (host) => host ? document.querySelector(host)?.shadowRoot : document;
  // Each condition readPage waits on, as found right now (a condition not configured is left out),
  // so a log can tell a renamed element from a slow page or a sign-in form.
  // With `selectorText`, any element the selector matches whose text matches: a page can list
  // several (chase.com's benefit tiles, the hotel credit's not first among them).
  const readyChecks = () => {
    const elements = [...(searchRoot(options.ready?.shadowHost)?.querySelectorAll(readySelector) || [])];
    const element = (readyValue && elements.find((el) => readyValue.test(el.textContent.trim()))) || elements[0];
    const checks = { element: Boolean(element) };
    if (readyValue) checks.elementText = Boolean(element && readyValue.test(element.textContent.trim()));
    if (readyText) checks.text = readyText.test(bodyText());
    if (options.signedOut) checks.signedOut = Boolean(document.querySelector(options.signedOut));
    return checks;
  };
  // Ready when the selector (with its text) or the page text shows up; with `ready.all`, both.
  const hasAccountData = (checks = readyChecks()) => {
    progress.checks = checks;
    const elementReady = checks.element && checks.elementText !== false;
    const textReady = checks.text === true;
    return options.ready?.all ? elementReady && textReady : elementReady || textReady;
  };

  const points = options.pointsBalance;
  const balanceText = points && new RegExp(points.text, 'i');
  const fallbackText = points && new RegExp(points.fallbackText, 'i');
  const readNumber = (selector, pattern) => {
    for (const el of document.querySelectorAll(selector)) {
      const value = el.textContent.normalize('NFKC').trim().match(pattern)?.[1];
      if (value) return Number(value.replace(/[,\s]/g, ''));
    }
    return null;
  };
  const walletBalance = () => readNumber(points.selector, balanceText);
  const drawerBalance = () => readNumber(points.fallbackSelector, fallbackText);
  // Give the wallet time to populate, then verify missing or zero values in the account drawer.
  checkDeadline();
  while (!options.readOnly && Date.now() - started < readyMs) {
    const checks = readyChecks();
    const hasData = hasAccountData(checks);
    if (hasData) progress.dataAt ??= Date.now();
    if (hasData && (!points || walletBalance() > 0 || Date.now() - started >= 5000)) break;
    if (checks.signedOut) {
      progress.signedOut = true;
      break;
    }
    await sleep(250);
  }
  let ready = hasAccountData();
  if (ready) progress.dataAt ??= Date.now();
  stage('settle');
  // settle false: what `ready` waited for is all the read needs, so no wait for the page to go quiet.
  if (!options.readOnly && options.settle !== false) await settle(600, 3000);

  // A click bubbles up to any link around the element, also across a shadow root's host, so
  // every enclosing <a> (HTML or SVG, whose tagName is lowercase) must be a non-navigating one.
  const isSafeTarget = (el) => {
    for (let node = el; node; node = node.parentElement || node.getRootNode?.().host) {
      if (node.localName !== 'a') continue;
      const href = (node.getAttribute('href') ?? node.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '').trim();
      if (href && !href.startsWith('#') && !/^javascript:/i.test(href)) return false;
    }
    if (el.localName === 'button' && el.form && el.type === 'submit') return false;
    if (el.localName === 'input' && ['submit', 'image'].includes(el.type)) return false;
    return true;
  };
  const textOf = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  const findDeep = (root, selector) => [
    ...(root?.querySelectorAll?.(selector) || []),
    ...[...(root?.querySelectorAll?.('*') || [])].flatMap((el) => el.shadowRoot ? findDeep(el.shadowRoot, selector) : []),
  ];
  const findListRows = (scope, snapshot) => {
    const hosts = [...findDeep(scope, snapshot.host), ...findDeep(scope?.shadowRoot, snapshot.host)];
    if (hosts.some((host) => host.closest?.('[aria-busy="true"]') || findDeep(host.shadowRoot || host, '[aria-busy="true"]').length)) return [];
    const rows = [...new Set(hosts.flatMap((host) => [...findDeep(host, snapshot.row), ...findDeep(host.shadowRoot, snapshot.row)]))];
    if ([...hosts, ...rows].some((node) => {
      const total = Number(node.getAttribute?.('aria-setsize'));
      return total === -1 || total > rows.length;
    })) return [];
    const pattern = new RegExp(snapshot.text, 'i');
    return rows.map((row) => spacedText(row).match(pattern)?.[0] ?? null);
  };
  // An element's text with a space between its parts. textContent runs them together: Chase's card
  // row "…Available Points: 1,250 pts" then its label "Freedom Flex (...0075)" read
  // "ptsFreedom Flex", which hides both where the amount ends and the card's name.
  // Comments (a framework's markers) are left out, as textContent leaves them out.
  const spacedText = (node) => {
    if (node.nodeType === 3) return node.nodeValue;
    if (node.nodeType != null && node.nodeType !== 1) return '';
    const text = node.childNodes?.length ? [...node.childNodes].map(spacedText).join(' ') : node.textContent || '';
    return text.replace(/\s+/g, ' ');
  };
  // Also wait for shadow DOM rows and balances to stop changing. A document-level
  // MutationObserver cannot see mutations inside a shadow root.
  const waitForList = async (readRows) => {
    const until = Date.now() + 8000;
    let previous = null;
    let stableAt = 0;
    while (onExpectedPage() && Date.now() < until) {
      const rows = readRows();
      const snapshot = rows.length && rows.every(Boolean) ? JSON.stringify(rows) : null;
      if (snapshot && snapshot === previous && Date.now() - stableAt >= 600) return rows;
      if (snapshot !== previous) stableAt = Date.now();
      previous = snapshot;
      await sleep(250);
    }
    return [];
  };
  const clickable = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && isSafeTarget(el);
  const visible = (el) => Boolean(el?.getClientRects().length && getComputedStyle(el).visibility === 'visible');
  const DIALOG = 'dialog[open], [role="dialog"], [role="alertdialog"]';
  const blocked = new Set();

  // The presence of a dialog alone says nothing about the readable HTML. Only check a
  // control we actually need, and require a modal, explicit inertness, or a covered hit area.
  const blockedByDialog = (control) => {
    const modals = [...document.querySelectorAll('dialog[open]:modal')].filter(visible);
    if (modals.length) return !modals.at(-1).contains(control);
    if (control.closest('[inert]') && [...document.querySelectorAll(DIALOG)].some((dialog) => visible(dialog) && !dialog.contains(control))) return true;

    const box = control.getBoundingClientRect();
    const left = Math.max(0, box.left);
    const top = Math.max(0, box.top);
    const width = Math.min(window.innerWidth, box.right) - left;
    const height = Math.min(window.innerHeight, box.bottom) - top;
    if (width <= 0 || height <= 0) return false;
    return [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]].every(([x, y]) => {
      const dialog = document.elementFromPoint(left + width * x, top + height * y)?.closest(DIALOG);
      return dialog && !dialog.contains(control);
    });
  };

  const EXPAND_TEXT = /^(?:show|view|see|load)\s+(?:more|all)(?:\s+awards?)?$|^more\s+awards?$/i;

  const findExpander = () => {
    const scope = options.expandSelector ? document.body : document.querySelector('main') || document.body;
    if (!scope) return null;
    for (const host of scope.querySelectorAll(options.expandSelector || 'button, a, [role="button"]')) {
      const text = textOf(host);
      const el = options.expandSelector ? host.shadowRoot?.querySelector('button') || host : host;
      if (
        text.length <= 40 &&
        EXPAND_TEXT.test(text) &&
        host.getClientRects().length > 0 &&
        !host.closest(DIALOG) &&
        !host.hasAttribute('disabled') &&
        el.getAttribute('aria-expanded') !== 'true' &&
        clickable(el)
      ) return { host, button: el };
    }
    return null;
  };

  const openedPanels = [];
  try {
    let confirmedBalance = null;
    if (points && walletBalance() <= 0) {
      stage('balance');
      confirmedBalance = drawerBalance();
      const trigger = document.querySelector(points.openFallback);
      if (!options.readOnly && !options.passive && confirmedBalance == null && trigger && isSafeTarget(trigger) &&
          !visible(document.querySelector(points.closeFallback))) {
        const label = trigger.getAttribute('aria-label') || textOf(trigger);
        if (label && !/sign in|join|登录|注册/i.test(label)) {
          if (!onExpectedPage()) return null;
          checkDeadline();
          if (blockedByDialog(trigger)) blocked.add('points-balance');
          else {
            try {
              trigger.click();
              const fallbackUntil = Date.now() + 3500;
              while (!((confirmedBalance = drawerBalance()) > 0) && walletBalance() <= 0 && Date.now() < fallbackUntil) await sleep(250);
            } finally {
              document.querySelector(points.closeFallback)?.click();
            }
          }
        }
      }
    }

    const matchingText = () => bodyText().match(new RegExp(readyText, 'gi')) || [];
    // Read the active card before the chooser can hide its tracker. Return only matched
    // progress phrases and numeric meter values, never the surrounding account activity.
    const readMeter = (spec) => {
      const label = new RegExp(spec.label, 'i');
      const context = new RegExp(spec.context, 'i');
      const pattern = new RegExp(spec.text, 'gi');
      const matches = new Set();
      const percents = new Set();
      const meterSelector = 'progress, meter, [role="progressbar"], [role="meter"]';
      const elements = findDeep(document.body, '*');
      const scopes = new Set();
      for (const el of elements) {
        const isMeter = el.matches(meterSelector);
        const ownLabel = el.getAttribute('aria-label') || '';
        // Start at a text label or the meter itself; a nearby wrapper may supply its heading.
        const labelText = el.childNodes.length && [...el.childNodes].some((node) => node.nodeType === 3 && node.nodeValue.trim())
          && el.textContent.length <= 180 && label.test(el.textContent);
        if (!isMeter && !labelText && !label.test(ownLabel)) continue;
        for (let scope = el; scope && scope !== document.body && scope.localName !== 'main';
          scope = scope.parentElement || scope.getRootNode()?.host) {
          if (scopes.has(scope) || scope.querySelector('section, article, main, [role="region"]')) break;
          const text = [scope.innerText, scope.getAttribute('aria-label'), scope.getAttribute('aria-valuetext'),
            ...[...(scope.shadowRoot?.children || [])].map((child) => child.innerText)].filter(Boolean).join(' ').replace(/\s+/g, ' ');
          if (text.length > 1200) break;
          if (!scope.getClientRects().length || scope.closest('[hidden], [aria-hidden="true"]')) continue;
          if (!label.test(text) || !context.test(text) || /(?:last|previous|next) quarter/i.test(text)) {
            if (scope.localName === 'section' || scope.localName === 'article') break;
            continue;
          }
          scopes.add(scope);
          const phrases = text.match(pattern) || [];
          for (const match of phrases) matches.add(match);
          const meters = scope.matches(meterSelector) ? [scope] : [
            ...findDeep(scope, meterSelector), ...findDeep(scope.shadowRoot, meterSelector),
          ].filter((bar) => bar.getClientRects().length && !bar.closest('[hidden], [aria-hidden="true"]'));
          if (meters.length === 1) {
            const bar = meters[0];
            for (const match of bar.getAttribute('aria-valuetext')?.match(pattern) || []) matches.add(match);
            const native = bar.localName === 'progress' || bar.localName === 'meter';
            const now = bar.getAttribute(native ? 'value' : 'aria-valuenow');
            const min = Number(bar.getAttribute(native ? 'min' : 'aria-valuemin') ?? 0);
            const max = Number(bar.getAttribute(native ? 'max' : 'aria-valuemax') ?? (native ? 1 : 100));
            const val = Number(now);
            if (now?.trim() && min === 0 && Number.isFinite(max) && max > 0 && val >= 0 && val <= max) {
              percents.add(Math.round(val / max * 10000) / 100);
            }
          }
          if (phrases.length || meters.length || scope.localName === 'section' || scope.localName === 'article') break;
        }
      }
      const tiles = spec.categoryTile ? findDeep(document.body, spec.categoryTile).filter((tile) =>
        tile.getClientRects().length && !tile.closest('[hidden], [aria-hidden="true"]')) : [];
      const tile = tiles.length === 1 && tiles[0];
      const categories = tile && tile.querySelector(':scope > span:first-child')?.innerText?.trim();
      const period = tile && tile.querySelector(':scope > div > span:first-child')?.innerText?.trim();
      return { matches: [...matches], percent: percents.size === 1 ? [...percents][0] : null,
        ...(categories && categories.length <= 300 && period && period.length <= 30 && { categories, period }) };
    };
    const beforePanels = options.snapshotReadyText && options.open?.length ? matchingText() : null;
    const meter = options.snapshotMeter && (beforePanels ?? matchingText()).length ? readMeter(options.snapshotMeter) : null;
    const sectionMatches = {};
    if (options.snapshotList) {
      const spec = options.snapshotList;
      const rows = await waitForList(() => findListRows(document, spec));
      sectionMatches[spec.id] = rows;
      ready = rows.length > 0;
    }
    let opened = 0;
    if (options.open?.length) stage('open');
    for (const spec of options.open || []) {
      const pattern = new RegExp(spec.text || '.', 'i');
      const panelTitle = spec.panelTitle && new RegExp(spec.panelTitle, 'i');
      const contentText = spec.content?.text && new RegExp(spec.content.text, 'i');
      const hasTitle = (el) => !panelTitle || (el && panelTitle.test(textOf(
        el.querySelector(spec.titleSelector) || el.shadowRoot?.querySelector(spec.titleSelector) || el)));
      const panel = () => [...document.querySelectorAll(spec.waitFor)].find((el) => hasTitle(el) && (!spec.requireVisible || visible(el)));
      const snapshot = spec.snapshot;
      const loaded = () => {
        if (!spec.waitFor) return true;
        const el = panel();
        return el &&
          (!spec.content || (spec.content.selector && el.querySelector(spec.content.selector)) || contentText?.test(textOf(el)));
      };
      const existing = spec.close && panel();
      if (!existing) {
        const button = [...(searchRoot(spec.shadowHost)?.querySelectorAll(spec.selector) || [])].find((el) =>
          (pattern.test(textOf(el)) || pattern.test(el.getAttribute('aria-label') || '')) &&
          (!spec.scope || hasTitle(el.closest(spec.scope))) && clickable(el));
        if (!button) {
          if (!spec.optional) ready = false;
          continue;
        }
        if (snapshot) sectionMatches[snapshot.id] = [];
        if (!onExpectedPage()) return null;
        checkDeadline();
        if (blockedByDialog(button)) {
          if (spec.field) blocked.add(spec.field);
          ready = false;
          continue;
        }
        if (spec.close) openedPanels.push({ panel, spec });
        button.click();
      }
      if (snapshot) {
        const rows = await waitForList(() => loaded() ? findListRows(panel(), snapshot) : []);
        sectionMatches[snapshot.id] = rows;
        if (!rows.length) ready = false;
        else if (!existing) opened += 1;
        continue;
      }
      const clickedAt = Date.now();
      while (!loaded() && Date.now() - clickedAt < 8000) await sleep(250);
      if (!loaded()) ready = false;
      else if (!existing) opened += 1;
      // A panel whose content the spec names is read as soon as that content shows: a busy page
      // (chase.com) need not go quiet first.
      if (!(spec.content && loaded())) await settle(500, 3000);
    }

    const startUrl = location.href;
    let expandClicks = 0;
    let lazyLoaded = false;
    if (expand) {
      stage('expand');
      for (let i = 0; i < maxClicks; i += 1) {
        // The tab may be the user's own: stop touching it once they have gone to another page.
        if (!onExpectedPage()) return null;
        const expander = findExpander();
        if (!expander) break;
        if (blockedByDialog(expander.host)) {
          if (options.expandField) blocked.add(options.expandField);
          ready = false;
          break;
        }
        const before = document.getElementsByTagName('*').length;
        checkDeadline();
        expander.button.click();
        expandClicks += 1;
        await settle(700, 4000);
        if (location.href !== startUrl) break; // the click navigated somewhere; stop touching the page
        if (document.getElementsByTagName('*').length <= before) break; // nothing new appeared
      }

      stage('lazy');
      if (!onExpectedPage()) return null;
      const scrollY = window.scrollY;
      const height = document.documentElement.scrollHeight;
      checkDeadline();
      window.scrollTo(0, height);
      try {
        // Background tabs skip rendering, so the browser fires no scroll event on its own.
        // Dispatch one so scroll-listener based lazy loading still runs there.
        window.dispatchEvent(new Event('scroll'));
        await settle(600, 2500);
        lazyLoaded = document.documentElement.scrollHeight > height;
      } finally {
        window.scrollTo(0, scrollY);
      }
    }

    checkDeadline();
    stage('html');
    if (!onExpectedPage()) return null;
    const balance = points ? walletBalance() : null;
    const snapshots = options.snapshotSelector
      ? [...document.querySelectorAll(options.snapshotSelector)].filter((node) => !node.parentElement?.closest(options.snapshotSelector))
      : [];
    const sections = {};
    for (const { id, title, content } of options.snapshotHeadings || []) {
      const titleRe = new RegExp(title, 'i');
      const contentRe = new RegExp(content, 'i');
      const heading = [...document.querySelectorAll('h2, h3, h4, h5, [role="heading"]')].find((node) => titleRe.test(textOf(node)));
      const level = Number(heading?.getAttribute('aria-level') || heading?.tagName.slice(1));
      let section = heading;
      // Stop before reaching another section of the same rank, such as Wallet's payment cards.
      for (let depth = 0; section && depth < 4; depth += 1, section = section.parentElement) {
        const siblings = [...section.querySelectorAll('h2, h3, h4, h5, [role="heading"]')];
        if (siblings.some((node) => node !== heading && Number(node.getAttribute('aria-level') || node.tagName.slice(1)) <= level)) break;
        const text = section.innerText?.trim() || '';
        if (text.length <= 2400 && contentRe.test(text)) {
          sections[id] = text;
          break;
        }
      }
    }
    // How many elements each selector this read relies on finds now: 0 points at what the site changed.
    const countOf = (selector, host) => {
      try {
        return searchRoot(host)?.querySelectorAll(selector).length ?? 0;
      } catch {
        return null;
      }
    };
    const anchors = { ready: countOf(readySelector, options.ready?.shadowHost) };
    if (options.signedOut) anchors['signed-out'] = countOf(options.signedOut);
    (options.open || []).forEach((spec, i) => { anchors[`open-${i + 1}`] = countOf(spec.selector, spec.shadowHost); });
    if (options.expandSelector) anchors.expand = countOf(options.expandSelector);
    if (points) Object.assign(anchors, { points: countOf(points.selector), 'points-drawer': countOf(points.fallbackSelector) });
    if (options.snapshotSelector) anchors.snapshot = countOf(options.snapshotSelector);
    for (const { id, selector } of options.anchors || []) anchors[id] = countOf(selector);

    // A passive read leaves "Show more" alone: the list it read is only the part on screen.
    const partial = options.passive && options.expandField && findExpander() ? [options.expandField] : [];
    // Where the listed items lead: only links whose label and address match come back. A list can
    // show its rows before their links (a background tab renders slowly): wait a little for one
    // link per row.
    const links = [];
    if (options.snapshotLinks) {
      const label = new RegExp(options.snapshotLinks.label, 'i');
      const address = new RegExp(options.snapshotLinks.href, 'i');
      const readLinks = () => {
        links.length = 0;
        for (const link of findDeep(document, options.snapshotLinks.selector)) {
          const text = (link.getAttribute('aria-label') || textOf(link)).replace(/\s+/g, ' ').trim().slice(0, 200);
          const href = link.href || '';
          if (label.test(text) && address.test(href) && !links.some((item) => item.href === href)) links.push({ label: text, href });
        }
      };
      // wait false: the page has no link per row (Chase's home), so none is waited for.
      const rows = options.snapshotLinks.wait === false ? 0 : Math.max(0, ...Object.values(sectionMatches).map((list) => list.length));
      readLinks();
      for (const until = Date.now() + 3000; links.length < rows && Date.now() < until && onExpectedPage(); readLinks()) await sleep(250);
      if (!onExpectedPage()) return null;
    }
    // A list the page's own site serves as JSON (an array of objects): only the named fields of each
    // item come back, and null when it does not answer in a few seconds.
    let json = null;
    if (options.snapshotJson) {
      const { id, url, fields } = options.snapshotJson;
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), limitWait(5000));
      try {
        const res = await fetch(new URL(url, location.origin), { credentials: 'include', headers: { accept: 'application/json' }, signal: abort.signal });
        const data = res.ok ? await res.json() : null;
        json = { [id]: Array.isArray(data) ? data.filter((item) => item && typeof item === 'object')
          .map((item) => Object.fromEntries(fields.filter((key) => ['string', 'number'].includes(typeof item[key])).map((key) => [key, item[key]]))) : null };
      } catch {
        json = { [id]: null };
      } finally {
        clearTimeout(timer);
      }
      if (!onExpectedPage()) return null;
    }
    const result = {
      url: location.href,
      title: document.title,
      ...(options.snapshotReadyText
        ? { textMatches: beforePanels?.length ? beforePanels : matchingText() }
        : { html: snapshots.length ? snapshots.map((node) => node.outerHTML).join('\n') : document.body?.outerHTML || '' }),
      ...(meter && { meter }),
      ...(options.snapshotHeadings?.length && { sections }),
      ...(Object.keys(sectionMatches).length && { sectionMatches }),
      ...(options.snapshotLinks && { links }),
      ...(json && { json }),
      ...(points && { pointsBalance: balance > 0 ? balance : confirmedBalance }),
      ready,
      checks: readyChecks(),
      anchors,
      ...(blocked.size && { blocked: [...blocked] }),
      ...(partial.length && { partial }),
      opened,
      expandClicks,
      lazyLoaded,
      waitedMs: Date.now() - started,
      dataAfterMs: progress.dataAt == null ? null : progress.dataAt - started,
    };
    // Only a finished read is done: on a timeout the stage it stopped in stays for readProgress().
    stage('done');
    return result;
  } finally {
    for (const { panel, spec } of openedPanels) {
      const label = new RegExp(spec.closeText || '.', 'i');
      const activePanel = panel();
      const button = [...(activePanel?.querySelectorAll(spec.close) || []), ...(activePanel?.shadowRoot?.querySelectorAll(spec.close) || [])].find((el) =>
        (label.test(el.getAttribute('aria-label') || '') || label.test(textOf(el))) && clickable(el));
      button?.click();
    }
  }
}

// Where the last readPage in this page is, or null when none has run here. Self-contained.
export function readProgress() {
  return globalThis.__awardOwlRead ?? null;
}

// Runs inside any page of a supported site. Resolves true once `selector` shows a signed-in
// account: an element with text that is not a "Sign In / Join" prompt (checked November 2026:
// Hyatt's header data-locator="account-panel" and Marriott's sign-in drawer hold the member's
// name when signed in and "Sign In / Join" when not). Resolves false after `waitMs`, or as soon as
// `signedOutSelector` (an element only a signed-out page has) is there.
// Self-contained for the same reason as readPage.
export async function isSignedIn(selector, waitMs = 8000, positiveText, attribute, signedOutSelector) {
  const started = Date.now();
  const pattern = positiveText && new RegExp(positiveText, 'i');
  const signedIn = () => {
    const candidates = pattern ? document.querySelectorAll(selector) : [document.querySelector(selector)];
    return [...candidates].some((el) => {
      if (attribute) return pattern?.test(el?.getAttribute(attribute) || '') ?? false;
      const text = (el?.textContent || '').trim();
      return Boolean(text) && !/sign in|join|登录|注册/i.test(text) && (!pattern || pattern.test(text));
    });
  };
  const signedOut = () => Boolean(signedOutSelector && document.querySelector(signedOutSelector));
  while (Date.now() - started < waitMs) {
    if (signedIn()) return true;
    if (signedOut()) return false;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return signedIn();
}

// Whether the tab was on screen and done loading, next to a failed page's structure (pageOutline):
// a page in a background tab can render late, or not at all.
export function pageState() {
  return { visibility: document.visibilityState, readyState: document.readyState };
}

// Runs inside a supported site's tab when the user asks for it (settings › 诊断信息), and in a tab a
// run opened when a page there could not be read (capture.js keepFailedOutline). Returns the
// page's structure for fixing a parser after the site changed: tags, a few attributes the parsers
// rely on, and the shape of each text, never the text itself ("Dec 3, 2026" becomes "Aaa 9, 9999",
// a name "Aaaa Aaaa"). Runs of 3 or more digits in attribute values become "#". Open shadow roots
// are included. Self-contained for the same reason as readPage.
export function pageOutline(maxChars = 300000) {
  // Also Chase's wa_lnk and list-type, which its selectors name: fixed codes, never the user's.
  const KEEP = ['id', 'class', 'role', 'type', 'name', 'href', 'data-testid', 'data-locator', 'data-js', 'aria-level', 'aria-expanded',
    'wa_lnk', 'list-type'];
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'link', 'meta']);
  const value = (v) => v.replace(/\d{3,}/g, '#').replace(/\s+/g, ' ').trim().slice(0, 100);
  const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  // Every digit becomes 9, every CJK character 字, every other letter A or a by its case.
  const shapeOf = (c) => {
    if (/\d/.test(c)) return '9';
    if (CJK.test(c)) return '字';
    return c !== c.toLowerCase() ? 'A' : 'a';
  };
  const shape = (text) => text.replace(/\s+/g, ' ').trim().replace(/[\p{L}\d]/gu, shapeOf).slice(0, 60);
  // An address keeps its scheme and host, and of its path only the plain words: digits become "#"
  // and any other segment (an account id, a token, encoded text: Discover puts the card's id in its
  // path) "*", as the debug log's own paths (lib/debug-log.js sitePath).
  const pathShape = (address) => {
    const [, origin = '', path] = address.match(/^((?:[a-z][a-z\d+.-]*:)?\/\/[^/]*)?(.*)$/is);
    return origin + path.split('/').map((segment) => {
      const masked = segment.replace(/\d+/g, '#');
      return !masked || (masked.length <= 40 && /^[a-z#]+(?:[-_.][a-z#]+)*$/i.test(masked)) ? masked : '*';
    }).join('/');
  };
  const lines = [];
  let size = 0;
  const push = (depth, line) => {
    if (size > maxChars) return false;
    const text = `${'  '.repeat(depth)}${line}`;
    lines.push(text);
    size += text.length + 1;
    return size <= maxChars;
  };
  const walk = (node, depth) => {
    for (const child of node.childNodes || []) {
      if (size > maxChars || depth > 80) return;
      if (child.nodeType === 3) {
        const text = shape(child.textContent || '');
        if (text) push(depth, `"${text}"`);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.localName;
      if (SKIP.has(tag)) continue;
      const attrs = KEEP.map((name) => {
        const v = child.getAttribute(name);
        if (v == null) return null;
        // A link keeps only its path's shape: query strings and fragments can carry anything.
        const shown = name === 'href' ? pathShape(v.split(/[?#]/)[0]) : v;
        return `${name}="${value(shown)}"`;
      }).filter(Boolean);
      push(depth, `<${[tag, ...attrs].join(' ')}>`);
      if (tag === 'svg') continue;
      if (child.shadowRoot) {
        push(depth + 1, '#shadow-root');
        walk(child.shadowRoot, depth + 2);
      }
      walk(child, depth + 1);
    }
  };
  if (document.body) walk(document.body, 0);
  const header = `${location.origin}${pathShape(location.pathname)}`;
  return [header, ...lines, ...(size > maxChars ? ['…（超出长度，后面省略）'] : [])].join('\n');
}
