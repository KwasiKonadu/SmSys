/**
 * The single-use secret from an emailed link. It travels in the fragment, so no server or log sees it; here it is
 * also taken out of the address bar and history.
 */
export function takeLinkToken(): string {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
  if (token) window.history.replaceState(null, "", window.location.pathname);
  return token;
}
