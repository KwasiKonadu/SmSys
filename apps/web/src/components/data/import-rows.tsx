"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import type { ImportRow } from "./types";

const OUTCOMES: Record<string, [string, "good" | "info" | "warn" | "bad" | "neutral"]> = {
  CREATE: ["Will create", "good"],
  UPDATE: ["Will update", "info"],
  SKIP: ["Will be skipped", "neutral"],
  INVALID: ["Invalid", "bad"],
  CONFLICT: ["Conflict", "bad"],
  REVIEW: ["Needs a decision", "warn"],
  PENDING: ["Checking", "neutral"],
  CREATED: ["Created", "good"],
  UPDATED: ["Updated", "info"],
  SKIPPED: ["Skipped", "neutral"],
  FAILED: ["Failed", "bad"],
};

export function ImportRows({ schoolId, importId, rows, editable }: { schoolId: string; importId: string; rows: ImportRow[]; editable: boolean }) {
  if (rows.length === 0) return <p className="text-sm text-foreground/70">No rows to show.</p>;
  return (
    <ul aria-label="Rows" className="divide-y divide-foreground/10 rounded-lg border border-foreground/15">
      {rows.map((row) => <Row key={row.number} url={`/schools/${schoolId}/imports/${importId}/rows/${row.number}`} row={row} editable={editable} />)}
    </ul>
  );
}

function Row({ url, row, editable }: { url: string; row: ImportRow; editable: boolean }) {
  const { run, busy, error } = useMutation();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [label, tone] = OUTCOMES[row.result ?? row.action ?? row.status] ?? [row.status, "neutral"];
  const send = (json: object) => run("row", url, { method: "PATCH", json });
  const candidates = row.messages.flatMap((m) => m.candidates ?? []);
  const skipped = row.decision?.action === "SKIP";

  return (
    <li aria-label={`Line ${row.number}`} className="flex flex-col gap-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Line {row.number}</span>
        <Badge tone={tone}>{label}</Badge>
        <span className="text-foreground/70">{Object.values(row.values).filter(Boolean).slice(0, 5).join(" · ")}</span>
      </div>
      {row.messages.map((m) => <p key={m.text}>{m.text}</p>)}
      {error && <Alert tone="error">{error}</Alert>}
      {editable && (
        <div className="flex flex-wrap gap-2">
          {row.status === "REVIEW" && (
            <>
              {candidates.map((c) => <Button key={c.id} variant="secondary" disabled={busy !== null} onClick={() => send({ decision: { action: "USE", id: c.id } })}>Same as {c.label}</Button>)}
              <Button variant="secondary" disabled={busy !== null} onClick={() => send({ decision: { action: "CREATE" } })}>A different person: create</Button>
            </>
          )}
          {skipped ? (
            <Button variant="secondary" disabled={busy !== null} onClick={() => send({ decision: null })}>Include again</Button>
          ) : (
            <Button variant="secondary" disabled={busy !== null} onClick={() => send({ decision: { action: "SKIP" } })}>Leave out</Button>
          )}
          <Button variant="secondary" onClick={() => setOpen(!open)} aria-expanded={open}>Correct values</Button>
        </div>
      )}
      {editable && open && (
        <form
          aria-label={`Correct line ${row.number}`}
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!Object.keys(values).length) return setOpen(false);
            if ((await send({ values })).ok) { setValues({}); setOpen(false); }
          }}
        >
          {Object.entries(row.values).map(([header, value], i) => (
            <TextField key={header} id={`row-${row.number}-${i}`} label={header} value={values[header] ?? value} onChange={(e) => setValues((now) => ({ ...now, [header]: e.target.value }))} />
          ))}
          <div><Button type="submit" disabled={busy !== null}>Save correction</Button></div>
        </form>
      )}
    </li>
  );
}
