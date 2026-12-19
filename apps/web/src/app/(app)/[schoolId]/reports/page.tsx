import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Alert, Section } from "@/components/ui/section";
import { describeStaffEvent, STAFF_STATUS, STAFF_TYPE, YEAR_STATUS } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { AcademicYears, ConfigurationEvent, StaffSummary } from "@/lib/types";
import { Moment } from "@/components/moment";

export const metadata = { title: "Staff reports · School Management" };

export default function ReportsPage(props: PageProps<"/[schoolId]/reports">) {
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const years = await serverGet<AcademicYears>(`/schools/${schoolId}/academic-years`);
  const list = years.status === "ok" ? years.data.years : [];
  const requested = typeof raw.year === "string" ? raw.year : undefined;
  const chosen = list.find((y) => y.id === requested) ?? list.find((y) => y.status === "ACTIVE") ?? list[0];
  const [summary, history, can] = await Promise.all([
    serverGet<StaffSummary>(`/schools/${schoolId}/staff/summary${chosen ? `?academicYearId=${chosen.id}` : ""}`),
    serverGet<{ events: ConfigurationEvent[] }>(`/schools/${schoolId}/staff/history?limit=30`),
    schoolPermissions(schoolId),
  ]);
  if (summary.status === "unauthenticated") redirect("/login?reason=expired");
  if (summary.status === "forbidden") return <Alert tone="warn">You do not have access to staff reports.</Alert>;
  if (summary.status !== "ok") notFound();
  const s = summary.data;
  const select = "h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm";
  const total = s.byStatus.reduce((n, r) => n + r.count, 0);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Staff reports</h1>
        <p className="mt-1 text-sm text-foreground/70">A summary of the school&apos;s workforce and teaching. Lists can be exported from the staff directory.</p>
      </div>

      <Section title="Staff" description={`${total} record(s) in all.`}>
        <div className="grid gap-6 sm:grid-cols-2">
          <Table caption="By status" rows={s.byStatus.map((r) => [STAFF_STATUS[r.status], r.count])} />
          <Table caption="Current staff by category" rows={s.byType.map((r) => [STAFF_TYPE[r.staffType], r.count])} />
          <Table caption="Current staff by designation" rows={s.byDesignation.map((r) => [r.name, r.count])} />
        </div>
        {s.documentsExpiringSoon > 0 && (
          <p className="mt-4 text-sm">{s.documentsExpiringSoon} staff document(s) have expired or expire within {s.expiryWarningDays} days.</p>
        )}
      </Section>

      <Section title="By department">
        {s.byDepartment.length === 0 ? (
          <p className="text-sm text-foreground/70">No departments.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Current staff by department</caption>
              <thead className="text-foreground/70"><tr><th scope="col" className="py-1 pr-3 font-medium">Department</th><th scope="col" className="py-1 pr-3 font-medium">Staff</th><th scope="col" className="py-1 pr-3 font-medium">Teaching</th><th scope="col" className="py-1 font-medium">Non-teaching</th></tr></thead>
              <tbody className="divide-y divide-foreground/10">
                {s.byDepartment.map((d) => <tr key={d.id}><th scope="row" className="py-1 pr-3 font-normal">{d.name}</th><td className="py-1 pr-3">{d.count}</td><td className="py-1 pr-3">{d.teaching}</td><td className="py-1">{d.nonTeaching}</td></tr>)}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Teaching assignments" description="Open assignments for the chosen academic year.">
        {list.length > 0 && (
          <form method="get" aria-label="Choose academic year" className="mb-4 flex items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="report-year" className="text-sm font-medium">Academic year</label>
              <select id="report-year" name="year" defaultValue={chosen?.id} className={select}>
                {list.map((y) => <option key={y.id} value={y.id}>{y.name} ({YEAR_STATUS[y.status]})</option>)}
              </select>
            </div>
            <button type="submit" className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90">Show</button>
          </form>
        )}
        {!s.teaching ? (
          <p className="text-sm text-foreground/70">Choose an academic year.</p>
        ) : (
          <div className="flex flex-col gap-4 text-sm">
            <p>{s.teaching.teachers} teacher(s) hold {s.teaching.openAssignments} open assignment(s). {s.teaching.offeringsWithoutTeacher} subject offering(s) have no teacher yet.</p>
            {s.teaching.load.length > 0 && (
              <table className="w-full text-left">
                <caption className="sr-only">Teaching load</caption>
                <thead className="text-foreground/70"><tr><th scope="col" className="py-1 pr-3 font-medium">Teacher</th><th scope="col" className="py-1 pr-3 font-medium">Classes</th><th scope="col" className="py-1 pr-3 font-medium">Subjects</th><th scope="col" className="py-1 font-medium">Subject offerings</th></tr></thead>
                <tbody className="divide-y divide-foreground/10">
                  {s.teaching.load.map((l) => <tr key={l.staffId}><th scope="row" className="py-1 pr-3 font-normal">{l.name}</th><td className="py-1 pr-3">{l.classes}</td><td className="py-1 pr-3">{l.subjects}</td><td className="py-1">{l.offerings}</td></tr>)}
                </tbody>
              </table>
            )}
          </div>
        )}
      </Section>

      {can.has("school.staff.reports.read") && history.status === "ok" && (
        <Section title="Recent staff changes" description="Who changed staff records, departments, documents and teaching, newest first.">
          {history.data.events.length === 0 ? (
            <p className="text-sm text-foreground/70">Nothing recorded.</p>
          ) : (
            <ol aria-label="Staff changes" className="flex flex-col divide-y divide-foreground/10">
              {history.data.events.map((e) => (
                <li key={e.id} className="py-2 text-sm first:pt-0 last:pb-0">
                  <p>{describeStaffEvent(e)}</p>
                  <p className="text-foreground/70">{e.actor?.fullName ?? "The system"} · <Moment value={e.occurredAt} /></p>
                </li>
              ))}
            </ol>
          )}
        </Section>
      )}
    </div>
  );
}

function Table({ caption, rows }: { caption: string; rows: [string, number][] }) {
  return (
    <table className="w-full text-left text-sm">
      <caption className="pb-1 text-left font-medium">{caption}</caption>
      <tbody className="divide-y divide-foreground/10">
        {rows.length === 0 ? <tr><td className="py-1 text-foreground/70">None</td></tr> : rows.map(([label, count]) => <tr key={label}><th scope="row" className="py-1 pr-3 font-normal">{label}</th><td className="py-1 text-right">{count}</td></tr>)}
      </tbody>
    </table>
  );
}
