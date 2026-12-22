import { ToolbarControls } from "@/components/shell/toolbar";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Alert, Section } from "@/components/ui/section";
import { dateOnly, ENROLLMENT_STATUS, describeStudentEvent, STUDENT_STATUS, YEAR_STATUS } from "@/lib/labels";
import { serverGet } from "@/lib/server-api";
import type { ConfigurationEvent, StudentSummary } from "@/lib/types";
import { Moment } from "@/components/moment";

export const metadata = { title: "Student reports · School Management" };

export default function StudentReportsPage(props: PageProps<"/[schoolId]/student-reports">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const year = typeof raw.year === "string" && raw.year ? raw.year : undefined;
  const [summary, history] = await Promise.all([
    serverGet<StudentSummary>(`/schools/${schoolId}/students/summary${year ? `?academicYearId=${year}` : ""}`),
    serverGet<{ events: ConfigurationEvent[] }>(`/schools/${schoolId}/students/history?limit=30`),
  ]);
  if (summary.status === "unauthenticated") redirect("/login?reason=expired");
  if (summary.status === "forbidden") return <Alert tone="warn">You do not have access to student reports.</Alert>;
  if (summary.status !== "ok") notFound();
  const s = summary.data;
  const select = "h-9 px-3 text-sm";
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="page-title">Student reports</h1>
        <p className="mt-1 text-sm text-muted-foreground">Where students stand across the school. Lists can be exported from the <Link className="link" href={`/${schoolId}/students`}>directory</Link>.</p>
      </div>
      <form method="get" aria-label="Choose academic year" className="data-toolbar">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="report-year" className="text-xs font-medium text-muted-foreground">Academic year</label>
          <select id="report-year" name="year" defaultValue={s.year?.id ?? ""} className={select}>
            <option value="">None</option>
            {s.years.map((y) => <option key={y.id} value={y.id}>{y.name} ({YEAR_STATUS[y.status]})</option>)}
          </select>
        </div>
        <button type="submit" className="btn btn-outline">Show</button>
      <ToolbarControls />
</form>

      <Section title="By status">
        <table aria-label="Students by status" className="w-full text-left text-sm">
          <tbody className="divide-y divide-border">
            {s.byStatus.map((r) => <tr key={r.status}><th scope="row" className="py-1.5 font-normal">{STUDENT_STATUS[r.status]}</th><td className="py-1.5 text-right">{r.count}</td></tr>)}
          </tbody>
        </table>
      </Section>
      {s.placement && s.year && (
        <Section title={`Placement in ${s.year.name}`} description={`${s.placement.activeStudentsNotEnrolled} active student(s) are not enrolled in this year.`}>
          <table aria-label="Enrolled by class" className="w-full text-left text-sm">
            <tbody className="divide-y divide-border">
              {s.placement.byUnit.map((r) => <tr key={r.unitId}><th scope="row" className="py-1.5 font-normal">{r.unit}</th><td className="py-1.5 text-right">{r.count}</td></tr>)}
              {s.placement.byUnit.length === 0 && <tr><td className="py-1.5 text-muted-foreground">Nobody is enrolled.</td></tr>}
            </tbody>
          </table>
          {s.placement.byOutcome.filter((o) => o.status !== "ACTIVE").length > 0 && (
            <p className="mt-3 text-sm text-muted-foreground">
              Outcomes: {s.placement.byOutcome.filter((o) => o.status !== "ACTIVE").map((o) => `${ENROLLMENT_STATUS[o.status]} ${o.count}`).join(", ")}
            </p>
          )}
        </Section>
      )}
      <Section title="Records to complete">
        <p className="text-sm">{s.activeWithoutGuardian} active student(s) have no guardian recorded; {s.activeWithoutPrimaryContact} have no primary contact.</p>
      </Section>
      <Section title="Documents expiring" description={`Expired or expiring within ${s.expiryWarningDays} days.`}>
        {s.documentsExpiringSoon.length === 0 ? (
          <p className="text-sm text-muted-foreground">None.</p>
        ) : (
          <ul aria-label="Expiring documents" className="divide-y divide-border text-sm">
            {s.documentsExpiringSoon.map((d) => (
              <li key={d.id} className="py-1.5"><Link className="link" href={`/${schoolId}/students/${d.studentId}`}>{d.student}</Link> · {d.title} · {dateOnly(d.expiresOn)}</li>
            ))}
          </ul>
        )}
      </Section>
      {history.status === "ok" && (
        <Section title="Recent changes">
          <ol aria-label="Student changes" className="flex flex-col divide-y divide-border">
            {history.data.events.map((e) => (
              <li key={e.id} className="py-2 text-sm first:pt-0 last:pb-0">
                <p>{describeStudentEvent(e)}</p>
                <p className="text-muted-foreground">{e.actor?.fullName ?? "The system"} · <Moment value={e.occurredAt} /></p>
              </li>
            ))}
          </ol>
        </Section>
      )}
    </div>
  );
}
