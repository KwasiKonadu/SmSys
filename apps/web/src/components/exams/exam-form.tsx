"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { ABSENT_POLICY } from "@/lib/labels";
import type { AbsentPolicy, AcademicYear, ExamListItem, ExamView, ExamTypeView, Structure, Subject } from "@/lib/types";

/** Creates an examination (draft): its type, a year, an optional period and the classes it covers. */
export function ExamForm({ schoolId, years, structure, hasGrades, types, subjects, exams }: { schoolId: string; years: AcademicYear[]; structure: Structure; hasGrades: boolean; types: ExamTypeView[]; subjects: Subject[]; exams: ExamListItem[] }) {
  const router = useRouter();
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [yearId, setYearId] = useState(years.find((y) => y.status === "ACTIVE")?.id ?? "");
  const [periodId, setPeriodId] = useState("each");
  const [typeId, setTypeId] = useState("");
  const [policy, setPolicy] = useState<AbsentPolicy>("INCOMPLETE");
  const [unitIds, setUnitIds] = useState<string[]>([]);
  // Every subject is taken unless unticked, so what is kept is what was left out.
  const [leftOut, setLeftOut] = useState<string[]>([]);
  const [copyFrom, setCopyFrom] = useState("");
  const [nothing, setNothing] = useState(false);
  const year = years.find((y) => y.id === yearId);
  const units = structure.units.filter((u) => u.status === "ACTIVE" && (!u.academicYearId || u.academicYearId === yearId));
  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const periods = year?.periods ?? [];
  const taught = subjects.filter((s) => s.status === "ACTIVE" && s.offerings.length > 0);
  const here = taught.filter((s) => s.offerings.some((o) => unitIds.includes(o.unitId)));
  const listed = here.length ? here : taught;
  const chosen = listed.filter((s) => !leftOut.includes(s.id)).map((s) => s.id);
  // None named means every subject offered to the classes.
  const subjectIds = chosen.length === listed.length ? [] : chosen;
  const each = periodId === "each" && periods.length > 0;

  /** One examination, or one for every period of the year, each with its own scores and grades. */
  async function create(e: React.FormEvent) {
    e.preventDefault();
    const typeName = types.find((x) => x.id === typeId)?.name;
    const wanted = each
      ? periods.map((p) => ({ periodId: p.id as string | null, name: `${name.trim() || typeName}, ${p.name}` }))
      : [{ periodId: periodId === "each" ? null : periodId || null, name: name.trim() }];
    // A period that already has this examination is left as it is, so this can be run again after adding a period.
    const missing = each ? wanted.filter((w) => !exams.some((x) => x.academicYear.id === yearId && x.name.toLowerCase() === w.name.toLowerCase())) : wanted;
    setNothing(missing.length === 0);
    for (const [i, one] of missing.entries()) {
      const result = await run<ExamView>("create", `/schools/${schoolId}/exams/examinations`, {
        json: { ...(one.name ? { name: one.name } : {}), description: description || null, academicYearId: yearId, academicPeriodId: one.periodId, unitIds, subjectIds, ...(typeId ? { examTypeId: typeId } : { absentPolicy: policy, ...(copyFrom ? { copyComponentsFrom: copyFrom } : {}) }) },
        refresh: each && i === missing.length - 1,
      });
      if (!result.ok) return;
      if (!each) router.push(`/${schoolId}/exams/${result.data.id}`);
    }
  }

  return (
    <Section title="New examination" defaultOpen={exams.length === 0} description="Set it up as a draft, check its parts, then open it for scores.">
      <form noValidate aria-label="New examination" className="grid gap-3 sm:grid-cols-2" onSubmit={create}>
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        {nothing && <div className="sm:col-span-2"><Alert>Every period already has this examination.</Alert></div>}
        {!hasGrades && <div className="sm:col-span-2"><Alert tone="warn">Set up your grades under <Link className="link" href={`/${schoolId}/exams/grading`}>Grades and exam types</Link> before opening an examination for scores.</Alert></div>}
        <SelectField id="exam-type" label="Exam type" value={typeId} onChange={(e) => setTypeId(e.target.value)} error={fields.examTypeId} placeholder="No type: set up the parts myself" options={Object.fromEntries(types.map((x) => [x.id, x.name]))} />
        <SelectField id="exam-year" label="Academic year" value={yearId} onChange={(e) => { setYearId(e.target.value); setPeriodId("each"); setUnitIds([]); }} error={fields.academicYearId} options={Object.fromEntries(years.map((y) => [y.id, y.name]))} />
        {periods.length > 0 ? (
          <SelectField id="exam-period" label="Academic period" value={periodId} onChange={(e) => setPeriodId(e.target.value)} error={fields.academicPeriodId} placeholder="Whole year, one examination" options={{ each: "Each period separately", ...Object.fromEntries(periods.map((p) => [p.id, p.name])) }} hint={each ? `Creates ${periods.length}, one for each of ${periods.map((p) => p.name).join(", ")}.` : undefined} />
        ) : (
          <p className="self-end text-sm text-muted-foreground">This year has no periods, so the examination covers the whole year.</p>
        )}
        <TextField id="exam-name" label={typeId ? "Name (optional)" : "Name"} hint={typeId ? "Left empty, it is named after the type and period." : undefined} value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
        {!typeId && (
          <>
            <SelectField id="exam-policy" label="When a student is absent" value={policy} onChange={(e) => setPolicy(e.target.value as AbsentPolicy)} error={fields.absentPolicy} options={ABSENT_POLICY} />
            <SelectField id="exam-copy" label="Copy components from (optional)" value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)} placeholder="Start empty" options={Object.fromEntries(exams.map((x) => [x.id, `${x.name} (${x.academicYear.name})`]))} />
          </>
        )}
        <div className="sm:col-span-2"><TextAreaField id="exam-description" label="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} /></div>
        <fieldset className="sm:col-span-2"><legend className="text-sm font-medium">Classes and units covered{fields.unitIds && <span className="ml-2 text-red-700">{fields.unitIds}</span>}</legend>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">{units.map((u) => <label key={u.id} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={unitIds.includes(u.id)} onChange={() => toggle(unitIds, setUnitIds, u.id)} />{u.name}</label>)}</div>
        </fieldset>
        {listed.length > 0 && (
          <fieldset className="sm:col-span-2"><legend className="text-sm font-medium">Subjects{chosen.length === 0 && <span className="ml-2 text-red-700">Tick at least one</span>}</legend>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">{listed.map((s) => <label key={s.id} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={!leftOut.includes(s.id)} onChange={() => toggle(leftOut, setLeftOut, s.id)} />{s.name}</label>)}</div>
          </fieldset>
        )}
        <div className="sm:col-span-2"><Button type="submit" disabled={busy !== null || (!typeId && !name.trim()) || !yearId || unitIds.length === 0 || (listed.length > 0 && chosen.length === 0)}>{busy ? "Creating…" : "Create examination"}</Button></div>
      </form>
    </Section>
  );
}
