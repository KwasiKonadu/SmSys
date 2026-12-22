"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TextAreaField } from "@/components/ui/fields";
import { Popup } from "@/components/ui/popup";
import { TextField } from "@/components/ui/text-field";
import { Alert } from "@/components/ui/section";
import { ABSENT_POLICY, EXAM_STATUS, examTone, RESULT_STATUS, resultTone } from "@/lib/labels";
import type { ResultBatchView, ResultRowView, ScoreSheetView } from "@/lib/types";

export interface ResultAccess { review: boolean; approve: boolean; finalize: boolean; correct: boolean; history: boolean }

type Cell = { state: "" | "ENTERED" | "ABSENT" | "EXEMPT"; score: string };
type Cells = Record<string, Record<string, Cell>>;
const STATES = { "": "Not entered", ENTERED: "Score", ABSENT: "Absent", EXEMPT: "Exempt" } as const;

const initial = (sheet: ScoreSheetView): Cells =>
  Object.fromEntries(sheet.students.map((s) => [s.enrollmentId, Object.fromEntries(sheet.components.map((c) => {
    const v = s.scores[c.id];
    return [c.id, { state: v?.state ?? "", score: v?.score ?? "" } as Cell];
  }))]));
const same = (a: Cell, b: Cell) => a.state === b.state && (a.state !== "ENTERED" || Number(a.score) === Number(b.score));

/**
 * The score sheet of one class and subject. A cell is "not entered" until someone records a score, absence or exemption:
 * an empty cell is never saved as zero. Nothing is saved until Save is pressed. The results are on the same page: the
 * whole sheet moves through calculate, review, approve and finalize together, and what stops it moving is listed.
 */
export function ScoreSheet({ schoolId, sheet, batch, canEnter, access }: { schoolId: string; sheet: ScoreSheetView; batch: ResultBatchView; canEnter: boolean; access: ResultAccess }) {
  const { run, busy, error, problems, fields, clear } = useMutation();
  const editable = sheet.editable && canEnter;
  const [cells, setCells] = useState<Cells>(() => initial(sheet));
  const [seen, setSeen] = useState(sheet);
  const [filter, setFilter] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState("");

  // After a save or refresh, take the server's values for the cells that changed there and keep what is still being typed.
  if (seen !== sheet) {
    const before = initial(seen);
    const after = initial(sheet);
    setSeen(sheet);
    setCells((c) => Object.fromEntries(Object.entries(after).map(([id, row]) => [id, Object.fromEntries(Object.entries(row).map(([cid, v]) => [cid, c[id]?.[cid] && before[id]?.[cid] && same(before[id][cid], v) ? c[id][cid] : v]))])));
  }
  const server = useMemo(() => initial(sheet), [sheet]);
  const changes = sheet.students.flatMap((s) => sheet.components.filter((c) => cells[s.enrollmentId]?.[c.id] && !same(cells[s.enrollmentId][c.id], server[s.enrollmentId][c.id])).map((c) => ({ s, c, cell: cells[s.enrollmentId][c.id] })));
  const missing = sheet.students.reduce((n, s) => n + sheet.components.filter((c) => !cells[s.enrollmentId]?.[c.id]?.state).length, 0);
  const shown = sheet.students.filter((s) => `${s.name} ${s.admissionNumber ?? ""}`.toLowerCase().includes(filter.trim().toLowerCase()));
  const setCell = (id: string, cid: string, patch: Partial<Cell>) => setCells((c) => ({ ...c, [id]: { ...c[id], [cid]: { ...c[id][cid], ...patch } } }));

  const results = new Map(batch.results.map((r) => [r.enrollmentId, r]));
  const count = (s: keyof typeof RESULT_STATUS) => batch.counts[s] ?? 0;
  // A finalized result is changed only through a correction, so its scores are shown, not offered for typing.
  const locked = (enrollmentId: string) => results.get(enrollmentId)?.status === "FINALIZED";
  const open = editable && sheet.students.some((s) => !locked(s.enrollmentId));
  const ready = batch.results.length > 0 && batch.problems.length === 0 && changes.length === 0;
  const exam = `/schools/${schoolId}/exams/examinations/${sheet.examination.id}`;
  const target = { subjectId: sheet.subject.id, unitId: sheet.unit.id };

  async function save() {
    setNotice(null);
    const result = await run("save", `${exam}/scores`, {
      method: "PUT",
      json: { ...target, entries: changes.map(({ s, c, cell }) => ({ enrollmentId: s.enrollmentId, componentId: c.id, state: cell.state === "" ? "NOT_ENTERED" : cell.state, ...(cell.state === "ENTERED" ? { score: cell.score } : {}) })) },
    });
    if (result.ok) setNotice(`${changes.length} change(s) saved.`);
    return result.ok;
  }
  /** Calculating works from what is saved, so anything typed is saved first. */
  async function calculate() {
    if (changes.length > 0 && !(await save())) return;
    const result = await run("calculate", `${exam}/results/calculate`, { json: target });
    if (result.ok) setNotice("Results calculated.");
  }
  async function step(action: "review" | "approve" | "finalize", done: string) {
    setNotice(null);
    if ((await run(action, `${exam}/results/${action}`, { json: target })).ok) setNotice(done);
  }
  async function sendBack(e: React.FormEvent) {
    e.preventDefault();
    if ((await run("return", `${exam}/results/return`, { json: { ...target, reason } })).ok) { setReturning(false); setReason(""); }
  }
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="page-title">{sheet.subject.name} · {sheet.unit.name}</h1>
        <Badge tone={examTone(sheet.examination.status)}>{EXAM_STATUS[sheet.examination.status]}</Badge>
      </div>
      <p className="-mt-3 text-sm text-muted-foreground">{sheet.examination.name} · {ABSENT_POLICY[sheet.examination.absentPolicy]}. A cell left empty is “not entered”, never zero.</p>
      {!sheet.editable && <Alert tone="warn">This examination is {EXAM_STATUS[sheet.examination.status].toLowerCase()}, so scores cannot be changed here.</Alert>}
      {error && <Alert tone="error">{error}</Alert>}
      {problems.length > 0 && <Alert tone="error"><p className="font-medium">Nothing was saved. Fix these first:</p><ul className="list-disc pl-5">{problems.map((p) => <li key={p}>{p}</li>)}</ul></Alert>}
      {notice && <Alert tone="good">{notice}</Alert>}
      {batch.problems.length > 0 && <Alert tone="warn"><p className="font-medium">Before these results can move on:</p><ul className="list-disc pl-5">{batch.problems.map((p) => <li key={p}>{p}</li>)}</ul></Alert>}
      <p className="text-sm" role="status">{missing} of {sheet.students.length * sheet.components.length} scores not yet entered{changes.length > 0 ? ` · ${changes.length} unsaved change(s)` : ""}.</p>

      <div role="toolbar" aria-label="Scores" className="data-toolbar">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="sheet-filter" className="text-xs font-medium text-muted-foreground">Find a student</label>
          <input id="sheet-filter" placeholder="Find a student…" className="h-9 w-56 px-3 text-sm" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <div className="toolbar-actions">
          {open && <Button disabled={busy !== null || changes.length === 0} onClick={save}>{busy === "save" ? "Saving…" : `Save ${changes.length || ""} change${changes.length === 1 ? "" : "s"}`.trim()}</Button>}
          {access.review && sheet.roles.work && <Button variant="secondary" disabled={busy !== null || sheet.examination.status === "DRAFT"} onClick={calculate}>{busy === "calculate" ? "Calculating…" : "Calculate"}</Button>}
          {access.review && sheet.roles.work && count("CALCULATED") > 0 && <Button disabled={busy !== null || !ready} onClick={() => step("review", "Sent for review.")}>Send for review</Button>}
          {access.approve && sheet.roles.oversee && count("UNDER_REVIEW") > 0 && <Button disabled={busy !== null || !ready} onClick={() => step("approve", "Approved.")}>Approve</Button>}
          {access.finalize && sheet.roles.oversee && count("APPROVED") > 0 && <Button disabled={busy !== null || !ready} onClick={() => step("finalize", "Finalized.")}>Finalize</Button>}
          {access.review && sheet.roles.oversee && (count("UNDER_REVIEW") > 0 || count("APPROVED") > 0) && <Button variant="secondary" disabled={busy !== null} onClick={() => { clear(); setReturning(true); }}>Send back</Button>}
        </div>
      </div>
      {returning && (
        <form noValidate aria-label="Send back" className="flex flex-col gap-3" onSubmit={sendBack}>
          <TextAreaField id="return-reason" label="Reason for sending back" value={reason} onChange={(e) => setReason(e.target.value)} error={fields.reason} />
          <div className="flex gap-2"><Button type="submit" disabled={busy !== null || reason.trim().length < 5}>Send back</Button><Button type="button" variant="secondary" onClick={() => setReturning(false)}>Cancel</Button></div>
        </form>
      )}

      <table aria-label="Scores" className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-navy-200">
            <th className="py-2 font-medium">Student</th>
            {sheet.components.map((c) => <th key={c.id} className="py-2 pl-3 font-medium">{c.name}<span className="block text-xs font-normal text-muted-foreground">out of {c.maxScore} · {c.weight}%</span></th>)}
            <th className="py-2 pl-3 text-right font-medium">Total</th>
            <th className="py-2 pl-3 font-medium">Grade</th>
            <th className="py-2 pl-3 font-medium">Status</th>
            {access.correct && sheet.roles.oversee && count("FINALIZED") > 0 && <th><span className="sr-only">Correct</span></th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {shown.map((s) => {
            const r = results.get(s.enrollmentId);
            return (
            <tr key={s.enrollmentId}>
              <td className="py-2">{access.history ? <Link className="link" href={`/${schoolId}/exams/students/${s.studentId}`}>{s.name}</Link> : s.name}{s.admissionNumber && <span className="block text-xs text-muted-foreground">{s.admissionNumber}</span>}</td>
              {sheet.components.map((c) => {
                const cell = cells[s.enrollmentId]?.[c.id] ?? { state: "", score: "" };
                return (
                  <td key={c.id} className="py-2 pl-3">
                    {editable && !locked(s.enrollmentId) ? (
                      <div className="flex items-center gap-1">
                        {/* Typing is recording a score, and emptying the box takes it back to "not entered". */}
                        <input
                          aria-label={`${s.name} ${c.name} score`} inputMode="decimal" className="h-9 w-20 px-2 text-sm disabled:opacity-50"
                          value={cell.score} disabled={cell.state === "ABSENT" || cell.state === "EXEMPT"}
                          onChange={(e) => setCell(s.enrollmentId, c.id, { score: e.target.value, state: e.target.value.trim() === "" ? "" : "ENTERED" })}
                        />
                        <select
                          aria-label={`${s.name} ${c.name} status`} className="h-9 w-20 px-1 text-xs text-muted-foreground"
                          value={cell.state === "ABSENT" || cell.state === "EXEMPT" ? cell.state : ""}
                          onChange={(e) => setCell(s.enrollmentId, c.id, { state: (e.target.value || (cell.score ? "ENTERED" : "")) as Cell["state"], score: e.target.value ? "" : cell.score })}
                        >
                          <option value="">Score</option>
                          <option value="ABSENT">Absent</option>
                          <option value="EXEMPT">Exempt</option>
                        </select>
                      </div>
                    ) : <span>{cell.state === "ENTERED" ? cell.score : cell.state ? STATES[cell.state] : <span className="text-muted-foreground">Not entered</span>}</span>}
                  </td>
                );
              })}
              <td className="py-2 pl-3 text-right">{r?.total ?? "—"}</td>
              <td className="py-2 pl-3">{r?.grade ? `${r.grade}${r.gradeDescription ? ` · ${r.gradeDescription}` : ""}` : "—"}</td>
              <td className="py-2 pl-3">
                {r ? (
                  <>
                    <Badge tone={resultTone(r.status)}>{RESULT_STATUS[r.status]}</Badge>{r.stale && <span className="ml-1 text-xs text-muted-foreground">out of date</span>}
                    <span className="block text-xs text-muted-foreground">{r.reasons.length ? r.reasons.join("; ") : r.correctionCount ? `${r.correctionCount} correction(s)` : ""}</span>
                  </>
                ) : <span className="text-muted-foreground">Not calculated</span>}
              </td>
              {access.correct && sheet.roles.oversee && count("FINALIZED") > 0 && (
                <td className="py-2 pl-3 text-right">
                  {r?.status === "FINALIZED" && (
                    <Popup small variant="secondary" trigger="Correct" label={`Correct ${s.name}`} title={`Correct ${s.name}`} description="Changes one score of a finalized result. The old and new values both stay in the history.">
                      {(close) => <Correction schoolId={schoolId} result={r} sheet={sheet} done={() => { setNotice("Correction recorded. The original values are kept in the history."); close(); }} />}
                    </Popup>
                  )}
                </td>
              )}
            </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Correction({ schoolId, result, sheet, done }: { schoolId: string; result: ResultRowView; sheet: ScoreSheetView; done: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const [component, setComponent] = useState(sheet.components[0]?.id ?? "");
  const [state, setState] = useState<"ENTERED" | "ABSENT" | "EXEMPT">("ENTERED");
  const [score, setScore] = useState("");
  const [why, setWhy] = useState("");
  return (
    <form
      noValidate
      aria-label="Correct result"
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await run("correct", `/schools/${schoolId}/exams/results/${result.id}/corrections`, { json: { componentId: component, state, ...(state === "ENTERED" ? { score } : {}), reason: why } });
        if (r.ok) done();
      }}
    >
      {error && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col gap-1"><label htmlFor="corr-comp" className="text-xs font-medium text-muted-foreground">Part</label>
        <select id="corr-comp" className="h-9 px-3 text-sm" value={component} onChange={(e) => setComponent(e.target.value)}>{sheet.components.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      <div className="flex flex-col gap-1"><label htmlFor="corr-state" className="text-xs font-medium text-muted-foreground">Change to</label>
        <select id="corr-state" className="h-9 px-3 text-sm" value={state} onChange={(e) => setState(e.target.value as typeof state)}><option value="ENTERED">Score</option><option value="ABSENT">Absent</option><option value="EXEMPT">Exempt</option></select></div>
      {state === "ENTERED" && <TextField id="corr-score" label="New score" inputMode="decimal" value={score} onChange={(e) => setScore(e.target.value)} error={fields.score} />}
      <TextAreaField id="corr-reason" label="Reason (required)" value={why} onChange={(e) => setWhy(e.target.value)} error={fields.reason} />
      <div><Button type="submit" disabled={busy !== null || why.trim().length < 5 || (state === "ENTERED" && score === "")}>{busy === "correct" ? "Saving…" : "Record correction"}</Button></div>
    </form>
  );
}
