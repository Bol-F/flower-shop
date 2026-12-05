import type { Currency, Language } from "./types";

/**
 * Saved language and currency before hydration.
 *
 * The server always renders English prices in USD: preferences live in this
 * browser's localStorage, and reading a cookie in the root layout would make
 * every route dynamic. A tiny inline script in <head> (see app/layout.tsx) runs
 * while the HTML is parsed, before the first paint, and:
 * - sets <html lang> to the saved language, so assistive technology and
 *   translation prompts see the right language from the start;
 * - when the saved language or currency differs from the server render, hides
 *   the page until the store has rendered the saved preferences (the store
 *   calls revealSavedPreferences), so nobody sees English or USD flash first.
 *   If the app has not hydrated after PREFERENCES_REVEAL_TIMEOUT_MS the page is
 *   shown anyway, in the server's English (and lang goes back to "en") until
 *   the store catches up.
 *
 * The script runs under the existing CSP `script-src 'unsafe-inline'`. Do not
 * add a hash or nonce for it alone: CSP2+ browsers then ignore 'unsafe-inline'
 * and block Next's own inline scripts.
 */

/** localStorage key of the store's persisted state (preferences, cart, favorites). */
export const PERSISTED_STATE_KEY = "bloompetal:v1";

/** What the server renders before anything saved in the browser is known. */
export const SERVER_LANGUAGE: Language = "EN";
export const SERVER_CURRENCY: Currency = "USD";

/** Set on <html> while the saved preferences are not on screen yet. */
export const PREFERENCES_PENDING_ATTRIBUTE = "data-preferences-pending";

/** Longest the page stays hidden when the app does not hydrate. */
export const PREFERENCES_REVEAL_TIMEOUT_MS = 1500;

/** Stored language, or the server default for anything unknown. */
export function savedLanguage(value: unknown): Language {
  return value === "RU" || value === "UZ" ? value : SERVER_LANGUAGE;
}

/** Stored currency, or the server default for anything unknown. */
export function savedCurrency(value: unknown): Currency {
  return value === "UZS" ? "UZS" : SERVER_CURRENCY;
}

/** BCP 47 tag for <html lang>. */
export function htmlLang(language: Language): string {
  return language.toLowerCase();
}

/** Shows the page once the saved preferences are rendered. */
export function revealSavedPreferences(): void {
  if (typeof document === "undefined") return;
  document.documentElement.removeAttribute(PREFERENCES_PENDING_ATTRIBUTE);
}

const key = JSON.stringify(PERSISTED_STATE_KEY);
const attribute = JSON.stringify(PREFERENCES_PENDING_ATTRIBUTE);

/**
 * Pre-paint inline script. ES5 on purpose and self-contained: it runs before
 * any bundle. Its parsing must match savedLanguage and savedCurrency.
 */
export const PREFERENCES_BOOT_SCRIPT =
  "(function(){try{" +
  "var d=document.documentElement;" +
  `var s=JSON.parse(localStorage.getItem(${key})||"null")||{};` +
  'var l=s.language==="RU"||s.language==="UZ"?s.language:"EN";' +
  "d.lang=l.toLowerCase();" +
  `if(l!==${JSON.stringify(SERVER_LANGUAGE)}||s.currency==="UZS"){` +
  `d.setAttribute(${attribute},"");` +
  // Still pending at the timeout: the page shows the server's English.
  `setTimeout(function(){if(d.hasAttribute(${attribute})){d.removeAttribute(${attribute});` +
  `d.lang=${JSON.stringify(htmlLang(SERVER_LANGUAGE))}}},${PREFERENCES_REVEAL_TIMEOUT_MS})` +
  "}}catch(e){}})();";

/** Hides the page while the boot script marks the preferences as pending. */
export const PREFERENCES_PENDING_STYLE = `html[${PREFERENCES_PENDING_ATTRIBUTE}] body{visibility:hidden}`;
