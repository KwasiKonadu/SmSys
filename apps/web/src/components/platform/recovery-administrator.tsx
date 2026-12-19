"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";

/** For a school with nobody able to take over: invite another administrator, then transfer to them. */
export function RecoveryAdministrator({ schoolId }: { schoolId: string }) {
  const { run, busy, error, fields } = useMutation();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [link, setLink] = useState("");

  return (
    <Section title="Recovery administrator" description="Use only when the primary administrator is unavailable and no member can take over. Confirm the person’s identity with the school first.">
      <form
        noValidate
        className="flex max-w-sm flex-col gap-3 text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          const result = await run<{ invitationToken: string }>("recover", `/platform/schools/${schoolId}/recovery-administrator`, { json: { fullName, email } });
          if (result.ok) setLink(`${window.location.origin}/invitation?token=${result.data.invitationToken}`);
        }}
      >
        {link && (
          <Alert tone="warn">
            Give this link to them now. It is shown only once.
            <input readOnly value={link} aria-label="Recovery invitation link" onFocus={(e) => e.currentTarget.select()} className="mt-2 w-full rounded-md border border-foreground/25 bg-background px-2 py-1.5 font-mono text-xs" />
          </Alert>
        )}
        <TextField id="recovery-name" label="Full name" value={fullName} onChange={(e) => setFullName(e.target.value)} error={fields.fullName} />
        <TextField id="recovery-email" label="Email address" type="email" value={email} onChange={(e) => setEmail(e.target.value)} error={fields.email} />
        {error && <Alert tone="error">{error}</Alert>}
        <Button type="submit" variant="secondary" disabled={busy !== null || !fullName || !email}>
          Create recovery invitation
        </Button>
      </form>
    </Section>
  );
}
