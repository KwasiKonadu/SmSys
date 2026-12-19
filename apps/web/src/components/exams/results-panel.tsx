"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TextAreaField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { RESULT_STATUS, resultTone } from "@/lib/labels";
import type { ResultBatchView, ResultRowView, ScoreSheetView } from "@/lib/types";

interface Access { review: boolean; approve: boolean; finalize: boolean; correct: boolean; history: boolean }

/**
 * Results of one class and subject. The whole sheet moves through calculate, review, approve and finalize together;
 * what stops it moving is listed. A result that is incomplete shows its reasons and never a total.
 */
export function ResultsPanel({ schoolId, examId, batch, sheet, access }: { schoolId: string; examId: string; batch: ResultBatchView; sheet: ScoreSheetView; access: Access }) {
  const { run, busy, error, problems, fields, clear } = useMutation();
  const base = `/schools/${schoolId}/exams/examinations/${examId}/results`;
  const target = { subjectId: sheet.subject.id, unitId: sheet.unit.id };
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState("");
  const [correcting, setCorrecting] = useState<ResultRowView | null>(null);
  const [component, setComponent] = useState("");
  const [state, setState] = useState<"ENTERED" | "ABSENT" | "EXEMPT">("ENTERED");
  const [score, setScore] = useState("");
  const [why, setWhy] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const total = batch.results.length;
  const count = (s: keyof typeof RESULT_STATUS) => batch.counts[s] ?? 0;
  const ready = total > 0 && batch.problems.length === 0;
  const step = async (action: string, label: string) => { setNotice(null); const r = await run(label, `${base}/${action}`, { json: target }); if (r.ok) setNotice(`Done: ${label}.`); };

  async function sendBack(e: React.FormEvent) {
    e.preventDefault();
    const r = await run("return", `${base}/return`, { json: { ...target, reason } });
    if (r.ok) { setReturning(false); setReason(""); }
  }
  async function correct(e: React.FormEvent) {
    e.preventDefault();
    if (!correcting) return;
    const r = await run("correct", `/schools/${schoolId}/exams/results/${correcting.id}/corrections`, { json: { componentId: component, state, ...(state === "ENTERED" ? { score } : {}), reason: why } });
    if (r.ok) { setCorrecting(null); setWhy(""); setScore(""); setNotice("Correction recorded. The original values are kept in the history."); }
  }

  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-2xl font-semibold">Results · {sheet.subject.name} · {sheet.unit.name}</h1>
      <p className="-mt-3 text-sm text-foreground/70">{sheet.examination.name}. Drafts are not final: only finalized results are final.</p>
      <div className="flex flex-wrap gap-2" aria-label="Status counts">
        {(Object.keys(RESULT_STATUS) as (keyof typeof RESULT_STATUS)[]).filter(count).map((s) => <Badge key={s} tone={resultTone(s)}>{RESULT_STATUS[s]}: {count(s)}</Badge>)}
        {total === 0 && <span className="text-sm text-foreground/70">Nothing has been calculated yet.</span>}
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      {problems.length > 0 && <Alert tone="warn"><ul className="list-disc pl-5">{problems.map((p) => <li key={p}>{p}</li>)}</ul></Alert>}
      {notice && <Alert tone="good">{notice}</Alert>}
      {batch.problems.length > 0 && <Alert tone="warn"><p className="font-medium">Before these results can move on:</p><ul className="list-disc pl-5">{batch.problems.map((p) => <li key={p}>{p}</li>)}</ul></Alert>}

      <div className="flex flex-wrap gap-2">
        {access.review && <Button variant="secondary" disabled={busy !== null || sheet.examination.status === "DRAFT"} onClick={() => step("calculate", "Calculate")}>{busy === "Calculate" ? "Calculating…" : "Calculate"}</Button>}
        {access.review && <Button disabled={busy !== null || !ready || count("CALCULATED") === 0} onClick={() => step("review", "Send for review")}>Send for review</Button>}
        {access.approve && <Button disabled={busy !== null || !ready || count("UNDER_REVIEW") === 0} onClick={() => step("approve", "Approve")}>Approve</Button>}
        {access.finalize && <Button disabled={busy !== null || !ready || count("APPROVED") === 0} onClick={() => step("finalize", "Finalize")}>Finalize</Button>}
        {access.review && (count("UNDER_REVIEW") > 0 || count("APPROVED") > 0) && <Button variant="secondary" disabled={busy !== null} onClick={() => { clear(); setReturning(true); }}>Send back</Button>}
      </div>

      {returning && (
        <form noValidate aria-label="Send back" className="flex flex-col gap-3" onSubmit={sendBack}>
          <TextAreaField id="return-reason" label="Reason for sending back" value={reason} onChange={(e) => setReason(e.target.value)} error={fields.reason} />
          <div className="flex gap-2"><Button type="submit" disabled={busy !== null || reason.trim().length < 5}>Send back</Button><Button type="button" variant="secondary" onClick={() => setReturning(false)}>Cancel</Button></div>
        </form>
      )}

      <Section title="Results">
        <table aria-label="Results" className="w-full text-left text-sm">
          <thead><tr className="border-b border-foreground/15"><th className="py-2 font-medium">Student</th><th className="py-2 text-right font-medium">Total</th><th className="py-2 pl-4 font-medium">Grade</th><th className="py-2 pl-4 font-medium">Status</th><th className="py-2 pl-4 font-medium">Notes</th>{access.correct && <th />}</tr></thead>
          <tbody className="divide-y divide-foreground/10">
            {batch.results.map((r) => (
              <tr key={r.id}>
                <td className="py-2">{access.history ? <Link className="underline" href={`/${schoolId}/exams/students/${r.studentId}`}>{r.name}</Link> : r.name}</td>
                <td className="py-2 text-right">{r.total ?? "—"}</td>
                <td className="py-2 pl-4">{r.grade ? `${r.grade}${r.gradeDescription ? ` · ${r.gradeDescription}` : ""}` : "—"}</td>
                <td className="py-2 pl-4"><Badge tone={resultTone(r.status)}>{RESULT_STATUS[r.status]}</Badge>{r.stale && <span className="ml-1 text-xs">out of date</span>}</td>
                <td className="py-2 pl-4 text-xs">{r.reasons.length ? r.reasons.join("; ") : r.correctionCount ? `${r.correctionCount} correction(s)` : ""}</td>
                {access.correct && <td className="py-2 text-right">{r.status === "FINALIZED" && <Button variant="secondary" onClick={() => { clear(); setCorrecting(r); setComponent(sheet.components[0]?.id ?? ""); }}>Correct {r.name}</Button>}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      {correcting && (
        <Section title={`Correct ${correcting.name}`} description="A correction changes one score of a finalized result. The original and the new values both stay in the history, with your reason.">
          <form noValidate aria-label="Correct result" className="grid gap-3 sm:grid-cols-3" onSubmit={correct}>
            <div className="flex flex-col gap-1"><label htmlFor="corr-comp" className="text-sm font-medium">Component</label>
              <select id="corr-comp" className="h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm" value={component} onChange={(e) => setComponent(e.target.value)}>{sheet.components.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
            <div className="flex flex-col gap-1"><label htmlFor="corr-state" className="text-sm font-medium">Change to</label>
              <select id="corr-state" className="h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm" value={state} onChange={(e) => setState(e.target.value as typeof state)}><option value="ENTERED">Score</option><option value="ABSENT">Absent</option><option value="EXEMPT">Exempt</option></select></div>
            {state === "ENTERED" && <TextField id="corr-score" label="New score" inputMode="decimal" value={score} onChange={(e) => setScore(e.target.value)} error={fields.score} />}
            <div className="sm:col-span-3"><TextAreaField id="corr-reason" label="Reason (required)" value={why} onChange={(e) => setWhy(e.target.value)} error={fields.reason} /></div>
            <div className="flex gap-2 sm:col-span-3"><Button type="submit" disabled={busy !== null || why.trim().length < 5 || (state === "ENTERED" && score === "")}>{busy === "correct" ? "Saving…" : "Record correction"}</Button><Button type="button" variant="secondary" onClick={() => setCorrecting(null)}>Cancel</Button></div>
          </form>
        </Section>
      )}
    </div>
  );
}
