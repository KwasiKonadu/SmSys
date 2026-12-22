import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const SESSION_COOKIES = ["sid", "__Host-sid"];
/** Top-level paths that belong to the app; anything else is a school's address. */
const APP_PATHS = new Set(["account", "notifications", "platform", "registrations", "start"]);

/**
 * A quick redirect for visitors with no session cookie at all. It is not a
 * security check: the cookie may be stale or forged, so the layout validates
 * the session with the API, and the API enforces access on every request.
 */
export function proxy(request: NextRequest) {
  if (SESSION_COOKIES.some((name) => request.cookies.has(name))) {
    return NextResponse.next();
  }

  const { pathname, search } = request.nextUrl;
  // A school's own sign-in page is public; anything else under its address sends a visitor there.
  const [, first, second] = pathname.split("/");
  if (second === "login") return NextResponse.next();
  const isSchool = first !== "" && !APP_PATHS.has(first ?? "");
  const url = new URL(isSchool ? `/${first}/login` : "/login", request.url);
  if (pathname !== "/") url.searchParams.set("next", pathname + search);
  return NextResponse.redirect(url);
}

export const config = {
  // Everything except the public pages (sign in, register, invitation, unsubscribe, password recovery, email
  // verification), the push worker, the API proxy and framework assets.
  matcher: ["/((?!login|register|invitation|unsubscribe|forgot-password|reset-password|verify-email|sw\\.js|smsyslogo\\.svg|icon\\.svg|apple-icon\\.png|api|_next/static|_next/image).*)"],
};
