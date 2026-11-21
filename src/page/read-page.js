// Runs inside a loyalty-program tab via chrome.scripting.executeScript({ func: readPage }).
// Chrome serializes the function source, so it must stay self-contained:
// no imports and no references to anything outside its own body.
//
// What it does, in order (the program decides the details, see src/lib/programs.js):
//   1. waits until the signed-in content has rendered: `options.ready` names a selector and/or
//      a text pattern (e.g. Hyatt's award list or its "no awards" message); either one is
//      enough, or both with `ready.all`;
//   2. clicks the buttons in `options.open` that reveal content only rendered on demand
//      (Marriott's "Awards" panel) and waits for what they reveal;
//   3. clicks "Show more / View all / Load more" style controls inside <main> until nothing new appears;
//   4. scrolls to the bottom once to trigger lazy-loaded lists, then restores the scroll position;
//   5. returns the page HTML, then clicks `options.close` to put the page back as it was.
// It never follows real links (anchors with an href) and never clicks submit buttons.

export async function readPage(options = {}) {
  const readyMs = options.readyMs ?? 3000;
  const expand = options.expand ?? true;
  const maxClicks = options.maxClicks ?? 8;
  const readySelector = options.ready?.selector || '[data-locator="points-balance"], [data-locator="type"]';
  const readyText = options.ready?.text ? new RegExp(options.ready.text, 'i') : null;
  const readyValue = options.ready?.selectorText ? new RegExp(options.ready.selectorText, 'i') : null;
  const started = Date.now();
  const deadline = options.deadline ?? Infinity;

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

  const bodyText = () => (document.body ? document.body.innerText : '');
  // Ready when the selector (with its text) or the page text shows up; with `ready.all`, both.
  const hasAccountData = () => {
    const element = document.querySelector(readySelector);
    const elementReady = Boolean(element && (!readyValue || readyValue.test(element.textContent.trim())));
    const textReady = Boolean(readyText?.test(bodyText()));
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
  const readyToRead = () => hasAccountData() && (!points || walletBalance() > 0 || Date.now() - started >= 5000);

  checkDeadline();
  while (!options.readOnly && !readyToRead() && Date.now() - started < readyMs) {
    if (options.signedOut && document.querySelector(options.signedOut)) break;
    await sleep(250);
  }
  let ready = hasAccountData();
  if (!options.readOnly) await settle(600, 3000);

  const isSafeTarget = (el) => {
    if (el.tagName === 'A') {
      const href = (el.getAttribute('href') || '').trim();
      return !href || href.startsWith('#') || /^javascript:/i.test(href);
    }
    if (el.tagName === 'BUTTON' && el.form && el.type === 'submit') return false;
    return true;
  };
  const textOf = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  const clickable = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && isSafeTarget(el);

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
        !host.hasAttribute('disabled') &&
        el.getAttribute('aria-expanded') !== 'true' &&
        clickable(el)
      ) return el;
    }
    return null;
  };

  const openedPanels = [];
  try {
    let confirmedBalance = null;
    if (points && walletBalance() <= 0) {
      confirmedBalance = drawerBalance();
      const trigger = document.querySelector(points.openFallback);
      if (!options.readOnly && confirmedBalance == null && trigger && isSafeTarget(trigger)) {
        const label = trigger.getAttribute('aria-label') || textOf(trigger);
        if (label && !/sign in|join|登录|注册/i.test(label)) {
          checkDeadline();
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

    let opened = 0;
    for (const spec of options.open || []) {
      const pattern = new RegExp(spec.text || '.', 'i');
      const panelTitle = spec.panelTitle && new RegExp(spec.panelTitle, 'i');
      const contentText = spec.content?.text && new RegExp(spec.content.text, 'i');
      const hasTitle = (el) => !panelTitle || (el && panelTitle.test(textOf(el.querySelector(spec.titleSelector) || el)));
      const panel = () => [...document.querySelectorAll(spec.waitFor)].find(hasTitle);
      const loaded = () => {
        if (!spec.waitFor) return true;
        const el = panel();
        return el && (!spec.content || (spec.content.selector && el.querySelector(spec.content.selector)) || contentText?.test(textOf(el)));
      };
      const existing = spec.close && panel();
      if (!existing) {
        const button = [...document.querySelectorAll(spec.selector)].find((el) =>
          (pattern.test(textOf(el)) || pattern.test(el.getAttribute('aria-label') || '')) &&
          (!spec.scope || hasTitle(el.closest(spec.scope))) && clickable(el));
        if (!button) {
          if (!spec.optional) ready = false;
          continue;
        }
        checkDeadline();
        if (spec.close) openedPanels.push({ panel, spec });
        button.click();
      }
      const clickedAt = Date.now();
      while (!loaded() && Date.now() - clickedAt < 8000) await sleep(250);
      if (!loaded()) ready = false;
      else if (!existing) opened += 1;
      await settle(500, 3000);
    }

    const startUrl = location.href;
    let expandClicks = 0;
    let lazyLoaded = false;
    if (expand) {
      for (let i = 0; i < maxClicks; i += 1) {
        const button = findExpander();
        if (!button) break;
        const before = document.getElementsByTagName('*').length;
        checkDeadline();
        button.click();
        expandClicks += 1;
        await settle(700, 4000);
        if (location.href !== startUrl) break; // the click navigated somewhere; stop touching the page
        if (document.getElementsByTagName('*').length <= before) break; // nothing new appeared
      }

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
    return {
      url: location.href,
      title: document.title,
      html: snapshots.length ? snapshots.map((node) => node.outerHTML).join('\n') : document.body?.outerHTML || '',
      ...(options.snapshotHeadings?.length && { sections }),
      ...(points && { pointsBalance: balance > 0 ? balance : confirmedBalance }),
      ready,
      opened,
      expandClicks,
      lazyLoaded,
      waitedMs: Date.now() - started,
    };
  } finally {
    if (options.close) document.querySelector(options.close)?.click();
    for (const { panel, spec } of openedPanels) {
      const label = new RegExp(spec.closeText || '.', 'i');
      const button = [...(panel()?.querySelectorAll(spec.close) || [])].find((el) =>
        (label.test(el.getAttribute('aria-label') || '') || label.test(textOf(el))) && clickable(el));
      button?.click();
    }
  }
}

// Runs inside any page of a supported site. Resolves true once `selector` shows a signed-in
// account: an element with text that is not a "Sign In / Join" prompt (checked November 2026:
// Hyatt's header data-locator="account-panel" and Marriott's sign-in drawer hold the member's
// name when signed in and "Sign In / Join" when not). Resolves false after `waitMs`.
// Self-contained for the same reason as readPage.
export async function isSignedIn(selector, waitMs = 8000, positiveText, attribute) {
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
  while (Date.now() - started < waitMs) {
    if (signedIn()) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return signedIn();
}
