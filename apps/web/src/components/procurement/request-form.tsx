"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { PanelFooter } from "@/components/ui/side-panel";
import { TextField } from "@/components/ui/text-field";
import { PRIORITY, type ProcurementRequest } from "./request-types";

/**
 * What a request is for and when it is needed. Without `request` it starts a new draft and opens it, where the
 * items are added; with one it changes that draft.
 */
export function RequestForm({ schoolId, slug, departments, request, done }: { schoolId: string; slug: string; departments: { id: string; name: string }[]; request?: ProcurementRequest; done?: () => void }) {
  const router = useRouter();
  const { run, busy, error, fields } = useMutation();
  const [reason, setReason] = useState(request?.reason ?? "");
  const [priority, setPriority] = useState<string>(request?.priority ?? "NORMAL");
  const [neededBy, setNeededBy] = useState(request?.neededBy ?? "");
  const [departmentId, setDepartmentId] = useState(request?.department?.id ?? "");
  const base = `/schools/${schoolId}/procurement/requests`;
  // The draft's own department stays listed even if it can no longer be used, so saving does not silently drop it.
  const offered = request?.department && !departments.some((d) => d.id === request.department!.id) ? [...departments, request.department] : departments;

  async function save() {
    const json = { reason, priority, neededBy: neededBy || null, departmentId: departmentId || null };
    if (request) {
      if ((await run("save", `${base}/${request.id}`, { method: "PATCH", json: { ...json, expectedUpdatedAt: request.updatedAt } })).ok) done?.();
      return;
    }
    const made = await run<{ id: string }>("save", base, { json, refresh: false });
    if (made.ok) router.push(`/${slug}/procurement/requests/${made.data.id}`);
  }

  return (
    <form noValidate aria-label={request ? "Request details" : "New request"} className="flex flex-1 flex-col gap-4" onSubmit={(event) => (event.preventDefault(), void save())}>
      {error && <Alert tone="error">{error}</Alert>}
      <TextAreaField id="request-reason" label="Reason for the request" value={reason} onChange={(e) => setReason(e.target.value)} error={fields.reason} />
      <SelectField id="request-priority" label="Priority" value={priority} onChange={(e) => setPriority(e.target.value)} options={PRIORITY} error={fields.priority} />
      <TextField id="request-needed-by" label="Needed by (optional)" type="date" value={neededBy} onChange={(e) => setNeededBy(e.target.value)} error={fields.neededBy} />
      {offered.length > 0 && (
        <SelectField id="request-department" label="Department (optional)" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} options={Object.fromEntries(offered.map((d) => [d.id, d.name]))} placeholder="No department" error={fields.departmentId} />
      )}
      {request ? (
        <PanelFooter><Button type="submit" disabled={busy !== null}>{busy ? "Saving…" : "Save draft"}</Button></PanelFooter>
      ) : (
        <div><Button type="submit" disabled={busy !== null}>{busy ? "Saving…" : "Save draft and add items"}</Button></div>
      )}
    </form>
  );
}
