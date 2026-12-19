"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import type { ImportView } from "./types";

export function ImportActions({ schoolId, job, canApprove, canManage }: { schoolId: string; job: ImportView; canApprove: boolean; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  const [confirmed, setConfirmed] = useState(false);
  const url = `/schools/${schoolId}/imports/${job.id}`;
  const open = !["COMPLETED", "COMPLETED_WITH_ERRORS", "CANCELLED"].includes(job.status);
  const { create = 0, update = 0, skip = 0, invalid = 0, conflict = 0, review = 0 } = job.summary;
  const left = invalid + conflict + review;

  return (
    <div className="flex flex-col gap-3">
      {error && <Alert tone="error">{error}</Alert>}
      {job.status === "READY_FOR_REVIEW" && canApprove && (
        <div className="flex flex-col gap-2 rounded-lg border border-foreground/15 p-4 text-sm">
          <p>
            Approving will create <strong>{create}</strong>, update <strong>{update}</strong> and skip <strong>{skip}</strong> record(s).
            {left > 0 && <> <strong>{left}</strong> row(s) with problems will not be imported.</>}
          </p>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            I have checked the preview and want these records written
          </label>
          <div><Button disabled={!confirmed || busy !== null} onClick={() => run("approve", `${url}/approve`, { json: { revision: job.revision, confirm: true } })}>Approve and import</Button></div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {job.status === "FAILED" && canApprove && <Button disabled={busy !== null} onClick={() => run("retry", `${url}/retry`)}>Retry</Button>}
        {open && canManage && (
          <Button variant="secondary" disabled={busy !== null} onClick={() => run("cancel", `${url}/cancel`)}>Cancel import</Button>
        )}
      </div>
      {open && job.processedRows > 0 && <p className="text-xs text-foreground/60">Cancelling stops further rows. Records already written stay.</p>}
    </div>
  );
}
