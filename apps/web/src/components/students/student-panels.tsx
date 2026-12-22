"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { STUDENT_STATUS } from "@/lib/labels";
import type { StudentProfile } from "@/lib/types";

/** Moves the student between statuses. Leaving can end the running enrolment in the same step; archiving keeps everything. */
export function StudentStatusPanel({
  schoolId,
  student,
}: {
  schoolId: string;
  student: StudentProfile;
}) {
  const { run, busy, error, fields } = useMutation();
  const [status, setStatus] = useState("");
  const [reason, setReason] = useState("");
  const [endEnrollments, setEndEnrollments] = useState(false);
  const [done, setDone] = useState(false);
  const options = Object.fromEntries(
    Object.entries(STUDENT_STATUS).filter(
      ([key]) => key !== student.status && key !== "DRAFT",
    ),
  );
  const leaving = ["GRADUATED", "WITHDRAWN", "TRANSFERRED"].includes(status);
  const running = student.currentEnrollments.length;
  const archived = student.status === "ARCHIVED";

  return (
    <Section title="Status">
      <form
        noValidate
        aria-label="Change status"
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setDone(false);
          const result = await run(
            "status",
            `/schools/${schoolId}/students/${student.id}/status`,
            {
              json: {
                status,
                reason: reason.trim() || undefined,
                endEnrollments,
                expectedUpdatedAt: student.updatedAt,
              },
            },
          );
          if (result.ok) {
            setDone(true);
            setStatus("");
            setReason("");
            setEndEnrollments(false);
          }
        }}
      >
        {error && <Alert tone="error">{error}</Alert>}
        {done && <Alert tone="good">Status changed.</Alert>}
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-48 flex-1">
            <SelectField
              id="new-status"
              label={archived ? "Restore as" : "Change status to"}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              options={
                archived ? { ACTIVE: "Active", INACTIVE: "Inactive" } : options
              }
              error={fields.status}
            />
          </div>
          <Button type="submit" disabled={status === "" || busy !== null}>
            {busy ? "Saving…" : "Change status"}
          </Button>
        </div>
        {status !== "" && (
          <TextAreaField
            id="status-reason"
            label="Reason (optional)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            error={fields.reason}
          />
        )}
        {leaving && running > 0 && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={endEnrollments}
              onChange={(e) => setEndEnrollments(e.target.checked)}
            />
            End the {running} running enrolment(s) as part of this change
          </label>
        )}
      </form>
    </Section>
  );
}

export function StudentPhotoPanel({
  schoolId,
  student,
  canManage,
}: {
  schoolId: string;
  student: StudentProfile;
  canManage: boolean;
}) {
  const { run, busy, error } = useMutation();
  const base = `/schools/${schoolId}/students/${student.id}/photo`;
  return (
    <Section title="Photograph">
      <div className="flex flex-wrap items-center gap-4">
        {student.photo ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by the authenticated API
          <img
            src={`/api${base}?v=${encodeURIComponent(student.photo.updatedAt)}`}
            alt={`Photograph of ${student.name}`}
            className="h-24 w-24 rounded object-cover"
          />
        ) : (
          <p className="text-sm text-muted-foreground">No photograph.</p>
        )}
        {canManage && student.status !== "ARCHIVED" && (
          <div className="flex flex-col gap-2">
            <label
              htmlFor="photo-file"
              className="text-xs font-medium text-muted-foreground"
            >
              {student.photo ? "Replace photograph" : "Upload photograph"}
            </label>
            <input
              id="photo-file"
              type="file"
              accept="image/png,image/jpeg"
              disabled={busy !== null}
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file)
                  await run("photo", base, {
                    method: "PUT",
                    body: file,
                    contentType: file.type,
                  });
              }}
            />
            <p className="text-xs text-muted-foreground">
              PNG or JPEG, up to 1 MiB.
            </p>
            {student.photo && (
              <Button
                variant="secondary"
                disabled={busy !== null}
                onClick={() => run("remove-photo", base, { method: "DELETE" })}
              >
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
