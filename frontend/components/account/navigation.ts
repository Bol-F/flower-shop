/** Full-page navigation to a provider or payment page outside this app. */
export function leaveFor(url: string) {
  window.location.assign(url);
}
