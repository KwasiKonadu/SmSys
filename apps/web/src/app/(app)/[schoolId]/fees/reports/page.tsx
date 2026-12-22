import { ToolbarControls } from "@/components/shell/toolbar";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { formatMoney, PAYMENT_STATUS, paymentTone, YEAR_STATUS } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { FeeAssignment, FeeGroupTotals, FeeSummary, Paged, Structure } from "@/lib/types";
import { ClickableRow } from "@/components/ui/clickable-row";

export const metadata = { title: "Fee reports · School Management" };

export default function FeeReportsPage(props: PageProps<"/[schoolId]/fees/reports">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

function Totals({ label, rows }: { label: string; rows: FeeGroupTotals[] }) {
  return (
    <table aria-label={label} className="w-full text-left text-sm">
      <thead><tr className="border-b border-navy-200"><th className="py-2 font-medium">{label.replace(/^Fees /, "").replace(/^by /, "").replace(/^./, (c) => c.toUpperCase())}</th><th className="py-2 text-right font-medium">Charged</th><th className="py-2 text-right font-medium">Collected</th><th className="py-2 text-right font-medium">Outstanding</th><th className="py-2 pl-4 text-right font-medium">Unpaid / partly / paid</th></tr></thead>
      <tbody className="divide-y divide-border">
        {rows.map((r) => (
          <tr key={`${r.key}-${r.currency}`}>
            <th scope="row" className="py-2 font-normal">{r.label}</th>
            <td className="py-2 text-right">{formatMoney(r.assigned, r.currency)}</td>
            <td className="py-2 text-right">{formatMoney(r.collected, r.currency)}</td>
            <td className="py-2 text-right">{formatMoney(r.outstanding, r.currency)}</td>
            <td className="py-2 pl-4 text-right">{r.unpaid} / {r.partiallyPaid} / {r.fullyPaid}</td>
          </tr>
        ))}
        {rows.length === 0 && <tr><td colSpan={5} className="py-2 text-muted-foreground">Nothing to show.</td></tr>}
      </tbody>
    </table>
  );
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const one = (key: string) => (typeof raw[key] === "string" && raw[key] !== "" ? (raw[key] as string) : undefined);
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.fees.reports.read")) return <Alert tone="warn">You do not have access to fee reports.</Alert>;
  const year = one("year");
  const status = one("status");
  const unitId = one("class");
  const filters = new URLSearchParams({ ...(year && { academicYearId: year }), ...(status && { status }), ...(unitId && { unitId }) });
  const [summary, list, structure] = await Promise.all([
    serverGet<FeeSummary>(`/schools/${schoolId}/fees/reports/summary${year ? `?academicYearId=${year}` : ""}`),
    can.has("school.fees.assignments.read") ? serverGet<Paged<FeeAssignment>>(`/schools/${schoolId}/fees/assignments?${new URLSearchParams([...filters, ["pageSize", "100"]])}`) : null,
    serverGet<Structure>(`/schools/${schoolId}/structure`),
  ]);
  if (summary.status === "unauthenticated") redirect("/login?reason=expired");
  if (summary.status !== "ok" || structure.status !== "ok") notFound();
  const select = "h-9 px-3 text-sm";
  const exportQuery = new URLSearchParams(filters);
  exportQuery.set("kind", "assignments");
  const s = summary.data;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Breadcrumb items={[{ label: "Reports", href: `/${schoolId}/reporting` }, { label: "Fee reports" }]} />
          <h1 className="mt-2 page-title">Fee reports</h1>
          <p className="mt-1 text-sm text-muted-foreground">Calculated from the fees charged and the payments and reversals recorded. Reversed payments are not counted as collected.</p>
        </div>
      </div>
      <form method="get" aria-label="Filter report" className="data-toolbar">
        <div className="flex flex-col gap-1.5"><label htmlFor="rf-year" className="text-xs font-medium text-muted-foreground">Academic year</label>
          <select id="rf-year" name="year" defaultValue={year ?? ""} className={select}><option value="">All years</option>{structure.data.years.map((y) => <option key={y.id} value={y.id}>{y.name} ({YEAR_STATUS[y.status]})</option>)}</select></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="rf-class" className="text-xs font-medium text-muted-foreground">Class</label>
          <select id="rf-class" name="class" defaultValue={unitId ?? ""} className={select}><option value="">All classes</option>{structure.data.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="rf-status" className="text-xs font-medium text-muted-foreground">Payment status</label>
          <select id="rf-status" name="status" defaultValue={status ?? ""} className={select}><option value="">All statuses</option>{["UNPAID", "PARTIALLY_PAID", "PAID", "REVERSED"].map((v) => <option key={v} value={v}>{PAYMENT_STATUS[v]}</option>)}</select></div>
        <button type="submit" className="btn btn-outline">Show</button>
        <ToolbarControls />
<div className="toolbar-actions">
          {can.has("school.fees.export") && <a className="btn btn-outline" href={`/api/schools/${schoolId}/fees/export?${exportQuery}`}>Export CSV</a>}
        </div>
      </form>
      <Section title="Overall"><Totals label="Fees overall" rows={s.totals} />{s.reversedPaymentCount > 0 && <p className="mt-3 text-sm text-muted-foreground">{s.reversedPaymentCount} payment(s) have been reversed. <Link className="link" href={`/${schoolId}/fees/payments?state=reversed`}>See them</Link>.</p>}</Section>
      <Section title="By academic year"><Totals label="Fees by academic year" rows={s.byYear} /></Section>
      <Section title="By fee group"><Totals label="Fees by fee group" rows={s.byGroup} /></Section>
      <Section title="By class"><Totals label="Fees by class" rows={s.byUnit} /></Section>
      {list?.status === "ok" && (
        <Section title="Students" description={`${list.data.total} fee(s) match${list.data.total > list.data.items.length ? `; the first ${list.data.items.length} are shown. Export for the full list.` : "."}`}>
          <table aria-label="Student fees" className="w-full text-left text-sm">
            <thead><tr className="border-b border-navy-200"><th className="py-2 font-medium">Student</th><th className="py-2 font-medium">Year · class</th><th className="py-2 text-right font-medium">Fee</th><th className="py-2 text-right font-medium">Paid</th><th className="py-2 text-right font-medium">Outstanding</th><th className="py-2 pl-4 font-medium">Status</th></tr></thead>
            <tbody className="divide-y divide-border">
              {list.data.items.map((a) => (
                <ClickableRow key={a.id} href={`/${schoolId}/students/${a.student.id}`}>
                  <td className="py-2"><Link className="link" href={`/${schoolId}/students/${a.student.id}`}>{a.student.name}</Link></td>
                  <td className="py-2">{a.academicYear.name} · {a.unit.name}</td>
                  <td className="py-2 text-right">{formatMoney(a.amount, a.currency)}</td>
                  <td className="py-2 text-right">{formatMoney(a.paid, a.currency)}</td>
                  <td className="py-2 text-right">{formatMoney(a.balance, a.currency)}</td>
                  <td className="py-2 pl-4"><Badge tone={paymentTone(a.status)}>{PAYMENT_STATUS[a.status]}</Badge></td>
                </ClickableRow>
              ))}
              {list.data.items.length === 0 && <tr><td colSpan={6} className="py-2 text-muted-foreground">No students match.</td></tr>}
            </tbody>
          </table>
        </Section>
      )}
    </div>
  );
}
