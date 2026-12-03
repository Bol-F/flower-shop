const configuredOrigin = process.env.NEXT_PUBLIC_SITE_URL;

export const siteOrigin = (() => {
  if (!configuredOrigin) return null;
  try {
    const url = new URL(configuredOrigin);
    return url.protocol === "https:" && configuredOrigin.replace(/\/$/, "") === url.origin
      ? url.origin
      : null;
  } catch {
    return null;
  }
})();

export const allowIndexing = Boolean(siteOrigin && process.env.SITE_INDEXING_ENABLED === "true");
export const privateRobots = { index: false, follow: false };

export function productPath(slug: string) {
  return `/product/${encodeURIComponent(slug)}`;
}
