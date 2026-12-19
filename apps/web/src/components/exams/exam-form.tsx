"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { ABSENT_POLICY } from "@/lib/labels";
import type { AbsentPolicy, AcademicYear, ExamListItem, ExamView, GradingSystemView, Structure, Subject } from "@/lib/types";

/** Creates an examination (draft) for a year, an optional period, the classes it covers, and its grading system. */
export function ExamForm({ schoolId, years, structure, grading, subjects, exams }: { schoolId: string; years: AcademicYear[]; structure: Structure; grading: GradingSystemView[]; subjects: Subject[]; exams: ExamListItem[] }) {
  const router = useRouter();
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [yearId, setYearId] = useState(years.find((y) => y.status === "ACTIVE")?.id ?? "");
  const [periodId, setPeriodId] = useState("");
  const [gradingId, setGradingId] = useState("");
  const [policy, setPolicy] = useState<AbsentPolicy>("INCOMPLETE");
  const [unitIds, setUnitIds] = useState<string[]>([]);
  const [subjectIds, setSubjectIds] = useState<string[]>([]);
  const [copyFrom, setCopyFrom] = useState("");
  const year = years.find((y) => y.id === yearId);
  const units = structure.units.filter((u) => u.status === "ACTIVE" && (!u.academicYearId || u.academicYearId === yearId));
  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const result = await run<ExamView>("create", `/schools/${schoolId}/exams/examinations`, {
      json: { name, description: description || null, academicYearId: yearId, academicPeriodId: periodId || null, gradingSystemId: gradingId || null, absentPolicy: policy, unitIds, subjectIds, ...(copyFrom ? { copyComponentsFrom: copyFrom } : {}) },
      refresh: false,
    });
    if (result.ok) router.push(`/${schoolId}/exams/${result.data.id}`);
  }

  return (
    <Section title="New examination" description="Set it up as a draft, then define its components and open it for scores.">
      <form noValidate aria-label="New examination" className="grid gap-3 sm:grid-cols-2" onSubmit={create}>
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        <TextField id="exam-name" label="Name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
        <SelectField id="exam-year" label="Academic year" value={yearId} onChange={(e) => { setYearId(e.target.value); setPeriodId(""); setUnitIds([]); }} error={fields.academicYearId} options={Object.fromEntries(years.map((y) => [y.id, y.name]))} />
        <SelectField id="exam-period" label="Academic period (optional)" value={periodId} onChange={(e) => setPeriodId(e.target.value)} error={fields.academicPeriodId} placeholder="Whole year" options={Object.fromEntries((year?.periods ?? []).map((p) => [p.id, p.name]))} />
        <SelectField id="exam-grading" label="Grading system" value={gradingId} onChange={(e) => setGradingId(e.target.value)} error={fields.gradingSystemId} options={Object.fromEntries(grading.filter((g) => g.active).map((g) => [g.id, g.name]))} />
        <SelectField id="exam-policy" label="When a student is absent" value={policy} onChange={(e) => setPolicy(e.target.value as AbsentPolicy)} error={fields.absentPolicy} options={ABSENT_POLICY} />
        <SelectField id="exam-copy" label="Copy components from (optional)" value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)} placeholder="Start empty" options={Object.fromEntries(exams.map((x) => [x.id, `${x.name} (${x.academicYear.name})`]))} />
        <div className="sm:col-span-2"><TextAreaField id="exam-description" label="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} /></div>
        <fieldset className="sm:col-span-2"><legend className="text-sm font-medium">Classes and units covered{fields.unitIds && <span className="ml-2 text-red-700">{fields.unitIds}</span>}</legend>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">{units.map((u) => <label key={u.id} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={unitIds.includes(u.id)} onChange={() => toggle(unitIds, setUnitIds, u.id)} />{u.name}</label>)}</div>
        </fieldset>
        <fieldset className="sm:col-span-2"><legend className="text-sm font-medium">Subjects (none chosen means every subject offered)</legend>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">{subjects.filter((s) => s.status === "ACTIVE").map((s) => <label key={s.id} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={subjectIds.includes(s.id)} onChange={() => toggle(subjectIds, setSubjectIds, s.id)} />{s.name}</label>)}</div>
        </fieldset>
        <div className="sm:col-span-2"><Button type="submit" disabled={busy !== null || !name.trim() || !yearId || unitIds.length === 0}>{busy ? "Creating…" : "Create examination"}</Button></div>
      </form>
    </Section>
  );
}
