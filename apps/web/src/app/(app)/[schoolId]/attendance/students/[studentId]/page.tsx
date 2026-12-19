import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { countsTone, dateOnly } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { Structure, StudentAttendance } from "@/lib/types";
import { Moment } from "@/components/moment";

export const metadata = { title: "Student attendance · School Management" };

export default function StudentAttendancePage(props: PageProps<"/[schoolId]/attendance/students/[studentId]">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string; studentId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId, studentId } = await params;
  const raw = await searchParams;
  const one = (key: string) => (typeof raw[key] === "string" && raw[key] !== "" ? (raw[key] as string) : undefined);
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.attendance.history.read")) return <Alert tone="warn">You do not have access to student attendance.</Alert>;
  const [year, from, to] = [one("year"), one("from"), one("to")];
  const filters = new URLSearchParams({ ...(year && { academicYearId: year }), ...(from && { from }), ...(to && { to }) });
  const [history, structure, student] = await Promise.all([
    serverGet<StudentAttendance>(`/schools/${schoolId}/attendance/students/${studentId}?${filters}`),
    serverGet<Structure>(`/schools/${schoolId}/structure`),
    can.has("school.students.read") ? serverGet<{ name: string }>(`/schools/${schoolId}/students/${studentId}`) : null,
  ]);
  if (history.status === "unauthenticated") redirect("/login?reason=expired");
  if (history.status !== "ok") notFound();
  const select = "h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm";
  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className="text-sm">{student?.status === "ok" ? <Link className="underline" href={`/${schoolId}/students/${studentId}`}>← {student.data.name}</Link> : <Link className="underline" href={`/${schoolId}/attendance`}>← Attendance</Link>}</p>
        <h1 className="mt-1 text-2xl font-semibold">Attendance history{student?.status === "ok" ? ` · ${student.data.name}` : ""}</h1>
        <p className="mt-1 text-sm text-foreground/70">Each day shows the class and year it was recorded in. Only submitted registers are included, and unmarked days are not counted as present or absent.</p>
      </div>
      <form method="get" aria-label="Filter history" className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5"><label htmlFor="h-year" className="text-sm font-medium">Academic year</label>
          <select id="h-year" name="year" defaultValue={year ?? ""} className={select}><option value="">All years</option>{structure.status === "ok" && structure.data.years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}</select></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="h-from" className="text-sm font-medium">From</label><input id="h-from" type="date" name="from" defaultValue={from} className={select} /></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="h-to" className="text-sm font-medium">To</label><input id="h-to" type="date" name="to" defaultValue={to} className={select} /></div>
        <button type="submit" className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90">Show</button>
      </form>
      <Section title="Summary">
        {history.data.summary.length === 0 ? <p className="text-sm text-foreground/70">No attendance recorded.</p> : (
          <table aria-label="Attendance summary" className="w-full text-left text-sm">
            <thead><tr className="border-b border-foreground/15"><th className="py-2 font-medium">Year</th><th className="py-2 text-right font-medium">Days</th><th className="py-2 text-right font-medium">Present</th><th className="py-2 text-right font-medium">Absent</th><th className="py-2 text-right font-medium">Not counted</th><th className="py-2 text-right font-medium">Not marked</th><th className="py-2 pl-4 text-right font-medium">Attendance</th></tr></thead>
            <tbody className="divide-y divide-foreground/10">
              {history.data.summary.map((s) => (
                <tr key={s.academicYearId}><th scope="row" className="py-2 font-normal">{s.academicYear}</th><td className="py-2 text-right">{s.eligible}</td><td className="py-2 text-right">{s.present}</td><td className="py-2 text-right">{s.absent}</td><td className="py-2 text-right">{s.excluded}</td><td className="py-2 text-right">{s.unmarked}</td><td className="py-2 pl-4 text-right">{s.percentage ? `${s.percentage}%` : "—"}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      <Section title="Days" description={history.data.truncated ? "The most recent 500 days are shown." : undefined}>
        <table aria-label="Attendance days" className="w-full text-left text-sm">
          <thead><tr className="border-b border-foreground/15"><th className="py-2 font-medium">Date</th><th className="py-2 font-medium">Class</th><th className="py-2 font-medium">Status</th><th className="py-2 font-medium">Remark</th></tr></thead>
          <tbody className="divide-y divide-foreground/10">
            {history.data.items.map((i) => (
              <tr key={i.registerId}>
                <td className="py-2"><Link className="underline" href={`/${schoolId}/attendance/registers/${i.registerId}`}>{dateOnly(i.date)}</Link>{i.session && ` · ${i.session}`}</td>
                <td className="py-2">{i.unit.name} · {i.academicYear.name}</td>
                <td className="py-2">{i.status ? <Badge tone={countsTone(i.countsAs)}>{i.status}</Badge> : <Badge>Not marked</Badge>}
                  {i.corrections.length > 0 && <ul className="mt-1 text-xs text-foreground/70">{i.corrections.map((c) => <li key={c.correctedAt}>Corrected {c.previous ?? "not marked"} → {c.next ?? "not marked"}: {c.reason} ({c.correctedBy ?? "—"}, <Moment value={c.correctedAt} />)</li>)}</ul>}</td>
                <td className="py-2">{i.remark ?? ""}</td>
              </tr>
            ))}
            {history.data.items.length === 0 && <tr><td colSpan={4} className="py-2 text-foreground/70">No days recorded.</td></tr>}
          </tbody>
        </table>
      </Section>
    </div>
  );
}
