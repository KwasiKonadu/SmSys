import { Banknote, CalendarCheck, ClipboardList, GraduationCap, LineChart, MessageSquare, PieChart, School, Users, Wallet } from "lucide-react";
import { ToolbarControls } from "@/components/shell/toolbar";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { BarGraph, LineGraph, PieGraph } from "@/components/dashboard/charts-lazy";
import { Card } from "@/components/dashboard/parts";
import { Stat } from "@/components/reporting/widgets";
import { type Dashboard, words } from "@/components/reporting/types";
import { Alert } from "@/components/ui/section";
import { formatMoney } from "@/lib/labels";
import { serverGet } from "@/lib/server-api";
import { Moment } from "@/components/moment";

export const metadata = { title: "Dashboard · School Management" };

export default function DashboardPage(props: PageProps<"/[schoolId]/dashboard">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

// Dates arrive as plain days, so they are written without moving them into another time zone.
const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });

// What runs along the bottom of an empty graph: the days or months leading up to the school's today.
const recentDays = (today: string, count: number) => Array.from({ length: count }, (_, i) => dayLabel(new Date(Date.parse(`${today}T00:00:00Z`) - (count - 1 - i) * 86_400_000).toISOString().slice(0, 10)));
const recentMonths = (today: string, count: number) => Array.from({ length: count }, (_, i) => monthLabel(new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - count + i, 1)).toISOString().slice(0, 7)));
const slices = (rows: (readonly [string, number])[]) => rows.map(([label, value]) => ({ label, value, text: String(value) }));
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
          <h1 className="page-title">Dashboard</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {d.selected.length ? `Academic year: ${d.selected.map((y) => y.name).join(", ")}.` : "No academic year is active; choose one."} Figures as of <Moment value={d.generatedAt} />.
          </p>
        </div>
        <form method="get" aria-label="Choose academic year" className="data-toolbar">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="year" className="text-xs font-medium text-muted-foreground">Academic year</label>
            <select id="year" name="year" defaultValue={year} className="h-9 px-3 text-sm">
              <option value="">Active year(s)</option>
              {d.years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
            </select>
          </div>
          <button type="submit" className="btn btn-outline">Show</button>
        <ToolbarControls />
</form>
      </div>
      {nothing && <Alert tone="info">There is nothing here for your role. Ask a school administrator for the permissions you need.</Alert>}

      {!nothing && (
        <dl aria-label="Key figures" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 min-[110rem]:grid-cols-6">
          {d.students && <Stat icon={GraduationCap} label="Students on roll" value={d.students.active} hint={`${d.students.currentEnrollments} enrolled in a class`} href={report("student-directory")} />}
          {d.staff && <Stat icon={Users} tone="sky" label="Staff at work" value={d.staff.active} hint={`${d.staff.teachers} teaching now`} href={report("staff-directory")} />}
          {d.attendance && <Stat icon={CalendarCheck} tone="emerald" label="Attendance rate today" value={d.attendance.percentage === null ? "—" : `${d.attendance.percentage}%`} hint={d.attendance.registers === 0 ? "Awaiting the first register" : `${d.attendance.present} present, ${d.attendance.absent} absent`} />}
          {d.fees?.totals.map((t) => <Stat key={t.currency} icon={Wallet} tone="amber" label={`Fees still owed (${t.currency})`} value={formatMoney(t.outstanding, t.currency)} hint={`${formatMoney(t.paid, t.currency)} of ${formatMoney(t.assigned, t.currency)} received`} />)}
          {d.fees && d.fees.totals.length === 0 && <Stat icon={Wallet} tone="amber" label="Fees still owed" value="—" hint="Nothing charged this year" />}
          {d.exams && <Stat icon={ClipboardList} label="Results finalized" value={d.exams.results.finalized} hint={`${d.exams.results.calculated + d.exams.results.underReview + d.exams.results.approved} still in progress`} />}
          {d.notifications && d.notifications.failedDeliveries !== null && <Stat icon={MessageSquare} tone="rose" label="Messages not delivered" value={d.notifications.failedDeliveries} hint="Open delivery history to retry" href={`${base}/notifications/history`} />}
        </dl>
      )}

      {/* Three subjects, each a graph over time or by class beside a pie that sums it up. */}
      {!nothing && (
        <div className="grid gap-4 lg:grid-cols-3">
          {d.attendance && (
            <>
              <Card wide title="Attendance rate by day" icon={LineChart} description="The last 14 days with a submitted register.">
                <LineGraph label="Attendance rate by day" unit="percent" empty="No register has been submitted this year" placeholders={recentDays(d.date, 7)} data={d.attendance.trend.map((x) => ({ label: dayLabel(x.date), value: x.percentage ?? 0, text: x.percentage === null ? "Nothing counted" : `${x.percentage}% · ${x.present} of ${x.present + x.absent}` }))} />
              </Card>
              <Card title={`Attendance today (${d.date}, ${d.timeZone})`} icon={CalendarCheck} description={`Submitted registers only. A missing register is not an absence.${d.attendance.ownClassesOnly ? " Your classes only." : ""}`} actions={<Link className="link" href={report("attendance-daily")}>By class</Link>}>
                <PieGraph label="Attendance today" centre={d.attendance.percentage === null ? "—" : `${d.attendance.percentage}%`} caption="present" empty={`No register has been submitted for today.${d.attendance.draftRegisters ? ` ${d.attendance.draftRegisters} still in draft.` : ""}`} data={slices([["Present", d.attendance.present], ["Absent", d.attendance.absent], ["Not counted", d.attendance.notCounted], ["Unmarked", d.attendance.unmarked]])} />
              </Card>
            </>
          )}
          {d.fees && (
            <>
              <Card wide title="Fees received by month" icon={Banknote} description="Payments against this year's fees, without reversed ones.">
                {(d.fees.byMonth.length ? [...new Set(d.fees.byMonth.map((m) => m.currency))] : [""]).map((currency) => (
                  <BarGraph key={currency} label={`Fees received by month ${currency}`} unit="money" empty="No payment has been recorded this year" placeholders={recentMonths(d.date, 6)} data={d.fees!.byMonth.filter((m) => m.currency === currency).map((m) => ({ label: monthLabel(m.month), value: Number(m.paid), text: formatMoney(m.paid, currency) }))} />
                ))}
              </Card>
              <Card title="Fees collected and owed" icon={PieChart} description="Not an accounting statement." actions={<Link className="link" href={report("fee-outstanding")}>Outstanding balances</Link>}>
                {d.fees.totals.length === 0 && <PieGraph label="Fees collected and owed" empty="No fees are charged in this year." data={[]} />}
                {d.fees.totals.map((t) => {
                  const whole = Number(t.paid) + Number(t.outstanding);
                  return <PieGraph key={t.currency} label={`Fees collected and owed (${t.currency})`} centre={whole ? `${Math.round((Number(t.paid) / whole) * 100)}%` : "—"} caption="collected" empty="Nothing is owed or paid." data={[{ label: "Collected", value: Number(t.paid), text: formatMoney(t.paid, t.currency) }, { label: "Owed", value: Number(t.outstanding), text: formatMoney(t.outstanding, t.currency) }]} />;
                })}
              </Card>
            </>
          )}
          {d.students && (
            <>
              <Card wide title="Enrolment by class" icon={School} description="Students placed in each class this year." actions={<Link className="link" href={report("enrollment-by-unit")}>By class</Link>}>
                <BarGraph label="Enrolment by class" unit="count" empty="Nobody is enrolled in this year" placeholders={["Class 1", "Class 2", "Class 3", "Class 4", "Class 5", "Class 6"]} data={d.students.byUnit.map((u) => { const label = d.selected.length > 1 ? `${u.unit} (${u.year})` : u.unit; return { label, value: u.enrollments, text: `${u.enrollments} students` }; })} />
              </Card>
              <Card title="Students by status" icon={GraduationCap} actions={<Link className="link" href={report("student-status")}>By status</Link>}>
                <PieGraph ring={false} label="Students by status" empty="No student records yet." data={slices(d.students.byStatus.map((x) => [words(x.status), x.n]))} />
              </Card>
            </>
          )}
        </div>
      )}
    </div>
  );
}
