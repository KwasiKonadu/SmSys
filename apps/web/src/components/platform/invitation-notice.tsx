"use client";

import { useState } from "react";
import { Alert } from "@/components/ui/section";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/labels";
import type { Appointment } from "@/lib/types";

/**
 * Shown once, right after an administrator who needs an invitation is
 * appointed. The token is not stored anywhere readable: leaving this page
 * loses it, and the remedy is to appoint again.
 */
export function InvitationNotice({ appointment, onDismiss }: { appointment: Appointment; onDismiss: () => void }) {
  const [copied, setCopied] = useState(false);

  if (appointment.state === "active") {
    return (
      <Alert tone="good">
        {appointment.fullName} ({appointment.email}) now administers the school.
        <div className="mt-2">
          <Button variant="secondary" className="h-8 px-3" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      </Alert>
    );
  }

  const link = `${window.location.origin}/invitation?token=${appointment.invitationToken}`;
  return (
    <Alert tone="warn">
      <p>
        <strong>
          Give this link to {appointment.fullName} ({appointment.email}) now.
        </strong>{" "}
        It is shown only once and works until {formatDate(appointment.invitationExpiresAt ?? null)}. Whoever
        holds it can take up the school as its administrator, so send it only to them.
      </p>
      <input readOnly value={link} aria-label="Invitation link" onFocus={(e) => e.currentTarget.select()} className="mt-2 w-full rounded-md border border-foreground/25 bg-background px-2 py-1.5 font-mono text-xs" />
      <div className="mt-2 flex gap-2">
        <Button
          variant="secondary"
          className="h-8 px-3"
          onClick={async () => {
            await navigator.clipboard.writeText(link);
            setCopied(true);
          }}
        >
          {copied ? "Copied" : "Copy link"}
        </Button>
        <Button variant="secondary" className="h-8 px-3" onClick={onDismiss}>
          I have passed it on
        </Button>
      </div>
    </Alert>
  );
}
