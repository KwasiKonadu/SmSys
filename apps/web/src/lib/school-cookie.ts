/**
 * Remembers which school was last signed in to in this browser, so that a lapsed session, a sign-out or a password
 * change leads back to it. Only the school's public address is kept, and it grants nothing.
 */
export const SCHOOL_COOKIE = "school";

export function rememberSchool(slug: string | undefined) {
  document.cookie = `${SCHOOL_COOKIE}=${slug ?? ""}; path=/; samesite=lax; max-age=${slug ? 60 * 60 * 24 * 365 : 0}`;
}
