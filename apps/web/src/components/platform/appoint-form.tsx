"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/text-field";

export type AdministratorChoice =
  | { kind: "registrant" }
  | { kind: "person"; fullName: string; email: string };

/**
 * Chooses the primary school administrator: the person who registered the
 * school (when they have an account), or someone else, who then receives an
 * invitation. `defaults` is what the registration proposed.
 */
export function AppointForm({
  registrantAccount,
  defaults,
  submitLabel,
  pending,
  onSubmit,
}: {
  registrantAccount: { fullName: string; email: string } | null;
  defaults: { name: string | null; email: string | null };
  submitLabel: string;
  pending: boolean;
  onSubmit: (choice: AdministratorChoice) => void;
}) {
  const proposedIsRegistrant = !!registrantAccount && registrantAccount.email === defaults.email?.trim().toLowerCase();
  const [kind, setKind] = useState<"registrant" | "person">(registrantAccount && (proposedIsRegistrant || !defaults.email) ? "registrant" : "person");
  const [fullName, setFullName] = useState(defaults.name ?? "");
  const [email, setEmail] = useState(defaults.email ?? "");
  const [error, setError] = useState<string | null>(null);

  function submit() {
    if (kind === "registrant") return onSubmit({ kind });
    if (fullName.trim().length < 2) return setError("Enter the administrator's full name");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError("Enter a valid email address");
    setError(null);
    onSubmit({ kind, fullName: fullName.trim(), email: email.trim() });
  }

  return (
    <div className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="mb-1 font-medium">Primary school administrator</legend>
        {registrantAccount && (
          <label className="flex items-start gap-2">
            <input type="radio" name="admin-kind" checked={kind === "registrant"} onChange={() => setKind("registrant")} className="mt-1" />
            <span>
              The registrant: {registrantAccount.fullName} ({registrantAccount.email}). They have access immediately.
            </span>
          </label>
        )}
        <label className="flex items-start gap-2">
          <input type="radio" name="admin-kind" checked={kind === "person"} onChange={() => setKind("person")} className="mt-1" />
          <span>Someone else. They receive a one-time invitation and set up their own sign-in.</span>
        </label>
      </fieldset>
      {kind === "person" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField id="admin-name" label="Full name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
          <TextField id="admin-email" label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div>
        <Button onClick={submit} disabled={pending}>
          {pending ? "Working…" : submitLabel}
        </Button>
      </div>
    </div>
  );
}
