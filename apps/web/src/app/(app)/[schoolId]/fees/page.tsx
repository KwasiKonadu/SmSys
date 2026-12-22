import { Plus } from "lucide-react";
import { ToolbarControls } from "@/components/shell/toolbar";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { PaymentMethodsPanel } from "@/components/fees/payment-methods-panel";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { formatMoney, YEAR_STATUS } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { FeeConfiguration, FeeSummary, PaymentMethod, Structure } from "@/lib/types";
import { ClickableRow } from "@/components/ui/clickable-row";

export const metadata = { title: "Fees · School Management" };

export default function FeesPage(props: PageProps<"/[schoolId]/fees">) {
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
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.fees.configurations.read")) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="page-title">Fees</h1>
        <Alert tone="info">Fee configuration is not available to you. Use the links above for payments and reports you can open.</Alert>
      </div>
    );
  }
  const [configs, structure, methods, summary] = await Promise.all([
    serverGet<{ items: FeeConfiguration[] }>(`/schools/${schoolId}/fees/configurations${year ? `?academicYearId=${year}` : ""}`),
    serverGet<Structure>(`/schools/${schoolId}/structure`),
    serverGet<{ items: PaymentMethod[] }>(`/schools/${schoolId}/fees/payment-methods`),
    can.has("school.fees.reports.read") && year ? serverGet<FeeSummary>(`/schools/${schoolId}/fees/reports/summary?academicYearId=${year}`) : null,
  ]);
  if (configs.status === "unauthenticated") redirect("/login?reason=expired");
  if (configs.status !== "ok" || structure.status !== "ok") notFound();
  const select = "h-9 px-3 text-sm";
  const manage = can.has("school.fees.configurations.manage");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Fees</h1>
          <p className="mt-1 text-sm text-muted-foreground">Annual fees for groups of classes. Every student in those classes is charged automatically.</p>
        </div>
      </div>
      <form method="get" aria-label="Choose academic year" className="data-toolbar">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="fee-year-filter" className="text-xs font-medium text-muted-foreground">Academic year</label>
          <select id="fee-year-filter" name="year" defaultValue={year ?? ""} className={select}>
            <option value="">All years</option>
            {structure.data.years.map((y) => <option key={y.id} value={y.id}>{y.name} ({YEAR_STATUS[y.status]})</option>)}
          </select>
        </div>
        <button type="submit" className="btn btn-outline">Show</button>
        <ToolbarControls />
<div className="toolbar-actions">
          {manage && <Link className="btn btn-primary" href={`/${schoolId}/fees/new`}><Plus aria-hidden className="h-4 w-4" />New fee</Link>}
        </div>
      </form>

      {summary?.status === "ok" && summary.data.totals.length > 0 && (
        <Section title="Year at a glance">
          {summary.data.totals.map((t) => (
            <dl key={t.currency} aria-label="Year totals" className="grid gap-3 sm:grid-cols-4">
              <div><dt className="text-xs text-muted-foreground">Charged</dt><dd className="font-medium">{formatMoney(t.assigned, t.currency)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Collected</dt><dd className="font-medium">{formatMoney(t.collected, t.currency)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Outstanding</dt><dd className="font-medium">{formatMoney(t.outstanding, t.currency)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Unpaid · partly · paid</dt><dd className="font-medium">{t.unpaid} · {t.partiallyPaid} · {t.fullyPaid}</dd></div>
            </dl>
          ))}
        </Section>
      )}

      <Section title="Fee configurations">
        {configs.data.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No fees are configured{year ? " for this year" : ""} yet.</p>
        ) : (
          <table aria-label="Fee configurations" className="w-full text-left text-sm">
            <thead><tr className="border-b border-navy-200"><th className="py-2 font-medium">Fee</th><th className="py-2 font-medium">Year</th><th className="py-2 font-medium">Classes</th><th className="py-2 text-right font-medium">Amount</th><th className="py-2 pl-4 font-medium">Students</th><th className="py-2 font-medium">Status</th></tr></thead>
            <tbody className="divide-y divide-border">
              {configs.data.items.map((c) => (
                <ClickableRow key={c.id} href={manage ? `/${schoolId}/fees/${c.id}` : undefined}>
                  <td className="py-2">{manage ? <Link className="link" href={`/${schoolId}/fees/${c.id}`}>{c.name}</Link> : c.name}</td>
                  <td className="py-2">{c.academicYear.name}</td>
                  <td className="py-2">{c.units.map((u) => u.name).join(", ")}</td>
                  <td className="py-2 text-right">{formatMoney(c.amount, c.currency)}</td>
                  <td className="py-2 pl-4">{c.assignmentCount}</td>
                  <td className="py-2"><Badge tone={c.status === "ACTIVE" ? "good" : "neutral"}>{c.status === "ACTIVE" ? "Active" : "Inactive"}</Badge></td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      {methods.status === "ok" && <PaymentMethodsPanel schoolId={schoolId} methods={methods.data.items} canManage={manage} />}
    </div>
  );
}
