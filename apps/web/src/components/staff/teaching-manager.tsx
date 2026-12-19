"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { dateOnly } from "@/lib/labels";
import type { Teacher, TeachingView } from "@/lib/types";

/** Who teaches what in one academic year, with assigning and ending. */
export function TeachingManager({ schoolId, view, teachers, canManage }: { schoolId: string; view: TeachingView; teachers: { id: string; name: string }[]; canManage: boolean }) {
  const frozen = view.year.status === "COMPLETED" || view.year.status === "ARCHIVED";
  const [mode, setMode] = useState<"class" | "subject">("class");
  return (
    <div className="flex flex-col gap-6">
      {frozen && <Alert tone="info">{view.year.name} is {view.year.status.toLowerCase()}. Its teaching is history and can be reviewed but not changed.</Alert>}
      {canManage && !frozen && <AssignForm schoolId={schoolId} view={view} teachers={teachers} />}
      <div className="flex gap-2" role="group" aria-label="View">
        <Button variant={mode === "class" ? "primary" : "secondary"} onClick={() => setMode("class")} aria-pressed={mode === "class"}>
          By class
        </Button>
        <Button variant={mode === "subject" ? "primary" : "secondary"} onClick={() => setMode("subject")} aria-pressed={mode === "subject"}>
          By subject
        </Button>
      </div>
      {mode === "class" ? <ByClass schoolId={schoolId} view={view} canEnd={canManage} /> : <BySubject schoolId={schoolId} view={view} canEnd={canManage} />}
    </div>
  );
}

function AssignForm({ schoolId, view, teachers }: { schoolId: string; view: TeachingView; teachers: { id: string; name: string }[] }) {
  const { run, busy, error, fields } = useMutation();
  const [staffId, setStaffId] = useState("");
  const [unitIds, setUnitIds] = useState<string[]>([]);
  const [offeringIds, setOfferingIds] = useState<string[]>([]);
  const [done, setDone] = useState<string | null>(null);
  const toggle = (set: React.Dispatch<React.SetStateAction<string[]>>, id: string, on: boolean) => (setDone(null), set((ids) => (on ? [...ids, id] : ids.filter((i) => i !== id))));
  const units = view.units.filter((u) => u.status === "ACTIVE");

  return (
    <Section title="Assign a teacher" description={`For ${view.year.name}. Choose a teacher, then the classes and subjects they teach. Several teachers may share a subject.`}>
      <form
        noValidate
        aria-label="Assign a teacher"
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setDone(null);
          const result = await run<unknown[]>("assign", `/schools/${schoolId}/teaching-assignments`, { json: { staffId, academicYearId: view.year.id, unitIds, offeringIds } });
          if (result.ok) {
            setDone(`${result.data.length} assignment(s) added.`);
            setUnitIds([]);
            setOfferingIds([]);
          }
        }}
      >
        {error && <Alert tone="error">{error}</Alert>}
        {done && <Alert tone="good">{done}</Alert>}
        <SelectField id="assign-teacher" label="Teacher" value={staffId} onChange={(e) => setStaffId(e.target.value)} options={Object.fromEntries(teachers.map((t) => [t.id, t.name]))} placeholder={teachers.length ? "Choose a teacher…" : "No teaching staff"} error={fields.staffId} />
        {units.length === 0 ? (
          <p className="text-sm text-foreground/70">There are no classes or subject offerings for this year yet. Set them up under Structure and Subjects.</p>
        ) : (
          <div className="flex flex-col gap-3">
            {units.map((u) => (
              <fieldset key={u.unitId} className="flex flex-col gap-1.5 rounded-md border border-foreground/15 p-3">
                <legend className="px-1 text-sm font-medium">
                  {u.name} <span className="text-foreground/60">({u.kind})</span>
                </legend>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={unitIds.includes(u.unitId)} onChange={(e) => toggle(setUnitIds, u.unitId, e.target.checked)} />
                  Class teacher of {u.name}
                </label>
                {u.offerings.map((o) => (
                  <label key={o.offeringId} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={offeringIds.includes(o.offeringId)} onChange={(e) => toggle(setOfferingIds, o.offeringId, e.target.checked)} />
                    Teaches {o.subject.name} in {u.name}
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
        )}
        {(fields.offeringIds || fields.unitIds) && <p className="text-sm text-red-600">{fields.offeringIds ?? fields.unitIds}</p>}
        <div>
          <Button type="submit" disabled={busy !== null || !staffId || unitIds.length + offeringIds.length === 0}>
            {busy ? "Assigning…" : "Assign"}
          </Button>
        </div>
      </form>
    </Section>
  );
}

function TeacherList({ schoolId, teachers, label, canEnd }: { schoolId: string; teachers: Teacher[]; label: string; canEnd: boolean }) {
  const { run, busy, error } = useMutation();
  if (teachers.length === 0) return <span className="text-foreground/60">No teacher assigned</span>;
  return (
    <span className="flex flex-col gap-1">
      {error && <span className="text-red-600">{error}</span>}
      {teachers.map((t) => (
        <span key={t.assignmentId} className="flex flex-wrap items-center gap-2">
          <span>
            {t.name}
            <span className="text-foreground/60"> · since {dateOnly(t.startedOn)}{t.endedOn ? `, ended ${dateOnly(t.endedOn)}` : ""}</span>
          </span>
          {!t.open && <Badge>Ended</Badge>}
          {t.open && canEnd && (
            <button className="text-sm underline disabled:opacity-50" disabled={busy !== null} aria-label={`End ${t.name} ${label}`} onClick={() => run("end", `/schools/${schoolId}/teaching-assignments/${t.assignmentId}/end`, { json: {} })}>
              End
            </button>
          )}
        </span>
      ))}
    </span>
  );
}

function ByClass({ schoolId, view, canEnd }: { schoolId: string; view: TeachingView; canEnd: boolean }) {
  const frozen = view.year.status === "COMPLETED" || view.year.status === "ARCHIVED";
  return (
    <Section title="Teaching by class" description="Class teachers and who teaches each subject in each class.">
      {view.units.length === 0 ? (
        <p className="text-sm text-foreground/70">Nothing to show for this year.</p>
      ) : (
        <ul aria-label="Classes" className="flex flex-col gap-3">
          {view.units.map((u) => (
            <li key={u.unitId} className="rounded-md border border-foreground/15 p-3 text-sm">
              <p className="font-medium">
                {u.name} <span className="text-foreground/60">({u.kind})</span>
              </p>
              <p className="mt-1">
                <span className="text-foreground/70">Class teacher: </span>
                <TeacherList schoolId={schoolId} teachers={u.classTeachers} label={`class teacher of ${u.name}`} canEnd={canEnd && !frozen} />
              </p>
              {u.offerings.length > 0 && (
                <ul className="mt-2 flex flex-col gap-1.5" aria-label={`Subjects in ${u.name}`}>
                  {u.offerings.map((o) => (
                    <li key={o.offeringId} className="flex flex-wrap gap-2">
                      <span className="w-40 font-medium">{o.subject.name}</span>
                      <TeacherList schoolId={schoolId} teachers={o.teachers} label={`${o.subject.name} in ${u.name}`} canEnd={canEnd && !frozen} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function BySubject({ schoolId, view, canEnd }: { schoolId: string; view: TeachingView; canEnd: boolean }) {
  const frozen = view.year.status === "COMPLETED" || view.year.status === "ARCHIVED";
  return (
    <Section title="Teaching by subject" description="Where each subject is taught and by whom.">
      {view.subjects.length === 0 ? (
        <p className="text-sm text-foreground/70">No subjects are offered in this year.</p>
      ) : (
        <ul aria-label="Subjects" className="flex flex-col gap-3">
          {view.subjects.map((s) => (
            <li key={s.subjectId} className="rounded-md border border-foreground/15 p-3 text-sm">
              <p className="font-medium">{s.name}</p>
              <ul className="mt-2 flex flex-col gap-1.5" aria-label={`Where ${s.name} is taught`}>
                {s.offerings.map((o) => (
                  <li key={o.offeringId} className="flex flex-wrap gap-2">
                    <span className="w-40">{o.unitName}</span>
                    <TeacherList schoolId={schoolId} teachers={o.teachers} label={`${s.name} in ${o.unitName} (by subject)`} canEnd={canEnd && !frozen} />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
