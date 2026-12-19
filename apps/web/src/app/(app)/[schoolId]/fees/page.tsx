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

export const metadata = { title: "Fees · School Management" };

export default function FeesPage(props: PageProps<"/[schoolId]/fees">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}

const linkButton = "inline-flex h-10 items-center rounded-md border border-foreground/20 px-4 text-sm font-medium hover:bg-foreground/5";

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const year = typeof raw.year === "string" && raw.year ? raw.year : undefined;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.fees.configurations.read")) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-2xl font-semibold">Fees</h1>
        <Alert tone="info">Fee configuration is not available to you. Use the links above for payments and reports you can open.</Alert>
        <FeeLinks schoolId={schoolId} can={can} />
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
  const select = "h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm";
  const manage = can.has("school.fees.configurations.manage");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Fees</h1>
          <p className="mt-1 text-sm text-foreground/70">Annual fees for groups of classes. A fee is given to each year&apos;s enrolment as a snapshot, so changing it later never alters fees already assigned.</p>
        </div>
        {manage && <Link className="inline-flex h-10 items-center rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90" href={`/${schoolId}/fees/new`}>New fee</Link>}
      </div>
      <FeeLinks schoolId={schoolId} can={can} />
      <form method="get" aria-label="Choose academic year" className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="fee-year-filter" className="text-sm font-medium">Academic year</label>
          <select id="fee-year-filter" name="year" defaultValue={year ?? ""} className={select}>
            <option value="">All years</option>
            {structure.data.years.map((y) => <option key={y.id} value={y.id}>{y.name} ({YEAR_STATUS[y.status]})</option>)}
          </select>
        </div>
        <button type="submit" className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90">Show</button>
      </form>

      {summary?.status === "ok" && summary.data.totals.length > 0 && (
        <Section title="Year at a glance">
          {summary.data.totals.map((t) => (
            <dl key={t.currency} aria-label="Year totals" className="grid gap-3 sm:grid-cols-4">
              <div><dt className="text-xs text-foreground/60">Assigned</dt><dd className="font-medium">{formatMoney(t.assigned, t.currency)}</dd></div>
              <div><dt className="text-xs text-foreground/60">Collected</dt><dd className="font-medium">{formatMoney(t.collected, t.currency)}</dd></div>
              <div><dt className="text-xs text-foreground/60">Outstanding</dt><dd className="font-medium">{formatMoney(t.outstanding, t.currency)}</dd></div>
              <div><dt className="text-xs text-foreground/60">Unpaid · partly · paid</dt><dd className="font-medium">{t.unpaid} · {t.partiallyPaid} · {t.fullyPaid}</dd></div>
            </dl>
          ))}
        </Section>
      )}

      <Section title="Fee configurations">
        {configs.data.items.length === 0 ? (
          <p className="text-sm text-foreground/70">No fees are configured{year ? " for this year" : ""} yet.</p>
        ) : (
          <table aria-label="Fee configurations" className="w-full text-left text-sm">
            <thead><tr className="border-b border-foreground/15"><th className="py-2 font-medium">Fee</th><th className="py-2 font-medium">Year</th><th className="py-2 font-medium">Classes</th><th className="py-2 text-right font-medium">Amount</th><th className="py-2 pl-4 font-medium">Assigned</th><th className="py-2 font-medium">Status</th></tr></thead>
            <tbody className="divide-y divide-foreground/10">
              {configs.data.items.map((c) => (
                <tr key={c.id}>
                  <td className="py-2">{manage ? <Link className="underline" href={`/${schoolId}/fees/${c.id}`}>{c.name}</Link> : c.name}</td>
                  <td className="py-2">{c.academicYear.name}</td>
                  <td className="py-2">{c.units.map((u) => u.name).join(", ")}</td>
                  <td className="py-2 text-right">{formatMoney(c.amount, c.currency)}</td>
                  <td className="py-2 pl-4">{c.assignmentCount}</td>
                  <td className="py-2"><Badge tone={c.status === "ACTIVE" ? "good" : "neutral"}>{c.status === "ACTIVE" ? "Active" : "Inactive"}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      {methods.status === "ok" && <PaymentMethodsPanel schoolId={schoolId} methods={methods.data.items} canManage={manage} />}
    </div>
  );
}

function FeeLinks({ schoolId, can }: { schoolId: string; can: Set<string> }) {
  return (
    <nav aria-label="Fee sections" className="flex flex-wrap gap-2">
      {can.has("school.fees.assignments.manage") && <Link className={linkButton} href={`/${schoolId}/fees/assign`}>Assign fees</Link>}
      {can.has("school.fees.payments.read") && <Link className={linkButton} href={`/${schoolId}/fees/payments`}>Payments</Link>}
      {can.has("school.fees.reports.read") && <Link className={linkButton} href={`/${schoolId}/fees/reports`}>Fee reports</Link>}
    </nav>
  );
}
