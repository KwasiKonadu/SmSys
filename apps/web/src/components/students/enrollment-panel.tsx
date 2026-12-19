"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { dateOnly, ENROLLMENT_STATUS, TRANSITION_LABEL } from "@/lib/labels";
import type { EnrollmentHistory, StructureUnit } from "@/lib/types";
import { Moment } from "@/components/moment";

type Year = { id: string; name: string; status: string };

/** Units a year can place students in: not tied to a year, or tied to this one, and not archived. */
export const unitsFor = (units: StructureUnit[], yearId: string) => units.filter((u) => u.status === "ACTIVE" && (u.academicYearId === null || u.academicYearId === yearId));

/**
 * A student's annual enrolments. Placement is per academic year; the permanent
 * record has no class of its own. Changing class is recorded as a movement and
 * earlier years stay on record.
 */
export function EnrollmentPanel({
  schoolId, studentId, studentStatus, history, years, units, canManage,
}: { schoolId: string; studentId: string; studentStatus: string; history: EnrollmentHistory; years: Year[]; units: StructureUnit[]; canManage: boolean }) {
  const { run, busy, error, fields } = useMutation();
  const open = years.filter((y) => y.status !== "COMPLETED" && y.status !== "ARCHIVED");
  const [yearId, setYearId] = useState("");
  const [unitId, setUnitId] = useState("");
  const [rollNumber, setRollNumber] = useState("");
  const [moving, setMoving] = useState<{ id: string; unitId: string } | null>(null);
  const runningYears = new Set(history.enrollments.filter((e) => e.status === "ACTIVE").map((e) => e.academicYear.id));
  const available = open.filter((y) => !runningYears.has(y.id));
  const unitOptions = (id: string) => Object.fromEntries(unitsFor(units, id).map((u) => [u.id, u.name]));

  return (
    <Section title="Enrolment" description="Where this student is placed in each academic year. Earlier years stay on record.">
      <div className="flex flex-col gap-4">
        {error && <Alert tone="error">{error}</Alert>}
        {history.enrollments.length === 0 ? (
          <p className="text-sm text-foreground/70">Not enrolled in any academic year.</p>
        ) : (
          <ul aria-label="Enrolments" className="divide-y divide-foreground/10 rounded-md border border-foreground/15">
            {history.enrollments.map((e) => (
              <li key={e.id} className="flex flex-col gap-2 px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong>{e.academicYear.name}</strong> · {e.unit.name}
                    {e.rollNumber && ` · roll ${e.rollNumber}`}
                    <span className="text-foreground/60"> · from {dateOnly(e.enrolledOn)}{e.endedOn ? ` to ${dateOnly(e.endedOn)}` : ""}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <Badge tone={e.status === "ACTIVE" ? "good" : "neutral"}>{ENROLLMENT_STATUS[e.status]}</Badge>
                    {canManage && e.status === "ACTIVE" && !["COMPLETED", "ARCHIVED"].includes(e.academicYear.status) && (
                      <Button variant="secondary" aria-label={`Change class in ${e.academicYear.name}`} onClick={() => setMoving(moving?.id === e.id ? null : { id: e.id, unitId: "" })}>
                        Change class
                      </Button>
                    )}
                  </span>
                </div>
                {moving?.id === e.id && (
                  <form
                    noValidate
                    aria-label="Change class"
                    className="flex flex-wrap items-end gap-2"
                    onSubmit={async (event) => {
                      event.preventDefault();
                      const result = await run("move", `/schools/${schoolId}/enrollments/${e.id}`, { method: "PATCH", json: { unitId: moving.unitId, expectedUpdatedAt: e.updatedAt } });
                      if (result.ok) setMoving(null);
                    }}
                  >
                    <SelectField id="move-unit" label="New class" value={moving.unitId} onChange={(ev) => setMoving({ id: e.id, unitId: ev.target.value })} options={Object.fromEntries(Object.entries(unitOptions(e.academicYear.id)).filter(([id]) => id !== e.unit.id))} error={fields.unitId} />
                    <Button type="submit" disabled={!moving.unitId || busy !== null}>Move</Button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        {history.transitions.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer">Movements ({history.transitions.length})</summary>
            <ol aria-label="Enrolment movements" className="mt-2 divide-y divide-foreground/10">
              {history.transitions.map((t) => (
                <li key={t.id} className="py-1.5">
                  {TRANSITION_LABEL[t.kind] ?? t.kind}
                  {t.fromUnit && t.toUnit ? `: ${t.fromUnit} to ${t.toUnit}` : t.toUnit ? `: ${t.toUnit}` : t.fromUnit ? `: from ${t.fromUnit}` : ""}
                  {t.toYear ? ` (${t.toYear})` : t.fromYear ? ` (${t.fromYear})` : ""}
                  <span className="text-foreground/60"> · {t.performedBy} · <Moment value={t.performedAt} /></span>
                </li>
              ))}
            </ol>
          </details>
        )}
        {canManage && studentStatus === "ACTIVE" && available.length > 0 && (
          <form
            noValidate
            aria-label="Enrol in an academic year"
            className="grid gap-3 sm:grid-cols-3"
            onSubmit={async (event) => {
              event.preventDefault();
              const result = await run("enrol", `/schools/${schoolId}/students/${studentId}/enrollments`, { json: { academicYearId: yearId, unitId, rollNumber: rollNumber.trim() || undefined } });
              if (result.ok) {
                setYearId("");
                setUnitId("");
                setRollNumber("");
              }
            }}
          >
            <SelectField id="enrol-year" label="Academic year" value={yearId} onChange={(e) => (setYearId(e.target.value), setUnitId(""))} options={Object.fromEntries(available.map((y) => [y.id, y.name]))} error={fields.academicYearId} />
            <SelectField id="enrol-unit" label="Class" value={unitId} onChange={(e) => setUnitId(e.target.value)} options={yearId ? unitOptions(yearId) : {}} error={fields.unitId} />
            <TextField id="enrol-roll" label="Roll number" value={rollNumber} onChange={(e) => setRollNumber(e.target.value)} error={fields.rollNumber} />
            <div className="sm:col-span-3">
              <Button type="submit" disabled={busy !== null}>
                {busy === "enrol" ? "Saving…" : "Enrol student"}
              </Button>
            </div>
          </form>
        )}
        {canManage && studentStatus !== "ACTIVE" && <p className="text-sm text-foreground/70">Only active students can be enrolled.</p>}
      </div>
    </Section>
  );
}
