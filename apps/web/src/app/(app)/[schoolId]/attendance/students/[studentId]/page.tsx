import { ToolbarControls } from "@/components/shell/toolbar";
import { Breadcrumb } from "@/components/ui/breadcrumb";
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
import { ClickableRow } from "@/components/ui/clickable-row";
import { DateInput } from "@/components/ui/date-input";

export const metadata = { title: "Student attendance · School Management" };

export default function StudentAttendancePage(props: PageProps<"/[schoolId]/attendance/students/[studentId]">) {
  return (
    <main className="page">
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
  const select = "h-9 px-3 text-sm";
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Breadcrumb items={[student?.status === "ok" ? { label: student.data.name, href: `/${schoolId}/students/${studentId}` } : { label: "Attendance", href: `/${schoolId}/attendance` }, { label: "Attendance history" }]} />
        <h1 className="mt-2 page-title">Attendance history{student?.status === "ok" ? ` · ${student.data.name}` : ""}</h1>
        <p className="mt-1 text-sm text-muted-foreground">Each day shows the class and year it was recorded in. Only submitted registers are included, and unmarked days are not counted as present or absent.</p>
      </div>
      <form method="get" aria-label="Filter history" className="data-toolbar">
        <div className="flex flex-col gap-1.5"><label htmlFor="h-year" className="text-xs font-medium text-muted-foreground">Academic year</label>
          <select id="h-year" name="year" defaultValue={year ?? ""} className={select}><option value="">All years</option>{structure.status === "ok" && structure.data.years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}</select></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="h-from" className="text-xs font-medium text-muted-foreground">From</label><DateInput id="h-from" name="from" defaultValue={from} className={select} /></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="h-to" className="text-xs font-medium text-muted-foreground">To</label><DateInput id="h-to" name="to" defaultValue={to} className={select} /></div>
        <button type="submit" className="btn btn-outline">Show</button>
      <ToolbarControls />
</form>
      <Section title="Summary">
        {history.data.summary.length === 0 ? <p className="text-sm text-muted-foreground">No attendance recorded.</p> : (
          <table aria-label="Attendance summary" className="w-full text-left text-sm">
            <thead><tr className="border-b border-navy-200"><th className="py-2 font-medium">Year</th><th className="py-2 text-right font-medium">Days</th><th className="py-2 text-right font-medium">Present</th><th className="py-2 text-right font-medium">Absent</th><th className="py-2 text-right font-medium">Not counted</th><th className="py-2 text-right font-medium">Not marked</th><th className="py-2 pl-4 text-right font-medium">Attendance</th></tr></thead>
            <tbody className="divide-y divide-border">
              {history.data.summary.map((s) => (
                <tr key={s.academicYearId}><th scope="row" className="py-2 font-normal">{s.academicYear}</th><td className="py-2 text-right">{s.eligible}</td><td className="py-2 text-right">{s.present}</td><td className="py-2 text-right">{s.absent}</td><td className="py-2 text-right">{s.excluded}</td><td className="py-2 text-right">{s.unmarked}</td><td className="py-2 pl-4 text-right">{s.percentage ? `${s.percentage}%` : "—"}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      <Section title="Days" description={history.data.truncated ? "The most recent 500 days are shown." : undefined}>
        <table aria-label="Attendance days" className="w-full text-left text-sm">
          <thead><tr className="border-b border-navy-200"><th className="py-2 font-medium">Date</th><th className="py-2 font-medium">Class</th><th className="py-2 font-medium">Status</th><th className="py-2 font-medium">Remark</th></tr></thead>
          <tbody className="divide-y divide-border">
            {history.data.items.map((i) => (
              <ClickableRow key={i.registerId} href={`/${schoolId}/attendance/registers/${i.registerId}`}>
                <td className="py-2"><Link className="link" href={`/${schoolId}/attendance/registers/${i.registerId}`}>{dateOnly(i.date)}</Link>{i.session && ` · ${i.session}`}</td>
                <td className="py-2">{i.unit.name} · {i.academicYear.name}</td>
                <td className="py-2">{i.status ? <Badge tone={countsTone(i.countsAs)}>{i.status}</Badge> : <Badge>Not marked</Badge>}
                  {i.corrections.length > 0 && <ul className="mt-1 text-xs text-muted-foreground">{i.corrections.map((c) => <li key={c.correctedAt}>Corrected {c.previous ?? "not marked"} → {c.next ?? "not marked"}: {c.reason} ({c.correctedBy ?? "—"}, <Moment value={c.correctedAt} />)</li>)}</ul>}</td>
                <td className="py-2">{i.remark ?? ""}</td>
              </ClickableRow>
            ))}
            {history.data.items.length === 0 && <tr><td colSpan={4} className="py-2 text-muted-foreground">No days recorded.</td></tr>}
          </tbody>
        </table>
      </Section>
    </div>
  );
}
