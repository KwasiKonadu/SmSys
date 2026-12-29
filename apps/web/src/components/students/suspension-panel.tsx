"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TextAreaField } from "@/components/ui/fields";
import { Popup } from "@/components/ui/popup";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { dateOnly } from "@/lib/labels";
import type { Suspension } from "@/lib/types";

const STATE: Record<Suspension["state"], { label: string; tone: "bad" | "warn" | "neutral" }> = {
  CURRENT: { label: "Suspended now", tone: "bad" },
  UPCOMING: { label: "Starts later", tone: "warn" },
  ENDED: { label: "Ended", tone: "neutral" },
  LIFTED: { label: "Lifted", tone: "neutral" },
};

/** A student's suspensions: suspending tells the student and the primary guardian; a suspension can be lifted early. */
export function SuspensionPanel({ schoolId, studentId, items, canManage }: { schoolId: string; studentId: string; items: Suspension[]; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  const base = `/schools/${schoolId}/students/${studentId}/suspensions`;
  const open = items.some((s) => s.state === "CURRENT" || s.state === "UPCOMING");
  return (
    <Section
      title="Suspension"
      description="Suspending a student sends a message to the student and the primary guardian."
      actions={canManage && !open && (
        <Popup small variant="secondary" trigger="Suspend student" title="Suspend student" description="The student and the primary guardian are told the dates. The reason stays in the school's records.">
          {(close) => <SuspendForm base={base} done={close} />}
        </Popup>
      )}
    >
      {error && <Alert tone="error">{error}</Alert>}
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Never suspended.</p>
      ) : (
        <div className="table-card">
          <table aria-label="Suspensions" className="w-full text-left text-sm">
            <thead><tr><th>From</th><th>Until</th><th>Reason</th><th>State</th>{canManage && <th><span className="sr-only">Actions</span></th>}</tr></thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id}>
                  <td className="whitespace-nowrap">{dateOnly(s.startsOn)}</td>
                  <td className="whitespace-nowrap">{s.endsOn ? dateOnly(s.endsOn) : "Until lifted"}</td>
                  <td>{s.reason}</td>
                  <td><Badge tone={STATE[s.state].tone}>{STATE[s.state].label}</Badge></td>
                  {canManage && (
                    <td className="text-right">
                      {(s.state === "CURRENT" || s.state === "UPCOMING") && (
                        <Button variant="secondary" className="h-8 px-3" disabled={busy !== null} aria-label={`Lift the suspension from ${dateOnly(s.startsOn)}`} onClick={() => run("lift", `${base}/${s.id}/lift`, { json: {} })}>Lift</Button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function SuspendForm({ base, done }: { base: string; done: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const [reason, setReason] = useState("");
  const [startsOn, setStartsOn] = useState("");
  const [endsOn, setEndsOn] = useState("");
  return (
    <form noValidate aria-label="Suspend student" className="flex flex-col gap-3" onSubmit={async (e) => {
      e.preventDefault();
      const r = await run("suspend", base, { json: { reason, startsOn, endsOn: endsOn || null } });
      if (r.ok) done();
    }}>
      {error && <Alert tone="error">{error}</Alert>}
      <TextAreaField id="suspend-reason" label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} error={fields.reason} />
      <TextField id="suspend-from" label="First day" type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} error={fields.startsOn} />
      <TextField id="suspend-until" label="Last day" type="date" value={endsOn} min={startsOn || undefined} onChange={(e) => setEndsOn(e.target.value)} error={fields.endsOn} hint="Leave empty to suspend until it is lifted." />
      <div><Button type="submit" disabled={busy !== null || !reason.trim() || !startsOn}>{busy === "suspend" ? "Suspending…" : "Suspend"}</Button></div>
    </form>
  );
}
