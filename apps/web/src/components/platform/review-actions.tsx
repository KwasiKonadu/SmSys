"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { Button } from "@/components/ui/button";
import { TextAreaField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { api } from "@/lib/api-client";
import { missingLabel } from "@/lib/labels";
import type { Appointment, PlatformRegistration } from "@/lib/types";
import { AppointForm, type AdministratorChoice } from "./appoint-form";
import { InvitationNotice } from "./invitation-notice";

type Panel = null | "approve" | "return" | "reject";

/**
 * What a reviewer can do with a registration, by its status. Buttons appear
 * only for permissions the signed-in administrator holds; the API enforces
 * them regardless.
 */
export function ReviewActions({
  registration,
  can,
}: {
  registration: PlatformRegistration;
  can: { review: boolean; approve: boolean };
}) {
  const router = useRouter();
  const csrfToken = useCsrfToken();
  const [panel, setPanel] = useState<Panel>(null);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Kept here, outside the status branches below, so it survives the refresh after approval.
  const [issued, setIssued] = useState<Appointment | null>(null);

  const base = `/platform/registrations/${registration.id}`;

  /** Opens a panel, or closes it when it is already open. An earlier action's error no longer applies. */
  const toggle = (target: Exclude<Panel, null>) => {
    setError(null);
    setPanel(panel === target ? null : target);
  };

  async function run(path: string, json?: unknown, after?: (data: never) => void) {
    setBusy(true);
    setError(null);
    const result = await api(`${base}${path}`, { method: "POST", json: json ?? {}, csrfToken });
    setBusy(false);
    if (!result.ok) {
      const detail = result.error.blockers?.length ? ` Still needed: ${result.error.blockers.map(missingLabel).join("; ")}.` : "";
      return setError((result.fields.reason ?? result.message) + detail);
    }
    after?.(result.data as never);
    setPanel(null);
    setReason("");
    router.refresh();
  }

  const { status } = registration;
  return (
    <div className="flex flex-col gap-4">
      {issued && <InvitationNotice appointment={issued} onDismiss={() => setIssued(null)} />}
      {error && <Alert tone="error">{error}</Alert>}

      {status === "SUBMITTED" && (
        <>
          <p className="text-sm">Waiting for a reviewer. Starting the review assigns it to you.</p>
          {can.review && (
            <div>
              <Button onClick={() => run("/start-review")} disabled={busy}>
                Start review
              </Button>
            </div>
          )}
        </>
      )}

      {status === "IN_REVIEW" && (
        <>
          <div className="text-sm">
            {registration.approvalBlockers && registration.approvalBlockers.length > 0 ? (
              <>
                <p className="font-medium">Before this can be approved:</p>
                <ul className="mt-1 list-disc pl-5">
                  {registration.approvalBlockers.map((b) => (
                    <li key={b}>{missingLabel(b)}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>Nothing is holding this back. It can be approved. Documents are optional, so check the school is genuine.</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {can.approve && (
              <Button onClick={() => toggle("approve")} disabled={busy}>
                Approve…
              </Button>
            )}
            {can.review && (
              <>
                <Button variant="secondary" onClick={() => toggle("return")} disabled={busy}>
                  Return for correction…
                </Button>
                <Button variant="secondary" onClick={() => toggle("reject")} disabled={busy}>
                  Reject…
                </Button>
              </>
            )}
          </div>

          {panel === "approve" && (
            <div className="flex flex-col gap-4 rounded-md border border-foreground/15 p-4">
              <AppointForm
                registrantAccount={registration.registrantAccount}
                defaults={{ name: registration.adminName, email: registration.adminEmail }}
                submitLabel="Approve and appoint"
                pending={busy}
                onSubmit={(choice: AdministratorChoice) =>
                  run("/approve", { primaryAdministrator: choice, ...(note.trim() ? { note: note.trim() } : {}) }, (data: { primaryAdministrator: Appointment }) =>
                    setIssued(data.primaryAdministrator),
                  )
                }
              />
              <TextAreaField id="approval-note" label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          )}
          {(panel === "return" || panel === "reject") && (
            <div className="flex flex-col gap-3 rounded-md border border-foreground/15 p-4">
              <TextAreaField
                id="decision-reason"
                label={panel === "return" ? "What must the registrant correct?" : "Why is this registration rejected?"}
                hint={panel === "return" ? "The registrant sees this and can edit and resubmit." : "The registrant sees this. Rejection is final: they would need to register again."}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <div>
                <Button onClick={() => run(panel === "return" ? "/return" : "/reject", { reason: reason.trim() })} disabled={busy}>
                  {panel === "return" ? "Return to registrant" : "Reject registration"}
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      {status === "DRAFT" && <p className="text-sm">A draft. Complete the details and documents below, then submit it for review.</p>}
      {status === "RETURNED" && (
        <p className="text-sm">
          Returned to the registrant for correction{registration.decisionReason ? `: ${registration.decisionReason}` : ""}. It
          comes back when they resubmit.
        </p>
      )}
      {status === "REJECTED" && <p className="text-sm">Rejected{registration.decisionReason ? `: ${registration.decisionReason}` : ""}.</p>}
      {status === "APPROVED" && <p className="text-sm">Approved. Manage the school below.</p>}
    </div>
  );
}

/** Exported for the lifecycle panel, which shows the same notice after appointing. */
export { InvitationNotice };
