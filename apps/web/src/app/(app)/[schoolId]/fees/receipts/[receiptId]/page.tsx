import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { PrintButton } from "@/components/fees/print-button";
import { Alert } from "@/components/ui/section";
import { dateOnly, formatMoney } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { FeeReceipt } from "@/lib/types";
import { Moment } from "@/components/moment";

export const metadata = { title: "Receipt · School Management" };

export default function ReceiptPage(props: PageProps<"/[schoolId]/fees/receipts/[receiptId]">) {
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 p-8 print:max-w-none print:p-0">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string; receiptId: string }> }) {
  const { schoolId, receiptId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.fees.receipts.read")) return <Alert tone="warn">You do not have access to receipts.</Alert>;
  const result = await serverGet<FeeReceipt>(`/schools/${schoolId}/fees/receipts/${receiptId}`);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") notFound();
  const r = result.data;
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex justify-between gap-4 border-b border-foreground/10 py-2 text-sm"><dt className="text-foreground/70">{label}</dt><dd className="text-right font-medium">{value}</dd></div>
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between print:hidden">
        <Link className="underline text-sm" href={`/${schoolId}/fees/payments`}>← Payments</Link>
        <PrintButton />
      </div>
      <article aria-label={`Receipt ${r.number}`} className="rounded-lg border border-foreground/20 p-6 print:border-0">
        <header className="mb-4 border-b border-foreground/20 pb-4">
          <h1 className="text-xl font-semibold">{r.school.name}</h1>
          <p className="text-sm text-foreground/70">{[r.school.address, r.school.phone, r.school.email].filter(Boolean).join(" · ")}</p>
        </header>
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">Receipt {r.number}</h2>
          {r.status === "REVERSED" && <strong role="status" className="rounded border border-red-600 px-2 py-0.5 text-sm text-red-700">REVERSED</strong>}
        </div>
        {r.reversal && (
          <p className="mb-3 rounded bg-red-50 p-3 text-sm text-red-900 dark:bg-red-950 dark:text-red-100">
            This payment was reversed on <Moment value={r.reversal.reversedAt} /> by {r.reversal.reversedBy}. Reason: {r.reversal.reason}. The money is no longer counted as received.
          </p>
        )}
        <dl>
          {row("Student", r.student.name)}
          {r.student.admissionNumber && row("Admission number", r.student.admissionNumber)}
          {row("Academic year", r.academicYear)}
          {row("Class", r.class)}
          {row("Fee", r.feeDescription)}
          {row("Payment date", dateOnly(r.paidOn))}
          {row("Payment method", r.method)}
          {r.reference && row("Reference", r.reference)}
          {r.payerName && row("Paid by", r.payerName)}
          {row("Amount received", <span className="text-base">{formatMoney(r.amount, r.currency)}</span>)}
          {row("Balance after this payment", formatMoney(r.balanceAfter, r.currency))}
          {row("Issued by", r.issuedBy)}
          {row("Issued", <Moment value={r.issuedAt} />)}
        </dl>
      </article>
    </div>
  );
}
