import { MoreFilters } from "@/components/shell/toolbar-parts";
import { ToolbarControls } from "@/components/shell/toolbar";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { Pager } from "@/components/ui/pager";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/section";
import { dateOnly, formatMoney } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { FeePayment, Paged, Structure } from "@/lib/types";
import { DateInput } from "@/components/ui/date-input";

export const metadata = { title: "Payments · School Management" };

const FILTERS = ["academicYearId", "unitId", "from", "to", "state", "search"] as const;

export default function PaymentsPage(props: PageProps<"/[schoolId]/fees/payments">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.fees.payments.read")) return <Alert tone="warn">You do not have access to payments.</Alert>;
  const query = new URLSearchParams();
  for (const key of FILTERS) { const v = raw[key]; if (typeof v === "string" && v.trim()) query.set(key, v.trim()); }
  const page = typeof raw.page === "string" && /^\d+$/.test(raw.page) ? raw.page : "1";
  const [list, structure] = await Promise.all([
    serverGet<Paged<FeePayment>>(`/schools/${schoolId}/fees/payments?${new URLSearchParams([...query, ["page", page]])}`),
    serverGet<Structure>(`/schools/${schoolId}/structure`),
  ]);
  if (list.status === "unauthenticated") redirect("/login?reason=expired");
  if (list.status !== "ok" || structure.status !== "ok") notFound();
  const { items, total, pageSize } = list.data;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const select = "h-9 px-3 text-sm";
  const input = "h-9 px-3 text-sm";
  const exportQuery = new URLSearchParams([...query].filter(([k]) => k !== "search"));
  exportQuery.set("kind", "payments");
  const linkTo = (n: number) => `?${new URLSearchParams([...query, ["page", String(n)]])}`;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Breadcrumb items={[{ label: "Fees", href: `/${schoolId}/fees` }, { label: "Payments" }]} />
          <h1 className="mt-2 page-title">Payments</h1>
          <p className="mt-1 text-sm text-muted-foreground">Every payment received, including reversed ones, newest first.</p>
        </div>
      </div>
      <form method="get" aria-label="Filter payments" className="data-toolbar">
        <div className="flex flex-col gap-1.5"><label htmlFor="pf-search" className="text-xs font-medium text-muted-foreground">Student</label><input id="pf-search" name="search" defaultValue={raw.search as string | undefined} className={input} placeholder="Name or admission number" /></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="pf-year" className="text-xs font-medium text-muted-foreground">Academic year</label>
          <select id="pf-year" name="academicYearId" defaultValue={(raw.academicYearId as string | undefined) ?? ""} className={select}><option value="">All years</option>{structure.data.years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}</select></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="pf-class" className="text-xs font-medium text-muted-foreground">Class</label>
          <select id="pf-class" name="unitId" defaultValue={(raw.unitId as string | undefined) ?? ""} className={select}><option value="">All classes</option>{structure.data.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="pf-state" className="text-xs font-medium text-muted-foreground">Show</label>
          <select id="pf-state" name="state" defaultValue={(raw.state as string | undefined) ?? "all"} className={select}><option value="all">All payments</option><option value="valid">Valid only</option><option value="reversed">Reversed only</option></select></div>
        <button type="submit" className="btn btn-outline">Apply</button>
        <MoreFilters active={[raw.from, raw.to].filter(Boolean).length}>
          <div className="flex flex-col gap-1.5"><label htmlFor="pf-from" className="text-xs font-medium text-muted-foreground">From</label><DateInput id="pf-from" name="from" defaultValue={raw.from as string | undefined} className={input} /></div>
          <div className="flex flex-col gap-1.5"><label htmlFor="pf-to" className="text-xs font-medium text-muted-foreground">To</label><DateInput id="pf-to" name="to" defaultValue={raw.to as string | undefined} className={input} /></div>
        </MoreFilters>
        <ToolbarControls />
<div className="toolbar-actions">
          {can.has("school.fees.export") && (
          <a className="btn btn-outline" href={`/api/schools/${schoolId}/fees/export?${exportQuery}`}>Export CSV</a>
          )}
        </div>
      </form>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No payments match.</p>
      ) : (
        <table aria-label="Payment history" className="w-full text-left text-sm">
          <thead><tr className="border-b border-navy-200"><th className="py-2 font-medium">Date</th><th className="py-2 font-medium">Receipt</th><th className="py-2 font-medium">Student</th><th className="py-2 font-medium">Year · class</th><th className="py-2 font-medium">Method</th><th className="py-2 text-right font-medium">Amount</th><th className="py-2 pl-4 font-medium">Status</th></tr></thead>
          <tbody className="divide-y divide-border">
            {items.map((p) => (
              <tr key={p.id}>
                <td className="py-2">{dateOnly(p.paidOn)}</td>
                <td className="py-2">{p.receipt && can.has("school.fees.receipts.read") ? <Link className="link" href={`/${schoolId}/fees/receipts/${p.receipt.id}`}>{p.receipt.number}</Link> : p.receipt?.number ?? "—"}</td>
                <td className="py-2"><Link className="link" href={`/${schoolId}/students/${p.student.id}`}>{p.student.name}</Link>{p.student.admissionNumber && <span className="text-muted-foreground"> · {p.student.admissionNumber}</span>}</td>
                <td className="py-2">{p.assignment.academicYear} · {p.assignment.class}</td>
                <td className="py-2">{p.method}</td>
                <td className="py-2 text-right">{formatMoney(p.amount, p.currency)}</td>
                <td className="py-2 pl-4">{p.reversal ? <span title={p.reversal.reason}><Badge tone="bad">Reversed</Badge></span> : <Badge tone="good">Valid</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {pages > 1 && (
        <Pager page={Number(page)} pageSize={pageSize} total={total} href={linkTo} />
      )}
    </div>
  );
}
