"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { api } from "@/lib/api-client";

/**
 * Sends a change to the API on behalf of the signed-in user and refreshes the
 * page's data afterwards. Exposes the busy state, a general error, and
 * per-field errors for the form that made the request.
 */
export function useMutation() {
  const router = useRouter();
  const csrfToken = useCsrfToken();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [problems, setProblems] = useState<string[]>([]);

  async function run<T = unknown>(
    label: string,
    path: string,
    options: { method?: string; json?: unknown; body?: BodyInit; contentType?: string; refresh?: boolean } = {},
  ): Promise<{ ok: true; data: T } | { ok: false }> {
    setBusy(label);
    setError(null);
    setFields({});
    setProblems([]);
    const result = await api<T>(path, { method: "POST", csrfToken, ...options });
    setBusy(null);
    if (!result.ok) {
      setFields(result.fields);
      setProblems(result.error.problems ?? []);
      setError(result.message);
      return { ok: false };
    }
    if (options.refresh !== false) router.refresh();
    return { ok: true, data: result.data };
  }

  return { run, busy, error, fields, problems, clear: () => (setError(null), setFields({}), setProblems([])), setError };
}
