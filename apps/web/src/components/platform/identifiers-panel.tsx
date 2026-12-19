"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import { api } from "@/lib/api-client";
import { formatDate } from "@/lib/labels";
import type { PlatformRegistration } from "@/lib/types";

const TONE = { UNVERIFIED: "neutral", VERIFIED: "good", REJECTED: "bad" } as const;
const LABEL = { UNVERIFIED: "unverified", VERIFIED: "verified", REJECTED: "not valid" } as const;

/** Registration numbers, and (while in review) the reviewer's check of each against its issuer. */
export function IdentifiersPanel({ registration, canVerify }: { registration: PlatformRegistration; canVerify: boolean }) {
  const router = useRouter();
  const csrfToken = useCsrfToken();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const active = canVerify && registration.status === "IN_REVIEW";

  async function verify(id: string, status: "VERIFIED" | "REJECTED" | "UNVERIFIED") {
    setError(null);
    const note = notes[id]?.trim();
    const result = await api(`/platform/registrations/${registration.id}/identifiers/${id}/verify`, {
      method: "POST",
      json: { status, ...(note ? { note } : {}) },
      csrfToken,
    });
    if (!result.ok) return setError(result.message);
    router.refresh();
  }

  if (registration.identifiers.length === 0) {
    return (
      <p className="text-sm">
        No registration numbers.{" "}
        {registration.noIdentifierReason ? <>Reason given: {registration.noIdentifierReason}</> : "No reason was given."}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {error && <Alert tone="error">{error}</Alert>}
      <ul className="divide-y divide-foreground/10 rounded-md border border-foreground/15">
        {registration.identifiers.map((i) => (
          <li key={i.id} className="flex flex-col gap-2 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm text-foreground/70">{i.label}</p>
                <p className="font-mono text-sm">{i.value}</p>
              </div>
              <Badge tone={TONE[i.status]}>{LABEL[i.status]}</Badge>
            </div>
            {i.verifiedAt && (
              <p className="text-sm text-foreground/70">
                Checked {formatDate(i.verifiedAt)}
                {i.verifiedBy ? ` by ${i.verifiedBy}` : ""}
                {i.note ? ` — ${i.note}` : ""}
              </p>
            )}
            {active && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  aria-label={`Note about ${i.label}`}
                  placeholder="Note (optional)"
                  value={notes[i.id] ?? ""}
                  onChange={(e) => setNotes((n) => ({ ...n, [i.id]: e.target.value }))}
                  className="h-8 min-w-48 rounded-md border border-foreground/25 bg-transparent px-2 text-sm"
                />
                <Button variant="secondary" className="h-8 px-3" onClick={() => verify(i.id, "VERIFIED")}>
                  Verified
                </Button>
                <Button variant="secondary" className="h-8 px-3" onClick={() => verify(i.id, "REJECTED")}>
                  Not valid
                </Button>
                {i.status !== "UNVERIFIED" && (
                  <Button variant="secondary" className="h-8 px-3" onClick={() => verify(i.id, "UNVERIFIED")}>
                    Clear
                  </Button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
