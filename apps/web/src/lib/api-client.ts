/** Calls the API from the browser, through the web app's `/api` forwarding. */

export interface ApiError {
  message?: string | string[];
  code?: string;
  missing?: string[];
  blockers?: string[];
  problems?: string[];
}

export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: ApiError; message: string; fields: Record<string, string> };

/** Validation messages arrive as "path: message". Split them into fields. */
function describe(status: number, error: ApiError) {
  const fields: Record<string, string> = {};
  const lines = Array.isArray(error.message) ? error.message : error.message ? [error.message] : [];
  const general: string[] = [];
  for (const line of lines) {
    const match = /^([\w.]+): (.*)$/.exec(line);
    if (match) fields[match[1]] ??= match[2];
    else general.push(line);
  }
  const fallback =
    {
      401: "Your session has ended. Sign in again.",
      403: "You are not allowed to do that.",
      404: "That could not be found.",
      413: "That file is too large.",
      415: "That kind of file is not accepted.",
      429: "Too many attempts. Wait a little and try again.",
    }[status] ?? "Something went wrong. Try again.";
  return { message: general[0] ?? (Object.keys(fields).length ? "Check the highlighted fields." : fallback), fields };
}

export async function api<T = unknown>(
  path: string,
  options: { method?: string; json?: unknown; body?: BodyInit; contentType?: string; csrfToken?: string } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {};
  if (options.csrfToken) headers["X-CSRF-Token"] = options.csrfToken;
  if (options.json !== undefined) headers["Content-Type"] = "application/json";
  if (options.contentType) headers["Content-Type"] = options.contentType;

  try {
    const response = await fetch(`/api${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
    });
    const text = await response.text();
    const parsed = text ? (JSON.parse(text) as unknown) : null;
    if (response.ok) return { ok: true, status: response.status, data: parsed as T };
    const error = (parsed ?? {}) as ApiError;
    return { ok: false, status: response.status, error, ...describe(response.status, error) };
  } catch {
    return {
      ok: false,
      status: 0,
      error: {},
      message: "Could not reach the server. Check your connection and try again.",
      fields: {},
    };
  }
}
