import "server-only";
import { cookies } from "next/headers";
import { cache } from "react";
import type { AccessSummary, Session } from "./types";

const API_URL = process.env.API_URL ?? "http://localhost:4000";

/** Calls the API from the server, on behalf of the visitor, with their cookie. */
async function apiGet<T>(path: string): Promise<T | null> {
  const response = await fetch(`${API_URL}${path}`, {
    headers: { cookie: (await cookies()).toString() },
    cache: "no-store",
  });

  // No valid session: expired, revoked, or never signed in.
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`API ${path} responded ${response.status}`);
  return (await response.json()) as T;
}

/** The current session, or null. Deduplicated within one render. */
export const getSession = cache(() => apiGet<Session>("/auth/me"));

export const getAccess = cache(() => apiGet<AccessSummary>("/auth/me/access"));

export type ServerResult<T> =
  | { status: "ok"; data: T }
  | { status: "unauthenticated" | "forbidden" | "not-found" };

/**
 * Like `apiGet`, but tells pages why there is nothing to show, so they can
 * redirect, or render a not-found or forbidden page. The API enforces access
 * either way; this only chooses what the visitor sees.
 */
export async function serverGet<T>(path: string): Promise<ServerResult<T>> {
  const response = await fetch(`${API_URL}${path}`, {
    headers: { cookie: (await cookies()).toString() },
    cache: "no-store",
  });
  if (response.status === 401) return { status: "unauthenticated" };
  if (response.status === 403) return { status: "forbidden" };
  if (response.status === 404 || response.status === 400) return { status: "not-found" };
  if (!response.ok) throw new Error(`API ${path} responded ${response.status}`);
  return { status: "ok", data: (await response.json()) as T };
}
