// Reading a page's address without throwing: a tab's URL can be missing, a placeholder or another
// scheme. Pure.

// The address as a URL, or null when it is not one.
export function urlOf(url) {
  if (!url) return null;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

// Whether the address is https on `domain` itself or any host under it ("hyatt.com": www.hyatt.com,
// world.hyatt.com).
export function onDomain(url, domain) {
  const page = urlOf(url);
  return page?.protocol === 'https:' && (page.hostname === domain || page.hostname.endsWith(`.${domain}`));
}

// The address's path when it is on `origin` ("https://www.delta.com"), else null.
export const pathOn = (url, origin) => {
  const page = urlOf(url);
  return page?.origin === origin ? page.pathname : null;
};
