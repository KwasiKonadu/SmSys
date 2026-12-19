"use client";

import { useState } from "react";
import { Moment } from "@/components/moment";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";

export interface TransferView {
  primaryAdministrator: { fullName: string; email: string } | null;
  youArePrimaryAdministrator: boolean;
  pending: { id: string; to: { fullName: string; email: string }; keepAdministratorRole: boolean; expiresAt: string } | null;
  candidates: { membershipId: string; fullName: string; email: string; emailVerified: boolean }[];
}

/** Used by the primary administrator, and by the platform as the recovery path when they are unavailable. */
export function AdminTransfer({ path, view }: { path: string; view: TransferView }) {
  const { run, busy, error } = useMutation();
  const [membershipId, setMembershipId] = useState("");
  const [keep, setKeep] = useState(true);
  const eligible = view.candidates.filter((c) => c.emailVerified);

  return (
    <Section title="Primary administrator" description={view.primaryAdministrator ? `${view.primaryAdministrator.fullName} (${view.primaryAdministrator.email})` : "Not yet appointed"}>
      <div className="flex flex-col gap-3 text-sm">
        {view.pending ? (
          <>
            <Alert tone="warn">
              Waiting for <strong>{view.pending.to.fullName}</strong> to accept, until <Moment value={view.pending.expiresAt} />. Nothing changes before then.
            </Alert>
            <Button variant="secondary" className="self-start" disabled={busy !== null} onClick={() => run("cancel", path, { method: "DELETE" })}>
              Cancel the transfer
            </Button>
          </>
        ) : (
          <>
            <SelectField
              id="transfer-to"
              label="Transfer administration to"
              value={membershipId}
              onChange={(e) => setMembershipId(e.target.value)}
              options={Object.fromEntries(eligible.map((c) => [c.membershipId, `${c.fullName} (${c.email})`]))}
              hint="Only active members with a verified email address can receive it. They must accept."
            />
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
              <span>The current administrator keeps the administrator role after the transfer</span>
            </label>
            <Button className="self-start" disabled={busy !== null || !membershipId} onClick={() => run("start", path, { json: { membershipId, keepAdministratorRole: keep } })}>
              Offer the transfer
            </Button>
          </>
        )}
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Section>
  );
}
