"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { STAFF_STATUS } from "@/lib/labels";
import type { StaffProfile } from "@/lib/types";

/** Active, inactive, left or archived. Leaving can end the person's open teaching in the same step. */
export function StatusPanel({ schoolId, staff }: { schoolId: string; staff: StaffProfile }) {
  const { run, busy, error, fields } = useMutation();
  const [status, setStatus] = useState("");
  const [reason, setReason] = useState("");
  const [dateLeft, setDateLeft] = useState("");
  const [endAssignments, setEndAssignments] = useState(false);
  const [done, setDone] = useState(false);
  const options = Object.fromEntries(Object.entries(STAFF_STATUS).filter(([key]) => key !== staff.status));
  const leaving = status !== "" && status !== "ACTIVE";

  return (
    <Section title="Status" description="Archiving keeps the record and its history; nothing is deleted.">
      <form
        noValidate
        aria-label="Change status"
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setDone(false);
          const result = await run(`status`, `/schools/${schoolId}/staff/${staff.id}/status`, {
            json: { status, reason: reason.trim() || undefined, dateLeft: status === "LEFT" && dateLeft ? dateLeft : undefined, endAssignments, expectedUpdatedAt: staff.updatedAt },
          });
          if (result.ok) {
            setDone(true);
            setStatus("");
            setReason("");
            setEndAssignments(false);
          }
        }}
      >
        {error && <Alert tone="error">{error}</Alert>}
        {done && <Alert tone="good">Status changed.</Alert>}
        <SelectField id="new-status" label="Change status to" value={status} onChange={(e) => setStatus(e.target.value)} options={options} error={fields.status} />
        {status === "LEFT" && <TextField id="date-left" label="Date left" type="date" value={dateLeft} onChange={(e) => setDateLeft(e.target.value)} error={fields.dateLeft} />}
        {status !== "" && <TextAreaField id="status-reason" label="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} error={fields.reason} />}
        {leaving && staff.openAssignments > 0 && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={endAssignments} onChange={(e) => setEndAssignments(e.target.checked)} />
            End the {staff.openAssignments} open teaching assignment(s) as part of this change
          </label>
        )}
        <div>
          <Button type="submit" disabled={status === "" || busy !== null}>
            {busy ? "Saving…" : "Change status"}
          </Button>
        </div>
      </form>
    </Section>
  );
}

/** Links the record to an existing account of a school member, or removes the link. Accounts are never created here. */
export function AccountPanel({ schoolId, staff, candidates, canManage }: { schoolId: string; staff: StaffProfile; candidates: { id: string; fullName: string; email: string }[]; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  const [userId, setUserId] = useState("");
  return (
    <Section title="Login account" description="A staff record does not need an account. Link one only for people who sign in.">
      <div className="flex flex-col gap-4">
        {error && <Alert tone="error">{error}</Alert>}
        {staff.account ? (
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <p>
              Linked to <strong>{staff.account.fullName}</strong> ({staff.account.email})
              {staff.account.userStatus !== "ACTIVE" && <span className="text-muted-foreground"> · account {staff.account.userStatus.toLowerCase()}</span>}
            </p>
            {canManage && (
              <Button variant="secondary" disabled={busy !== null} onClick={() => run("unlink", `/schools/${schoolId}/staff/${staff.id}/account`, { method: "DELETE" })}>
                Unlink account
              </Button>
            )}
          </div>
        ) : canManage ? (
          <form
            noValidate
            aria-label="Link an account"
            className="flex flex-wrap items-end gap-3"
            onSubmit={async (event) => {
              event.preventDefault();
              const result = await run("link", `/schools/${schoolId}/staff/${staff.id}/account`, { method: "PUT", json: { userId } });
              if (result.ok) setUserId("");
            }}
          >
            <SelectField id="account-user" label="School member" value={userId} onChange={(e) => setUserId(e.target.value)} placeholder={candidates.length ? "Choose a member…" : "No members available"} options={Object.fromEntries(candidates.map((c) => [c.id, `${c.fullName} (${c.email})`]))} />
            <Button type="submit" disabled={!userId || busy !== null} className="mb-px">
              Link account
            </Button>
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">No account is linked.</p>
        )}
      </div>
    </Section>
  );
}

export function DepartmentsPanel({ schoolId, staff, departments, canManage }: { schoolId: string; staff: StaffProfile; departments: { id: string; name: string; status: string }[]; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  const [selected, setSelected] = useState<string[]>(staff.departments.map((d) => d.id));
  const [saved, setSaved] = useState(false);
  const shown = departments.filter((d) => d.status === "ACTIVE" || selected.includes(d.id));
  return (
    <Section title="Departments" description="A person may belong to several departments.">
      <form
        noValidate
        aria-label="Departments"
        className="flex flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          setSaved(false);
          const result = await run("departments", `/schools/${schoolId}/staff/${staff.id}/departments`, { method: "PUT", json: { departmentIds: selected } });
          if (result.ok) setSaved(true);
        }}
      >
        {error && <Alert tone="error">{error}</Alert>}
        {saved && <Alert tone="good">Departments saved.</Alert>}
        {shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">The school has no departments yet.</p>
        ) : (
          <div className="flex flex-wrap gap-4">
            {shown.map((d) => (
              <label key={d.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" disabled={!canManage} checked={selected.includes(d.id)} onChange={(e) => (setSaved(false), setSelected((s) => (e.target.checked ? [...s, d.id] : s.filter((i) => i !== d.id))))} />
                {d.name}
              </label>
            ))}
          </div>
        )}
        {canManage && shown.length > 0 && (
          <div>
            <Button type="submit" disabled={busy !== null}>
              Save departments
            </Button>
          </div>
        )}
      </form>
    </Section>
  );
}

export function PhotoPanel({ schoolId, staff, canManage }: { schoolId: string; staff: StaffProfile; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  return (
    <Section title="Photograph">
      <div className="flex flex-wrap items-center gap-4">
        {staff.photo ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by the authenticated API
          <img src={`/api/schools/${schoolId}/staff/${staff.id}/photo?v=${encodeURIComponent(staff.photo.updatedAt)}`} alt={`Photograph of ${staff.name}`} className="h-24 w-24 rounded object-cover" />
        ) : (
          <p className="text-sm text-muted-foreground">No photograph.</p>
        )}
        {canManage && (
          <div className="flex flex-col gap-2">
            <label htmlFor="photo-file" className="text-xs font-medium text-muted-foreground">
              {staff.photo ? "Replace photograph" : "Upload photograph"}
            </label>
            <input
              id="photo-file"
              type="file"
              accept="image/png,image/jpeg"
              disabled={busy !== null}
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) await run("photo", `/schools/${schoolId}/staff/${staff.id}/photo`, { method: "PUT", body: file, contentType: file.type });
              }}
            />
            <p className="text-xs text-muted-foreground">PNG or JPEG, up to 1 MiB.</p>
            {staff.photo && (
              <Button variant="secondary" disabled={busy !== null} onClick={() => run("remove-photo", `/schools/${schoolId}/staff/${staff.id}/photo`, { method: "DELETE" })}>
                Remove photograph
              </Button>
            )}
          </div>
        )}
      </div>
      {error && (
        <div className="mt-3">
          <Alert tone="error">{error}</Alert>
        </div>
      )}
    </Section>
  );
}
