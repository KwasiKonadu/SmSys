"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import type { PaymentMethod } from "@/lib/types";

/** The school's own list of ways money arrives. Methods are switched off, not deleted, so history keeps its names. */
export function PaymentMethodsPanel({ schoolId, methods, canManage }: { schoolId: string; methods: PaymentMethod[]; canManage: boolean }) {
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState("");
  return (
    <Section title="Payment methods" description="How this school receives money. Payments keep the method's name as it was.">
      <div className="flex flex-col gap-3">
        {error && <Alert tone="error">{error}</Alert>}
        <ul aria-label="Payment methods" className="divide-y divide-foreground/10 rounded-md border border-foreground/15">
          {methods.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
              <span>{m.name}</span>
              <span className="flex items-center gap-2">
                <Badge tone={m.status === "ACTIVE" ? "good" : "neutral"}>{m.status === "ACTIVE" ? "In use" : "Switched off"}</Badge>
                {canManage && (
                  <Button variant="secondary" aria-label={`${m.status === "ACTIVE" ? "Switch off" : "Switch on"} ${m.name}`} disabled={busy !== null}
                    onClick={() => run("method", `/schools/${schoolId}/fees/payment-methods/${m.id}`, { method: "PATCH", json: { status: m.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" } })}>
                    {m.status === "ACTIVE" ? "Switch off" : "Switch on"}
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
        {canManage && (
          <form noValidate aria-label="Add payment method" className="flex items-end gap-2" onSubmit={async (e) => { e.preventDefault(); const r = await run("add", `/schools/${schoolId}/fees/payment-methods`, { json: { name } }); if (r.ok) setName(""); }}>
            <TextField id="method-name" label="New payment method" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
            <Button type="submit" disabled={busy !== null || name.trim() === ""}>Add</Button>
          </form>
        )}
      </div>
    </Section>
  );
}
