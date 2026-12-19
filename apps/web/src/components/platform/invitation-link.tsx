"use client";

import { useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { api } from "@/lib/api-client";

/**
 * A fresh invitation link for an administrator who has not taken theirs up. Only a hash of a link is kept,
 * so an earlier one cannot be shown again; making a new one stops the old one working.
 */
export function InvitationLink({ schoolId, name, email }: { schoolId: string; name: string; email: string }) {
  const csrfToken = useCsrfToken();
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function create() {
    setPending(true);
    setError(null);
    const result = await api<{ invitationToken?: string }>(`/platform/schools/${schoolId}/primary-administrator`, {
      method: "POST",
      json: { kind: "person", fullName: name, email },
      csrfToken,
    });
    setPending(false);
    if (!result.ok) return setError(result.message);
    if (result.data.invitationToken) setLink(`${window.location.origin}/invitation?token=${result.data.invitationToken}`);
  }

  return (
    <span className="mt-1 flex flex-col gap-1">
      <button type="button" className="self-start text-xs underline" onClick={create} disabled={pending}>
        {link ? "Make another link" : "Get invitation link"}
      </button>
      {link && <input readOnly aria-label={`Invitation link for ${name}`} value={link} onFocus={(e) => e.currentTarget.select()} className="w-56 rounded-md border border-foreground/25 bg-background px-2 py-1 font-mono text-xs" />}
      {error && <span className="text-xs text-red-600">{error}</span>}
    </span>
  );
}
