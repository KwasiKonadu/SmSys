import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { BarList, Stat, Stats } from "@/components/reporting/widgets";
import { type Dashboard, words } from "@/components/reporting/types";
import { Alert, Section } from "@/components/ui/section";
import { formatMoney } from "@/lib/labels";
import { serverGet } from "@/lib/server-api";
import { Moment } from "@/components/moment";

export const metadata = { title: "Dashboard · School Management" };

export default function DashboardPage(props: PageProps<"/[schoolId]/dashboard">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

const table = "w-full text-left text-sm";
const Empty = ({ children }: { children: React.ReactNode }) => <p className="mt-3 text-sm text-foreground/70">{children}</p>;

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const year = typeof raw.year === "string" ? raw.year : "";
  const result = await serverGet<Dashboard>(`/schools/${schoolId}/dashboard${year ? `?academicYearId=${encodeURIComponent(year)}` : ""}`);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status === "forbidden") return <Alert tone="warn">You do not have access to the dashboard.</Alert>;
  if (result.status !== "ok") notFound();
  const d = result.data;
  const base = `/schools/${schoolId}`;
  const report = (key: string, query = "") => `${base}/reporting/${key}${query}`;
  const nothing = !d.students && !d.staff && !d.fees && !d.attendance && !d.exams && !d.imports && !d.exports && !d.notifications;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Dashboard</h1>
          <p className="mt-1 text-sm text-foreground/70">
            {d.selected.length ? `Academic year: ${d.selected.map((y) => y.name).join(", ")}.` : "No academic year is active; choose one."} Figures as of <Moment value={d.generatedAt} />.
          </p>
        </div>
        <form method="get" aria-label="Choose academic year" className="flex items-end gap-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="year" className="text-sm font-medium">Academic year</label>
            <select id="year" name="year" defaultValue={year} className="h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm">
              <option value="">Active year(s)</option>
              {d.years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
            </select>
          </div>
          <button type="submit" className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background">Show</button>
        </form>
      </div>
      {nothing && <Alert tone="info">There is nothing here for your role. Ask a school administrator for the permissions you need.</Alert>}

      {d.students && (
        <Section title="Students" description="Student status is the standing record; enrolment is a place in a class for a year." actions={<Link className="text-sm underline" href={report("student-status")}>By status</Link>}>
          <Stats>
            <Stat label="Student records" value={d.students.total} href={report("student-directory")} />
            <Stat label="Active students" value={d.students.active} href={report("student-directory", "?studentStatus=ACTIVE")} />
            <Stat label="Draft records" value={d.students.draft} href={report("student-directory", "?studentStatus=DRAFT")} />
            <Stat label="Current enrolments" value={d.students.currentEnrollments} href={report("enrollment-by-unit")} />
            <Stat label="Active, not enrolled" value={d.students.withoutEnrollment} href={report("students-without-enrollment")} />
          </Stats>
          {d.students.byUnit.length > 0 ? (
            <div className="mt-4"><h3 className="mb-2 text-sm font-medium">Enrolment by class</h3>
              <BarList label="Enrolment by class" items={d.students.byUnit.map((u) => ({ key: `${u.year}-${u.unit}`, label: d.selected.length > 1 ? `${u.unit} (${u.year})` : u.unit, value: u.enrollments }))} />
            </div>
          ) : <Empty>Nobody is enrolled in this year.</Empty>}
          {d.students.recentAdmissions.length > 0 && (
            <table aria-label="Recent admissions" className={`mt-4 ${table}`}>
              <thead><tr className="border-b border-foreground/15"><th className="py-1.5 font-medium">Recent admissions</th><th className="py-1.5 font-medium">Number</th><th className="py-1.5 font-medium">Registered</th></tr></thead>
              <tbody className="divide-y divide-foreground/10">{d.students.recentAdmissions.map((s) => <tr key={s.id}><td className="py-1.5"><Link className="underline" href={`${base}/students/${s.id}`}>{s.name}</Link></td><td className="py-1.5">{s.admissionNumber ?? "—"}</td><td className="py-1.5">{s.registeredOn}</td></tr>)}</tbody>
            </table>
          )}
        </Section>
      )}

      {d.staff && (
        <Section title="Staff" actions={<Link className="text-sm underline" href={report("teaching-coverage")}>Teaching coverage</Link>}>
          <Stats>
            <Stat label="Staff records" value={d.staff.total} href={report("staff-directory")} />
            <Stat label="Active" value={d.staff.active} href={report("staff-directory", "?staffStatus=ACTIVE")} />
            <Stat label="Inactive" value={d.staff.inactive} />
            <Stat label="Departed" value={d.staff.left} />
            <Stat label="Teaching now" value={d.staff.teachers} />
            <Stat label="Teaching assignments" value={d.staff.openAssignments} href={report("teaching-assignments")} />
            <Stat label="Subjects without a teacher" value={`${d.staff.subjectsWithoutTeacher} of ${d.staff.subjectsOffered}`} href={report("teaching-coverage")} />
          </Stats>
          {d.staff.byDepartment.length > 0 && <div className="mt-4"><h3 className="mb-2 text-sm font-medium">Active staff by department</h3><BarList label="Staff by department" items={d.staff.byDepartment.map((x) => ({ key: x.department, label: x.department, value: x.active }))} /></div>}
        </Section>
      )}

      {d.fees && (
        <Section title="Fees" description="Fees assigned for the year and what has been paid against them. Reversed payments do not count. This is not an accounting statement." actions={<Link className="text-sm underline" href={report("fee-outstanding")}>Outstanding balances</Link>}>
          {d.fees.totals.length === 0 && <p className="text-sm text-foreground/70">No fees are assigned in this year.</p>}
          {d.fees.totals.map((t) => (
            <Stats key={t.currency}>
              <Stat label={`Assigned fees (${t.currency})`} value={formatMoney(t.assigned, t.currency)} href={report("fee-assignments")} />
              <Stat label={`Payments received (${t.currency})`} value={formatMoney(t.paid, t.currency)} href={report("fee-payments")} />
              <Stat label={`Outstanding (${t.currency})`} value={formatMoney(t.outstanding, t.currency)} href={report("fee-outstanding")} />
              <Stat label="Unpaid / partly paid / paid" value={`${t.unpaid} / ${t.partiallyPaid} / ${t.fullyPaid}`} />
            </Stats>
          ))}
          {d.fees.recentPayments && d.fees.recentPayments.length > 0 && (
            <table aria-label="Recent payments" className={`mt-4 ${table}`}>
              <thead><tr className="border-b border-foreground/15"><th className="py-1.5 font-medium">Recent payments</th><th className="py-1.5 font-medium">Date</th><th className="py-1.5 font-medium">Method</th><th className="py-1.5 text-right font-medium">Amount</th></tr></thead>
              <tbody className="divide-y divide-foreground/10">{d.fees.recentPayments.map((p) => <tr key={p.id}><td className="py-1.5"><Link className="underline" href={`${base}/students/${p.studentId}`}>{p.student}</Link></td><td className="py-1.5">{p.paidOn}</td><td className="py-1.5">{p.method}{p.reversed ? " (reversed)" : ""}</td><td className="py-1.5 text-right">{formatMoney(p.amount, p.currency)}</td></tr>)}</tbody>
            </table>
          )}
        </Section>
      )}

      {d.attendance && (
        <Section title={`Attendance today (${d.date}, ${d.timeZone})`} description={`Submitted registers only. A missing register is not an absence.${d.attendance.ownClassesOnly ? " Your classes only." : ""}`} actions={<Link className="text-sm underline" href={report("attendance-daily")}>By class</Link>}>
          {d.attendance.registers === 0 ? (
            <p className="text-sm text-foreground/70">No register has been submitted for today.{d.attendance.draftRegisters ? ` ${d.attendance.draftRegisters} still in draft.` : ""}</p>
          ) : (
            <Stats>
              <Stat label="Attendance %" value={d.attendance.percentage === null ? "—" : `${d.attendance.percentage}%`} />
              <Stat label="Present" value={d.attendance.present} />
              <Stat label="Absent" value={d.attendance.absent} />
              <Stat label="Not counted" value={d.attendance.notCounted} />
              <Stat label="Unmarked" value={d.attendance.unmarked} />
              <Stat label="Draft registers today" value={d.attendance.draftRegisters} />
            </Stats>
          )}
          {d.attendance.unsubmitted.length > 0 && (
            <table aria-label="Registers not submitted" className={`mt-4 ${table}`}>
              <thead><tr className="border-b border-foreground/15"><th className="py-1.5 font-medium">Classes with registers not submitted</th><th className="py-1.5 text-right font-medium">Registers</th><th className="py-1.5 pl-4 font-medium">Oldest</th></tr></thead>
              <tbody className="divide-y divide-foreground/10">{d.attendance.unsubmitted.map((u) => <tr key={u.unit}><td className="py-1.5">{u.unit}</td><td className="py-1.5 text-right">{u.registers}</td><td className="py-1.5 pl-4">{u.oldest}</td></tr>)}</tbody>
            </table>
          )}
        </Section>
      )}

      {d.exams && (
        <Section title="Examinations" description="Only finalized results are academic outcomes." actions={<Link className="text-sm underline" href={report("exam-overview")}>By examination</Link>}>
          <Stats>
            {d.exams.examinations.map((e) => <Stat key={e.status} label={`${words(e.status)} examinations`} value={e.count} />)}
            <Stat label="Results awaiting review" value={d.exams.results.calculated} />
            <Stat label="Under review" value={d.exams.results.underReview} />
            <Stat label="Approved, not finalized" value={d.exams.results.approved} />
            <Stat label="Finalized results" value={d.exams.results.finalized} />
            <Stat label="Incomplete results" value={d.exams.results.incomplete} href={report("exam-missing-scores")} />
          </Stats>
          {d.exams.finalizedSummaries && d.exams.finalizedSummaries.length > 0 && (
            <table aria-label="Finalized results" className={`mt-4 ${table}`}>
              <thead><tr className="border-b border-foreground/15"><th className="py-1.5 font-medium">Finalized overall results</th><th className="py-1.5 text-right font-medium">Students</th><th className="py-1.5 text-right font-medium">Average</th></tr></thead>
              <tbody className="divide-y divide-foreground/10">{d.exams.finalizedSummaries.map((e) => <tr key={e.examination}><td className="py-1.5">{e.examination}</td><td className="py-1.5 text-right">{e.students}</td><td className="py-1.5 text-right">{e.average}</td></tr>)}</tbody>
            </table>
          )}
        </Section>
      )}

      {(d.notifications || d.imports || d.exports) && (
        <Section title="Messages, imports and exports">
          {d.notifications && (
            <Stats>
              {d.notifications.unread !== null && <Stat label="Unread notifications" value={d.notifications.unread} href="/notifications" />}
              {d.notifications.failedDeliveries !== null && <Stat label="Failed deliveries" value={d.notifications.failedDeliveries} href={`${base}/notifications/history`} />}
            </Stats>
          )}
          {d.imports && (d.imports.length ? (
            <table aria-label="Recent imports" className={`mt-4 ${table}`}>
              <thead><tr className="border-b border-foreground/15"><th className="py-1.5 font-medium">Recent imports</th><th className="py-1.5 font-medium">Records</th><th className="py-1.5 font-medium">Status</th></tr></thead>
              <tbody className="divide-y divide-foreground/10">{d.imports.map((i) => <tr key={i.id}><td className="py-1.5"><Link className="underline" href={`${base}/data/imports/${i.id}`}>{i.fileName}</Link></td><td className="py-1.5">{words(i.type)}</td><td className="py-1.5">{words(i.status)}</td></tr>)}</tbody>
            </table>
          ) : <Empty>No imports yet.</Empty>)}
          {d.exports && (d.exports.length ? (
            <table aria-label="Recent exports" className={`mt-4 ${table}`}>
              <thead><tr className="border-b border-foreground/15"><th className="py-1.5 font-medium">Recent exports</th><th className="py-1.5 font-medium">Requested</th><th className="py-1.5 font-medium">Status</th></tr></thead>
              <tbody className="divide-y divide-foreground/10">{d.exports.map((e) => <tr key={e.id}><td className="py-1.5">{e.kind.replace(/^report:/, "Report: ")} ({e.format})</td><td className="py-1.5"><Moment value={e.requestedAt} /></td><td className="py-1.5">{words(e.status)}</td></tr>)}</tbody>
            </table>
          ) : <Empty>No exports yet.</Empty>)}
        </Section>
      )}
    </div>
  );
}
