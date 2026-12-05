export const SUPPORT_TELEGRAM_URL = "https://t.me/Bol_F";

/** Window event the support chat widget listens for. */
export const OPEN_SUPPORT_CHAT_EVENT = "bloompetal:open-support-chat";

/**
 * Opens the on-page support chat, e.g. from a footer link. Returns false when no
 * chat widget is shown on this page (staff, /profile, /admin), so the caller can
 * fall back to SUPPORT_TELEGRAM_URL.
 */
export function openSupportChat(): boolean {
  if (typeof window === "undefined") return false;
  // The widget cancels the event to say it opened.
  return !window.dispatchEvent(new Event(OPEN_SUPPORT_CHAT_EVENT, { cancelable: true }));
}
