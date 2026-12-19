import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Alert, Section } from "@/components/ui/section";
import { dateOnly, YEAR_STATUS } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { AttendanceRow, AttendanceSummary, OpenRegisterRow, RepeatedAbsence, Structure } from "@/lib/types";

export const metadata = { title: "Attendance reports · School Management" };

export default function AttendanceReportsPage(props: PageProps<"/[schoolId]/attendance/reports">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

const BY: Record<string, string> = { unit: "Class", date: "Date", year: "Academic year", session: "Session" };

function Rows({ label, rows, by }: { label: string; rows: AttendanceRow[]; by: string }) {
  return (
    <table aria-label={label} className="w-full text-left text-sm">
      <thead><tr className="border-b border-foreground/15"><th className="py-2 font-medium">{BY[by]}</th><th className="py-2 text-right font-medium">Registers</th><th className="py-2 text-right font-medium">Eligible</th><th className="py-2 text-right font-medium">Marked</th><th className="py-2 text-right font-medium">Not marked</th><th className="py-2 text-right font-medium">Present</th><th className="py-2 text-right font-medium">Absent</th><th className="py-2 text-right font-medium">Not counted</th><th className="py-2 pl-4 text-right font-medium">Attendance</th></tr></thead>
      <tbody className="divide-y divide-foreground/10">
        {rows.map((r) => (
          <tr key={r.key}><th scope="row" className="py-2 font-normal">{by === "date" ? dateOnly(r.label) : r.label}</th><td className="py-2 text-right">{r.registers}</td><td className="py-2 text-right">{r.eligible}</td><td className="py-2 text-right">{r.marked}</td><td className="py-2 text-right">{r.unmarked}</td><td className="py-2 text-right">{r.present}</td><td className="py-2 text-right">{r.absent}</td><td className="py-2 text-right">{r.excluded}</td><td className="py-2 pl-4 text-right">{r.percentage ? `${r.percentage}%` : "—"}</td></tr>
        ))}
        {rows.length === 0 && <tr><td colSpan={9} className="py-2 text-foreground/70">Nothing to show.</td></tr>}
      </tbody>
    </table>
  );
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const one = (key: string) => (typeof raw[key] === "string" && raw[key] !== "" ? (raw[key] as string) : undefined);
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.attendance.reports.read")) return <Alert tone="warn">You do not have access to attendance reports.</Alert>;
  const [year, unitId, from, to] = [one("year"), one("class"), one("from"), one("to")];
  const by = ["unit", "date", "year", "session"].includes(one("by") ?? "") ? one("by")! : "unit";
  const min = one("min") ?? "3";
  const filters = new URLSearchParams({ ...(year && { academicYearId: year }), ...(unitId && { unitId }), ...(from && { from }), ...(to && { to }) });
  const [summary, repeated, open, structure] = await Promise.all([
    serverGet<AttendanceSummary>(`/schools/${schoolId}/attendance/reports/summary?${new URLSearchParams([...filters, ["by", by]])}`),
    serverGet<{ items: RepeatedAbsence[]; minAbsences: number }>(`/schools/${schoolId}/attendance/reports/repeated-absences?${new URLSearchParams([...filters, ["minAbsences", min]])}`),
    serverGet<{ items: OpenRegisterRow[] }>(`/schools/${schoolId}/attendance/reports/open-registers?${filters}`),
    serverGet<Structure>(`/schools/${schoolId}/structure`),
  ]);
  if (summary.status === "unauthenticated") redirect("/login?reason=expired");
  if (summary.status !== "ok" || repeated.status !== "ok" || open.status !== "ok" || structure.status !== "ok") notFound();
  const select = "h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm";
  const exportQuery = (kind: string) => new URLSearchParams([...filters, ["kind", kind], ["by", by]]);
  const t = summary.data.totals;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm"><Link className="underline" href={`/${schoolId}/attendance`}>← Attendance</Link></p>
          <h1 className="mt-1 text-2xl font-semibold">Attendance reports</h1>
          <p className="mt-1 text-sm text-foreground/70">From submitted registers. Attendance is present ÷ (present + absent), using the school&apos;s status rules; not-counted statuses and unmarked students are left out of it and shown separately.</p>
        </div>
        {can.has("school.attendance.export") && (
          <div className="flex gap-2">
            <a className="inline-flex h-10 items-center rounded-md border border-foreground/20 px-4 text-sm font-medium hover:bg-foreground/5" href={`/api/schools/${schoolId}/attendance/export?${exportQuery("summary")}`}>Export summary CSV</a>
            <a className="inline-flex h-10 items-center rounded-md border border-foreground/20 px-4 text-sm font-medium hover:bg-foreground/5" href={`/api/schools/${schoolId}/attendance/export?${exportQuery("entries")}`}>Export entries CSV</a>
          </div>
        )}
      </div>
      <form method="get" aria-label="Filter report" className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5"><label htmlFor="ar-year" className="text-sm font-medium">Academic year</label>
          <select id="ar-year" name="year" defaultValue={year ?? ""} className={select}><option value="">All years</option>{structure.data.years.map((y) => <option key={y.id} value={y.id}>{y.name} ({YEAR_STATUS[y.status]})</option>)}</select></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="ar-class" className="text-sm font-medium">Class</label>
          <select id="ar-class" name="class" defaultValue={unitId ?? ""} className={select}><option value="">All classes</option>{structure.data.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="ar-from" className="text-sm font-medium">From</label><input id="ar-from" type="date" name="from" defaultValue={from} className={select} /></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="ar-to" className="text-sm font-medium">To</label><input id="ar-to" type="date" name="to" defaultValue={to} className={select} /></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="ar-by" className="text-sm font-medium">Group by</label>
          <select id="ar-by" name="by" defaultValue={by} className={select}>{Object.entries(BY).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="ar-min" className="text-sm font-medium">Repeated absences from</label><input id="ar-min" type="number" min={1} name="min" defaultValue={min} className={`${select} w-24`} /></div>
        <button type="submit" className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90">Show</button>
      </form>
      <Section title="Overall" description={`${t.registers} submitted register(s). Attendance ${t.percentage ? `${t.percentage}%` : "—"}.`}>
        <Rows label="Attendance overall" by={by} rows={[{ key: "all", label: "All", registers: t.registers, eligible: t.eligible, marked: t.marked, unmarked: t.unmarked, present: t.present, absent: t.absent, excluded: t.excluded, percentage: t.percentage }]} />
        {summary.data.byStatus.length > 0 && <ul aria-label="By status" className="mt-3 flex flex-wrap gap-3 text-sm">{summary.data.byStatus.map((s) => <li key={s.name}>{s.name}: {s.count}</li>)}</ul>}
      </Section>
      <Section title={`By ${BY[by].toLowerCase()}`}><Rows label={`Attendance by ${BY[by].toLowerCase()}`} by={by} rows={summary.data.rows} /></Section>
      <Section title="Repeated absences" description={`Students absent on ${repeated.data.minAbsences} or more days.`}>
        <table aria-label="Repeated absences" className="w-full text-left text-sm">
          <thead><tr className="border-b border-foreground/15"><th className="py-2 font-medium">Student</th><th className="py-2 font-medium">Classes</th><th className="py-2 text-right font-medium">Days absent</th><th className="py-2 pl-4 font-medium">Most recent</th></tr></thead>
          <tbody className="divide-y divide-foreground/10">
            {repeated.data.items.map((r) => <tr key={r.studentId}><td className="py-2">{can.has("school.attendance.history.read") ? <Link className="underline" href={`/${schoolId}/attendance/students/${r.studentId}`}>{r.name}</Link> : r.name}</td><td className="py-2">{r.classes}</td><td className="py-2 text-right">{r.absent}</td><td className="py-2 pl-4">{dateOnly(r.lastAbsent)}</td></tr>)}
            {repeated.data.items.length === 0 && <tr><td colSpan={4} className="py-2 text-foreground/70">No student reaches this.</td></tr>}
          </tbody>
        </table>
      </Section>
      <Section title="Registers not submitted" description="Drafts, incomplete and reopened registers.">
        <table aria-label="Registers not submitted" className="w-full text-left text-sm">
          <thead><tr className="border-b border-foreground/15"><th className="py-2 font-medium">Date</th><th className="py-2 font-medium">Class</th><th className="py-2 font-medium">Session</th><th className="py-2 text-right font-medium">Not marked</th><th className="py-2 pl-4 font-medium">State</th></tr></thead>
          <tbody className="divide-y divide-foreground/10">
            {open.data.items.map((r) => <tr key={r.id}><td className="py-2"><Link className="underline" href={`/${schoolId}/attendance/registers/${r.id}`}>{dateOnly(r.date)}</Link></td><td className="py-2">{r.unit}</td><td className="py-2">{r.session ?? "Whole day"}</td><td className="py-2 text-right">{r.unmarked} of {r.eligible}</td><td className="py-2 pl-4">{r.status === "REOPENED" ? "Reopened" : r.unmarked > 0 ? "Incomplete" : "Draft"}</td></tr>)}
            {open.data.items.length === 0 && <tr><td colSpan={5} className="py-2 text-foreground/70">Every register is submitted.</td></tr>}
          </tbody>
        </table>
      </Section>
    </div>
  );
}
