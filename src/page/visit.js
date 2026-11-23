// The visit script: registered on the sites whose visits are read (background/auto.js
// syncVisitScript), it tells the worker that a page there has loaded, and again when a
// single-page site moves to another address, so the worker can read the visit. The worker wakes
// for these sites only, never for the user's other tabs. A classic script, not a module: no imports.
(() => {
  let told = null;
  const tell = () => {
    if (location.href === told) return;
    told = location.href;
    chrome.runtime.sendMessage({ type: 'pageVisit' }).catch(() => {});
  };
  if (document.readyState === 'complete') tell();
  else addEventListener('load', tell, { once: true });
  // A single-page site moving on (history.pushState included) changes the current entry.
  globalThis.navigation?.addEventListener('currententrychange', () => {
    if (document.readyState === 'complete') tell();
  });
  // Back from the back-forward cache: a visit again.
  addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    told = null;
    tell();
  });
})();
