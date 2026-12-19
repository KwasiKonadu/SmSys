"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TextAreaField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { api } from "@/lib/api-client";
import { formatDate, STAGES, stageTone } from "@/lib/labels";
import type { Appointment, PlatformRegistration } from "@/lib/types";
import { AppointForm, type AdministratorChoice } from "./appoint-form";
import { InvitationNotice } from "./invitation-notice";

/** An approved school: its state, its setup progress, its administrator, and what can change them. */
export function LifecyclePanel({
  registration,
  can,
}: {
  registration: PlatformRegistration;
  can: { manage: boolean; appoint: boolean };
}) {
  const router = useRouter();
  const csrfToken = useCsrfToken();
  const school = registration.school;
  const [reason, setReason] = useState("");
  const [ask, setAsk] = useState<null | "suspend" | "reactivate">(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<Appointment | null>(null);

  if (!school) return null;
  const base = `/platform/schools/${school.id}`;

  async function post(path: string, json: unknown, after?: (data: never) => void) {
    setBusy(true);
    setError(null);
    const result = await api(`${base}${path}`, { method: "POST", json, csrfToken });
    setBusy(false);
    if (!result.ok) return setError(result.fields.reason ?? result.message);
    after?.(result.data as never);
    setAsk(null);
    setReason("");
    router.refresh();
  }

  const { status } = school;
  const blocked = school.setup.items.filter((i) => i.required && !i.complete);
  return (
    <div className="flex flex-col gap-5">
      {issued && <InvitationNotice appointment={issued} onDismiss={() => setIssued(null)} />}
      {error && <Alert tone="error">{error}</Alert>}

      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={stageTone(status)}>{STAGES[status]}</Badge>
        <span className="text-sm text-foreground/70">since {formatDate(school.statusChangedAt)}</span>
      </div>
      {status === "SUSPENDED" && (
        <Alert tone="error">
          Suspended{school.statusReason ? `: ${school.statusReason}` : ""}. Its members cannot use the school until it is
          reactivated, which returns it to {STAGES[school.statusBeforeSuspension ?? "SETUP_IN_PROGRESS"].toLowerCase()}. Nothing has been deleted.
        </Alert>
      )}

      <div>
        <h3 className="text-sm font-medium">Setup</h3>
        <ul className="mt-1 flex flex-col gap-1 text-sm">
          {school.setup.items.map((item) => (
            <li key={item.key} className="flex items-center gap-2">
              <Badge tone={item.complete ? "good" : item.required ? "warn" : "neutral"}>
                {item.complete ? "Done" : item.required ? "To do" : "Recommended"}
              </Badge>
              <span>
                {item.label}
                {!item.complete && item.detail && <span className="block text-foreground/70">{item.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div>
        <h3 className="text-sm font-medium">Primary administrator</h3>
        {school.primaryAdministrator ? (
          <p className="mt-1 text-sm">
            {school.primaryAdministrator.fullName} ({school.primaryAdministrator.email})
          </p>
        ) : school.pendingInvitation ? (
          <p className="mt-1 text-sm">
            Invited: {school.pendingInvitation.fullName} ({school.pendingInvitation.email}), until {formatDate(school.pendingInvitation.expiresAt)}.
            Nobody has taken up the school yet.
          </p>
        ) : (
          <p className="mt-1 text-sm">None appointed.</p>
        )}
        {!school.primaryAdministrator && can.appoint && (
          <details className="mt-3 rounded-md border border-foreground/15 p-3">
            <summary className="cursor-pointer text-sm font-medium">
              {school.pendingInvitation ? "Appoint someone else, or issue a new invitation" : "Appoint an administrator"}
            </summary>
            <div className="mt-3">
              <AppointForm
                registrantAccount={registration.registrantAccount}
                defaults={{ name: school.pendingInvitation?.fullName ?? registration.adminName, email: school.pendingInvitation?.email ?? registration.adminEmail }}
                submitLabel="Appoint"
                pending={busy}
                onSubmit={(choice: AdministratorChoice) => post("/primary-administrator", choice, (data: Appointment) => setIssued(data))}
              />
            </div>
          </details>
        )}
      </div>

      {can.manage && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            {status === "APPROVED" && (
              <Button onClick={() => post("/start-setup", {})} disabled={busy}>
                Start setup
              </Button>
            )}
            {status === "SETUP_IN_PROGRESS" && (
              <Button onClick={() => post("/operational", {})} disabled={busy || !school.setup.complete}>
                Mark operational
              </Button>
            )}
            {status !== "SUSPENDED" && (
              <Button variant="secondary" onClick={() => { setError(null); setAsk(ask === "suspend" ? null : "suspend"); }} disabled={busy}>
                Suspend…
              </Button>
            )}
            {status === "SUSPENDED" && (
              <Button onClick={() => { setError(null); setAsk(ask === "reactivate" ? null : "reactivate"); }} disabled={busy}>
                Reactivate…
              </Button>
            )}
          </div>
          {status === "SETUP_IN_PROGRESS" && blocked.length > 0 && (
            <p className="text-sm text-foreground/70">It can become operational when every setup item above is done.</p>
          )}
          {ask && (
            <div className="flex flex-col gap-3 rounded-md border border-foreground/15 p-4">
              <TextAreaField
                id="lifecycle-reason"
                label={ask === "suspend" ? "Why is the school being suspended?" : "Note (optional)"}
                hint={ask === "suspend" ? "Recorded in the school's history. Members lose access straight away; records are kept." : undefined}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <div>
                <Button
                  onClick={() => post(ask === "suspend" ? "/suspend" : "/reactivate", ask === "suspend" ? { reason: reason.trim() } : reason.trim() ? { reason: reason.trim() } : {})}
                  disabled={busy}
                >
                  {ask === "suspend" ? "Suspend school" : "Reactivate school"}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
