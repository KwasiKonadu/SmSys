"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popup } from "@/components/ui/popup";
import { Alert, Section } from "@/components/ui/section";
import { RESULT_STATUS } from "@/lib/labels";
import type { ExamHistoryItem, StudentSubjects } from "@/lib/types";

type Row = StudentSubjects["enrollments"][number];

/**
 * The student's school years, newest first: the subjects taken in each, and the score of every examination under
 * the period it was held in.
 */
export function StudentSubjectsPanel({ schoolId, studentId, subjects, results, canManage }: {
  schoolId: string;
  studentId: string;
  subjects: StudentSubjects;
  /** Missing when the reader may not see examination results. */
  results: ExamHistoryItem[] | null;
  canManage: boolean;
}) {
  if (subjects.enrollments.length === 0) {
    return (
      <Section title="Subjects">
        <p className="text-sm text-muted-foreground">Not enrolled in a class, so there are no subjects.</p>
      </Section>
    );
  }
  // The current year is unfolded; with no active year, the latest one.
  const active = subjects.enrollments.filter((e) => e.academicYear.status === "ACTIVE");
  const unfolded = new Set((active.length ? active : subjects.enrollments.slice(0, 1)).map((e) => e.id));
  return (
    <>
      {subjects.enrollments.map((row) => <Year key={row.id} defaultOpen={unfolded.has(row.id)} schoolId={schoolId} studentId={studentId} row={row} results={results?.filter((r) => r.academicYear?.id === row.academicYear.id) ?? null} canManage={canManage} />)}
      {results && results.length > 0 && <p className="text-sm"><Link className="link" href={`/${schoolId}/exams/students/${studentId}`}>See how each score was made up</Link></p>}
    </>
  );
}

function Year({ schoolId, studentId, row, results, canManage, defaultOpen }: { defaultOpen: boolean; schoolId: string; studentId: string; row: Row; results: ExamHistoryItem[] | null; canManage: boolean }) {
  const electives = row.subjects.filter((s) => s.requirement === "ELECTIVE");
  const open = row.academicYear.status !== "COMPLETED" && row.academicYear.status !== "ARCHIVED";
  // A subject that has a score stays listed, even if the class no longer offers it.
  const listed = row.subjects.filter((s) => s.taken || results?.some((r) => r.subject.id === s.id));
  const gone = (results ?? []).filter((r) => !row.subjects.some((s) => s.id === r.subject.id));
  const rows = [
    ...listed.map((s) => ({ id: s.id, name: s.name, code: s.code, requirement: s.requirement as string | null })),
    ...[...new Map(gone.map((r) => [r.subject.id, r.subject.name]))].map(([id, name]) => ({ id, name, code: null, requirement: null })),
  ];
  const columns: { id: string | null; name: string }[] = results === null ? [] : [
    ...row.periods,
    ...(results.some((r) => !r.academicPeriod) ? [{ id: null, name: row.periods.length ? "Other" : "Score" }] : []),
  ];

  return (
    <Section title={`${row.academicYear.name} · ${row.unit.name}`} defaultOpen={defaultOpen}>
      <div className="flex flex-col gap-3">
        {results && results.length > 0 && <p className="text-sm"><Link className="link" href={`/${schoolId}/students/${studentId}/report-card?year=${row.academicYear.id}`}>Report card for {row.academicYear.name}</Link></p>}
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{electives.length ? "No electives chosen yet." : `No subjects are offered in ${row.unit.name}.`}</p>
        ) : (
          <div className="overflow-x-auto">
            <table aria-label={`Subjects in ${row.academicYear.name}`} className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-navy-200">
                  <th className="py-2 font-medium">Subject</th>
                  <th className="py-2 font-medium">Type</th>
                  {columns.map((c) => <th key={c.id ?? "other"} className="py-2 font-medium">{c.name}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((s) => (
                  <tr key={s.id}>
                    <td className="py-2">{s.name}{s.code && <span className="text-muted-foreground"> ({s.code})</span>}</td>
                    <td className="py-2">{s.requirement ? <Badge tone={s.requirement === "COMPULSORY" ? "neutral" : "info"}>{s.requirement === "COMPULSORY" ? "Compulsory" : "Elective"}</Badge> : "—"}</td>
                    {columns.map((c) => <td key={c.id ?? "other"} className="py-2"><Scores items={(results ?? []).filter((r) => r.subject.id === s.id && (r.academicPeriod?.id ?? null) === c.id)} /></td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {canManage && open && electives.length > 0 && (
          <div>
            <Popup trigger="Choose electives" variant="secondary" title="Choose electives" description={`${row.unit.name}, ${row.academicYear.name}`}>
              {(close) => <Electives schoolId={schoolId} row={row} done={close} />}
            </Popup>
          </div>
        )}
      </div>
    </Section>
  );
}

/** One period's scores for one subject; a period can hold more than one examination. */
function Scores({ items }: { items: ExamHistoryItem[] }) {
  if (items.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <ul className="flex flex-col gap-1">
      {items.map((r) => (
        <li key={r.id}>
          <span className="font-medium">{r.total ?? "Incomplete"}</span>
          {r.total && r.grade && <span> · {r.grade}</span>}
          <span className="block text-xs text-muted-foreground">{r.examination.name}{r.status !== "FINALIZED" && ` · ${RESULT_STATUS[r.status]}`}</span>
        </li>
      ))}
    </ul>
  );
}

function Electives({ schoolId, row, done }: { schoolId: string; row: Row; done: () => void }) {
  const { run, busy, error } = useMutation();
  const electives = row.subjects.filter((s) => s.requirement === "ELECTIVE");
  const [ids, setIds] = useState(() => electives.filter((s) => s.taken).map((s) => s.id));
  return (
    <form
      noValidate
      aria-label="Choose electives"
      className="flex flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        const result = await run("electives", `/schools/${schoolId}/enrollments/${row.id}/electives`, { json: { subjectIds: ids } });
        if (result.ok) done();
      }}
    >
      {error && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col gap-2">
        {electives.map((s) => (
          <label key={s.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={ids.includes(s.id)} onChange={() => setIds((all) => (all.includes(s.id) ? all.filter((i) => i !== s.id) : [...all, s.id]))} />
            {s.name}
          </label>
        ))}
      </div>
      <div>
        <Button type="submit" disabled={busy !== null}>{busy ? "Saving…" : "Save electives"}</Button>
      </div>
    </form>
  );
}
