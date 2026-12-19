"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { ABSENT_POLICY, EXAM_STATUS, examTone, RESULT_STATUS, resultTone } from "@/lib/labels";
import type { ScoreSheetView } from "@/lib/types";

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
 * an empty cell is never saved as zero. Nothing is saved until Save is pressed.
 */
export function ScoreSheet({ schoolId, sheet, canEnter, resultsHref }: { schoolId: string; sheet: ScoreSheetView; canEnter: boolean; resultsHref: string | null }) {
  const { run, busy, error, problems } = useMutation();
  const editable = sheet.editable && canEnter;
  const [cells, setCells] = useState<Cells>(() => initial(sheet));
  const [seen, setSeen] = useState(sheet);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkComponent, setBulkComponent] = useState(sheet.components[0]?.id ?? "");
  const [bulkState, setBulkState] = useState<Cell["state"]>("ENTERED");
  const [bulkScore, setBulkScore] = useState("");
  const [filter, setFilter] = useState("");
  const [saved, setSaved] = useState<string | null>(null);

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

  async function save() {
    setSaved(null);
    const result = await run("save", `/schools/${schoolId}/exams/examinations/${sheet.examination.id}/scores`, {
      method: "PUT",
      json: { subjectId: sheet.subject.id, unitId: sheet.unit.id, entries: changes.map(({ s, c, cell }) => ({ enrollmentId: s.enrollmentId, componentId: c.id, state: cell.state === "" ? "NOT_ENTERED" : cell.state, ...(cell.state === "ENTERED" ? { score: cell.score } : {}) })) },
    });
    if (result.ok) setSaved(`${changes.length} change(s) saved.`);
  }
  function applyBulk() {
    for (const id of picked) setCell(id, bulkComponent, { state: bulkState, score: bulkState === "ENTERED" ? bulkScore : "" });
    setPicked(new Set());
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{sheet.subject.name} · {sheet.unit.name}</h1>
        <Badge tone={examTone(sheet.examination.status)}>{EXAM_STATUS[sheet.examination.status]}</Badge>
      </div>
      <p className="-mt-3 text-sm text-foreground/70">{sheet.examination.name} · {ABSENT_POLICY[sheet.examination.absentPolicy]}. A cell left empty is “not entered”, never zero.</p>
      {!sheet.editable && <Alert tone="warn">This examination is {EXAM_STATUS[sheet.examination.status].toLowerCase()}, so scores cannot be changed here.</Alert>}
      {error && <Alert tone="error">{error}</Alert>}
      {problems.length > 0 && <Alert tone="error"><p className="font-medium">Nothing was saved. Fix these first:</p><ul className="list-disc pl-5">{problems.map((p) => <li key={p}>{p}</li>)}</ul></Alert>}
      {saved && <Alert tone="good">{saved}</Alert>}
      <p className="text-sm" role="status">{missing} of {sheet.students.length * sheet.components.length} scores not yet entered{changes.length > 0 ? ` · ${changes.length} unsaved change(s)` : ""}.</p>

      {editable && (
        <Section title="Enter for several students" description="Tick students in the table, choose what to record, and apply. Nothing is saved until you press Save.">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1"><label htmlFor="bulk-comp" className="text-sm font-medium">Component</label>
              <select id="bulk-comp" className="h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm" value={bulkComponent} onChange={(e) => setBulkComponent(e.target.value)}>{sheet.components.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
            <div className="flex flex-col gap-1"><label htmlFor="bulk-state" className="text-sm font-medium">Record</label>
              <select id="bulk-state" className="h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm" value={bulkState} onChange={(e) => setBulkState(e.target.value as Cell["state"])}>{Object.entries(STATES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
            {bulkState === "ENTERED" && <div className="flex flex-col gap-1"><label htmlFor="bulk-score" className="text-sm font-medium">Score</label><input id="bulk-score" inputMode="decimal" className="h-10 w-24 rounded-md border border-foreground/25 bg-transparent px-3 text-sm" value={bulkScore} onChange={(e) => setBulkScore(e.target.value)} /></div>}
            <Button variant="secondary" disabled={picked.size === 0 || (bulkState === "ENTERED" && bulkScore === "")} onClick={applyBulk}>Apply to {picked.size} selected</Button>
          </div>
        </Section>
      )}

      <div className="flex items-end gap-3">
        <div className="flex flex-col gap-1"><label htmlFor="sheet-filter" className="text-sm font-medium">Find a student</label>
          <input id="sheet-filter" className="h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm" value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
        {editable && <Button disabled={busy !== null || changes.length === 0} onClick={save}>{busy === "save" ? "Saving…" : `Save ${changes.length || ""} change${changes.length === 1 ? "" : "s"}`.trim()}</Button>}
        {resultsHref && <Link className="inline-flex h-10 items-center rounded-md border border-foreground/20 px-4 text-sm font-medium hover:bg-foreground/5" href={resultsHref}>Calculate and review results</Link>}
      </div>

      <table aria-label="Scores" className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-foreground/15">
            {editable && <th className="py-2"><span className="sr-only">Select</span></th>}
            <th className="py-2 font-medium">Student</th>
            {sheet.components.map((c) => <th key={c.id} className="py-2 pl-3 font-medium">{c.name}<span className="block text-xs font-normal text-foreground/60">out of {c.maxScore} · {c.weight}%</span></th>)}
            <th className="py-2 pl-3 font-medium">Result</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-foreground/10">
          {shown.map((s) => (
            <tr key={s.enrollmentId}>
              {editable && <td className="py-2"><input type="checkbox" aria-label={`Select ${s.name}`} checked={picked.has(s.enrollmentId)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(s.enrollmentId)) n.delete(s.enrollmentId); else n.add(s.enrollmentId); return n; })} /></td>}
              <td className="py-2">{s.name}{s.admissionNumber && <span className="block text-xs text-foreground/60">{s.admissionNumber}</span>}</td>
              {sheet.components.map((c) => {
                const cell = cells[s.enrollmentId]?.[c.id] ?? { state: "", score: "" };
                return (
                  <td key={c.id} className="py-2 pl-3">
                    {editable ? (
                      <div className="flex items-center gap-1">
                        <select aria-label={`${s.name} ${c.name} status`} className="h-9 rounded-md border border-foreground/25 bg-transparent px-1 text-sm" value={cell.state} onChange={(e) => setCell(s.enrollmentId, c.id, { state: e.target.value as Cell["state"], score: e.target.value === "ENTERED" ? cell.score : "" })}>
                          {Object.entries(STATES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                        {cell.state === "ENTERED" && <input aria-label={`${s.name} ${c.name} score`} inputMode="decimal" className="h-9 w-20 rounded-md border border-foreground/25 bg-transparent px-2 text-sm" value={cell.score} onChange={(e) => setCell(s.enrollmentId, c.id, { score: e.target.value })} />}
                      </div>
                    ) : <span>{cell.state === "ENTERED" ? cell.score : cell.state ? STATES[cell.state] : <span className="text-foreground/60">Not entered</span>}</span>}
                  </td>
                );
              })}
              <td className="py-2 pl-3">{s.result ? <><Badge tone={resultTone(s.result.status)}>{RESULT_STATUS[s.result.status]}</Badge>{s.result.stale && <span className="ml-1 text-xs text-foreground/70">out of date</span>}<span className="block text-xs">{s.result.total ? `${s.result.total} · ${s.result.grade}` : "No total yet"}</span></> : <span className="text-foreground/60">Not calculated</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
