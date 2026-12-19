"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { api } from "@/lib/api-client";
import { OUTCOME_LABEL } from "@/lib/labels";
import type { ProgressionBatch, ProgressionOutcome, ProgressionPreview } from "@/lib/types";

type Row = { outcome: ProgressionOutcome | ""; targetUnitId: string };

/**
 * Bulk progression in three steps: the proposal for a class, individual
 * adjustments, then a review of the whole operation before it is confirmed.
 * The server applies every decision or none.
 */
export function ProgressionWizard({ schoolId, preview, sourceUnitId }: { schoolId: string; preview: ProgressionPreview; sourceUnitId?: string }) {
  const router = useRouter();
  const csrf = useCsrfToken();
  const [rows, setRows] = useState<Record<string, Row>>(() =>
    Object.fromEntries(preview.students.map((s) => [s.enrollmentId, { outcome: s.proposed.outcome ?? "", targetUnitId: s.proposed.targetUnitId ?? "" }])),
  );
  const [reviewing, setReviewing] = useState(false);
  const [note, setNote] = useState("");
  const [effectiveOn, setEffectiveOn] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<ProgressionBatch | null>(null);

  const chosen = preview.students.filter((s) => !s.blocked && rows[s.enrollmentId]?.outcome);
  const unitName = (id: string) => preview.targetUnits.find((u) => u.id === id)?.name ?? "";
  const needsTarget = chosen.some((s) => ["PROMOTE", "REPEAT"].includes(rows[s.enrollmentId].outcome));
  const set = (id: string, patch: Partial<Row>) => setRows((r) => ({ ...r, [id]: { ...r[id], ...patch } }));
  const counts = chosen.reduce<Record<string, number>>((acc, s) => ({ ...acc, [rows[s.enrollmentId].outcome]: (acc[rows[s.enrollmentId].outcome] ?? 0) + 1 }), {});
  const select = "h-9 rounded-md border border-foreground/25 bg-transparent px-2 text-sm";

  async function confirm() {
    setBusy(true);
    setProblems([]);
    const result = await api<ProgressionBatch>(`/schools/${schoolId}/progression`, {
      method: "POST",
      csrfToken: csrf,
      json: {
        sourceYearId: preview.sourceYear.id,
        sourceUnitId,
        targetYearId: preview.targetYear?.id,
        note: note.trim() || undefined,
        effectiveOn: effectiveOn || undefined,
        decisions: chosen.map((s) => ({ enrollmentId: s.enrollmentId, outcome: rows[s.enrollmentId].outcome, targetUnitId: rows[s.enrollmentId].targetUnitId || undefined })),
      },
    });
    setBusy(false);
    if (!result.ok) {
      const lines = Array.isArray(result.error.message) ? result.error.message : result.error.message ? [result.error.message] : [];
      setProblems(lines.length ? lines.map((l) => l.replace(/^[\w.]+: /, "")) : [result.message]);
      setReviewing(false);
      return;
    }
    setDone(result.data);
    router.refresh();
  }

  if (done) {
    return (
      <Section title="Progression recorded" description={`${done.studentCount} student(s), by ${done.performedBy}.`}>
        <ul aria-label="Results" className="divide-y divide-foreground/10 text-sm">
          {done.transitions.map((t) => (
            <li key={t.id} className="py-1.5">
              {t.student} · {OUTCOME_LABEL[{ PROMOTED: "PROMOTE", REPEATED: "REPEAT", TRANSFERRED: "TRANSFER", WITHDRAWN: "WITHDRAW", GRADUATED: "GRADUATE" }[t.outcome] ?? t.outcome] ?? t.outcome}
              {t.toUnit && ` → ${t.toUnit}`}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm"><Link className="underline" href={`/${schoolId}/progression`}>Start another</Link></p>
      </Section>
    );
  }

  if (preview.students.length === 0) return <Alert tone="info">No active students are enrolled in {preview.sourceYear.name} for this selection.</Alert>;

  return (
    <div className="flex flex-col gap-4">
      {problems.length > 0 && (
        <Alert tone="error">
          <p className="font-medium">Nothing was changed. Fix these and try again:</p>
          <ul aria-label="Problems" className="mt-1 list-disc pl-5">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
        </Alert>
      )}
      {!reviewing ? (
        <Section title="Proposed outcomes" description="Each student can have a different outcome. Students already enrolled in the target year are left out.">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Proposed progression</caption>
              <thead className="border-b border-foreground/10 text-foreground/70">
                <tr><th scope="col" className="px-2 py-2 font-medium">Student</th><th scope="col" className="px-2 py-2 font-medium">Now in</th><th scope="col" className="px-2 py-2 font-medium">Outcome</th><th scope="col" className="px-2 py-2 font-medium">Moves to</th></tr>
              </thead>
              <tbody className="divide-y divide-foreground/10">
                {preview.students.map((s) => {
                  const r = rows[s.enrollmentId];
                  const continues = r.outcome === "PROMOTE" || r.outcome === "REPEAT";
                  return (
                    <tr key={s.enrollmentId}>
                      <td className="px-2 py-2">{s.name}{s.admissionNumber && <span className="block text-xs text-foreground/60">{s.admissionNumber}</span>}</td>
                      <td className="px-2 py-2">{s.unit.name}</td>
                      <td className="px-2 py-2">
                        {s.blocked ? (
                          <Badge tone="warn">{s.blocked}</Badge>
                        ) : (
                          <select aria-label={`Outcome for ${s.name}`} className={select} value={r.outcome} onChange={(e) => set(s.enrollmentId, { outcome: e.target.value as Row["outcome"], targetUnitId: e.target.value === "PROMOTE" || e.target.value === "REPEAT" ? r.targetUnitId : "" })}>
                            <option value="">Leave as is</option>
                            {Object.entries(OUTCOME_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select>
                        )}
                      </td>
                      <td className="px-2 py-2">
                        {continues && !s.blocked && (
                          <select aria-label={`Class for ${s.name}`} className={select} value={r.targetUnitId} onChange={(e) => set(s.enrollmentId, { targetUnitId: e.target.value })}>
                            <option value="">Choose a class</option>
                            {preview.targetUnits.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                          </select>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="mt-4 flex items-center gap-3">
            <Button disabled={chosen.length === 0 || (needsTarget && !preview.targetYear)} onClick={() => (setProblems([]), setReviewing(true))}>Review</Button>
            <span className="text-sm text-foreground/70">{chosen.length} of {preview.students.length} students selected</span>
          </div>
        </Section>
      ) : (
        <Section title="Review" description="Nothing has changed yet. Confirming applies all of these together.">
          <p className="text-sm">
            From <strong>{preview.sourceYear.name}</strong>{preview.targetYear && <> to <strong>{preview.targetYear.name}</strong></>}.{" "}
            {Object.entries(counts).map(([o, n]) => `${n} ${OUTCOME_LABEL[o].toLowerCase()}`).join(", ")}.
          </p>
          <ul aria-label="Review" className="my-3 divide-y divide-foreground/10 text-sm">
            {chosen.map((s) => {
              const r = rows[s.enrollmentId];
              return (
                <li key={s.enrollmentId} className="py-1.5">
                  {s.name}: {OUTCOME_LABEL[r.outcome]}{r.targetUnitId && ` (${s.unit.name} → ${unitName(r.targetUnitId)})`}
                </li>
              );
            })}
          </ul>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField id="progress-date" label="Effective date" type="date" value={effectiveOn} onChange={(e) => setEffectiveOn(e.target.value)} hint="Defaults to today." />
            <TextField id="progress-note" label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="mt-4 flex gap-2">
            <Button disabled={busy} onClick={confirm}>{busy ? "Applying…" : "Confirm progression"}</Button>
            <Button variant="secondary" disabled={busy} onClick={() => setReviewing(false)}>Back</Button>
          </div>
        </Section>
      )}
    </div>
  );
}
