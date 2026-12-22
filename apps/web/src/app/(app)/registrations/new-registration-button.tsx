"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";

/** Starts an empty draft and opens it. */
export function NewRegistrationButton() {
  const router = useRouter();
  const csrfToken = useCsrfToken();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setBusy(true);
    setError(null);
    const result = await api<{ id: string }>("/registrations", { method: "POST", json: {}, csrfToken });
    if (result.ok) return router.push(`/registrations/${result.data.id}`);
    setError(result.message);
    setBusy(false);
  }

  return (
    <div className="flex items-center gap-3">
      {error && (
        <span role="alert" className="text-sm text-destructive">
          {error}
        </span>
      )}
      <Button onClick={start} disabled={busy}>
        {busy ? "Starting…" : "Register a school"}
      </Button>
    </div>
  );
}
