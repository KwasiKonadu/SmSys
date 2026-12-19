"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import type { AttendanceSettingsView, RegisterView, Structure } from "@/lib/types";


/** Opens the register for a class and date (and session), or goes to the one that already exists. */
export function OpenRegisterForm({ schoolId, structure, settings, defaultYear, today }: { schoolId: string; structure: Structure; settings: AttendanceSettingsView; defaultYear?: string; today: string }) {
  const router = useRouter();
  const { run, busy, error, fields } = useMutation();
  const [yearId, setYearId] = useState(defaultYear ?? "");
  const [unitId, setUnitId] = useState("");
  const [date, setDate] = useState(today);
  const [sessionId, setSessionId] = useState("");
  const units = structure.units.filter((u) => u.status === "ACTIVE" && (!u.academicYearId || u.academicYearId === yearId));
  const session = settings.mode === "SESSION";

  async function open(e: React.FormEvent) {
    e.preventDefault();
    const result = await run<RegisterView>("open", `/schools/${schoolId}/attendance/registers`, { json: { academicYearId: yearId, unitId, date, ...(session && sessionId ? { sessionId } : {}) }, refresh: false });
    if (result.ok) router.push(`/${schoolId}/attendance/registers/${result.data.id}`);
  }

  return (
    <Section title="Open a register" description={session ? "Choose the class, the date and the session. Only students enrolled in the class on that date are listed." : "Choose the class and the date. Only students enrolled in the class on that date are listed."}>
      <form noValidate aria-label="Open register" className="grid gap-3 sm:grid-cols-2" onSubmit={open}>
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        <SelectField id="reg-year" label="Academic year" value={yearId} onChange={(e) => { setYearId(e.target.value); setUnitId(""); }} error={fields.academicYearId}
          options={Object.fromEntries(structure.years.filter((y) => y.status !== "COMPLETED" && y.status !== "ARCHIVED").map((y) => [y.id, y.name]))} />
        <SelectField id="reg-class" label="Class" value={unitId} onChange={(e) => setUnitId(e.target.value)} error={fields.unitId} options={Object.fromEntries(units.map((u) => [u.id, u.name]))} />
        <TextField id="reg-date" label="Date" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} error={fields.date} />
        {session && <SelectField id="reg-session" label="Session" value={sessionId} onChange={(e) => setSessionId(e.target.value)} error={fields.sessionId} options={Object.fromEntries(settings.sessions.filter((s) => s.active).map((s) => [s.id, s.name]))} />}
        <div className="sm:col-span-2"><Button type="submit" disabled={busy !== null || !yearId || !unitId || !date || (session && !sessionId)}>{busy ? "Opening…" : "Open register"}</Button></div>
      </form>
    </Section>
  );
}
