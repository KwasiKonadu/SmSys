"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popup } from "@/components/ui/popup";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { dateOnly, formatMoney, PAYMENT_STATUS, paymentTone } from "@/lib/labels";
import type { FeeAssignmentDetail, FeeConfiguration, PaymentMethod, StudentFees } from "@/lib/types";
import { Moment } from "@/components/moment";
import { typedAmount, withCommas } from "@/lib/digits";

export interface FeeAccess { assign: boolean; payments: boolean; record: boolean; reverse: boolean; receipts: boolean }

type Row = StudentFees["enrollments"][number];

/**
 * A student's fees, enrolment by enrolment: what was assigned (a snapshot), what has been paid, receipts, and the
 * actions the user may take. The fee belongs to the enrolment; the student's own record holds no money.
 */
export function StudentFeesPanel({
  schoolId, fees, details, methods, configurations, access,
}: { schoolId: string; fees: StudentFees; details: Record<string, FeeAssignmentDetail>; methods: PaymentMethod[]; configurations: FeeConfiguration[]; access: FeeAccess }) {
  const { run, busy, error, fields, clear } = useMutation();
  const [reversing, setReversing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const activeMethods = methods.filter((m) => m.status === "ACTIVE");

  const [reason, setReason] = useState("");

  // Reversed payments of this student that nothing has replaced yet.
  const replaceable = Object.values(details).flatMap((d) => d.payments).filter((p) => p.reversal && !p.replacedBy);

  const close = () => { setReversing(null); setReason(""); clear(); };

  return (
    <Section title="Fees" description="The fee belongs to each year's enrolment. Earlier years keep their own fee and payments.">
      <div className="flex flex-col gap-4">
        {error && <Alert tone="error">{error}</Alert>}
        {notice && <Alert tone="good">{notice}</Alert>}
        {fees.totals.length > 0 && (
          <dl aria-label="Fee totals" className="grid gap-3 sm:grid-cols-3">
            {fees.totals.map((t) => (
              <div key={t.currency} className="contents">
                <div><dt className="text-xs text-muted-foreground">Charged</dt><dd className="font-medium">{formatMoney(t.assigned, t.currency)}</dd></div>
                <div><dt className="text-xs text-muted-foreground">Paid</dt><dd className="font-medium">{formatMoney(t.paid, t.currency)}</dd></div>
                <div><dt className="text-xs text-muted-foreground">Outstanding</dt><dd className="font-medium">{formatMoney(t.balance, t.currency)}</dd></div>
              </div>
            ))}
          </dl>
        )}
        {fees.enrollments.length === 0 && <p className="text-sm text-muted-foreground">Not enrolled in any academic year, so there are no fees.</p>}
        <ul aria-label="Fees by enrolment" className="flex flex-col gap-3">
          {fees.enrollments.map((e: Row) => {
            const detail = e.fee ? details[e.fee.id] : undefined;
            return (
              <li key={e.id} className="flex flex-col gap-2 panel p-3 text-sm" aria-label={`Fee for ${e.academicYear.name}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span><strong>{e.academicYear.name}</strong> · {e.unit.name}</span>
                  {e.fee ? (
                    <span className="flex items-center gap-2">
                      <Badge tone={paymentTone(e.fee.status)}>{PAYMENT_STATUS[e.fee.status]}</Badge>
                    </span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <Badge tone="neutral">No fee</Badge>
                      {access.assign && (
                        <Button variant="secondary" aria-label={`Charge fee for ${e.academicYear.name}`} disabled={busy !== null}
                          onClick={async () => { const r = await run(`assign-${e.id}`, `/schools/${schoolId}/fees/enrollments/${e.id}/assign`, { json: {} }); if (r.ok) setNotice(`Fee charged for ${e.academicYear.name}.`); }}>
                          Charge fee
                        </Button>
                      )}
                    </span>
                  )}
                </div>
                {e.fee && (
                  <>
                    <p>
                      {e.fee.description}: <strong>{formatMoney(e.fee.amount, e.fee.currency)}</strong> · paid {formatMoney(e.fee.paid, e.fee.currency)} · outstanding{" "}
                      <strong>{formatMoney(e.fee.balance, e.fee.currency)}</strong>
                      <span className="text-muted-foreground"> · charged {dateOnly(e.fee.assignedOn)} for {e.fee.unit.name}</span>
                    </p>
                    {detail && detail.payments.length > 0 && (
                      <table aria-label={`Payments for ${e.academicYear.name}`} className="w-full text-left">
                        <thead><tr className="border-b border-border text-xs text-muted-foreground"><th className="py-1 font-medium">Date</th><th className="py-1 font-medium">Receipt</th><th className="py-1 font-medium">Method</th><th className="py-1 text-right font-medium">Amount</th><th className="py-1 pl-3 font-medium">Status</th></tr></thead>
                        <tbody className="divide-y divide-border">
                          {detail.payments.map((p) => (
                            <tr key={p.id}>
                              <td className="py-1.5">{dateOnly(p.paidOn)}</td>
                              <td className="py-1.5">{p.receipt && access.receipts ? <Link className="link" href={`/${schoolId}/fees/receipts/${p.receipt.id}`}>{p.receipt.number}</Link> : p.receipt?.number ?? "—"}</td>
                              <td className="py-1.5">{p.method}{p.reference && <span className="text-muted-foreground"> · {p.reference}</span>}{p.replaces && <span className="text-muted-foreground"> · replaces {p.replaces.receiptNumber ?? "a reversed payment"}</span>}</td>
                              <td className="py-1.5 text-right">{formatMoney(p.amount, p.currency)}</td>
                              <td className="py-1.5 pl-3">
                                {p.reversal ? <span><Badge tone="bad">Reversed</Badge> <span className="text-muted-foreground">{p.reversal.reason} ({p.reversal.reversedBy}, <Moment value={p.reversal.reversedAt} />)</span></span>
                                  : access.reverse ? <Button variant="secondary" aria-label={`Reverse payment ${p.receipt?.number ?? p.id}`} onClick={() => { close(); setReversing(p.id); }}>Reverse</Button> : <Badge tone="good">Valid</Badge>}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {reversing && detail?.payments.some((p) => p.id === reversing) && (
                      <form noValidate role="group" aria-label="Confirm reversal" className="flex flex-col gap-2 rounded-lg border border-red-300 p-3" onSubmit={async (ev) => {
                        ev.preventDefault();
                        const r = await run("reverse", `/schools/${schoolId}/fees/payments/${reversing}/reverse`, { json: { reason } });
                        if (r.ok) { close(); setNotice("Payment reversed. The receipt is kept and marked as reversed."); }
                      }}>
                        <p className="text-sm">Reversing a payment cannot be undone. The payment and its receipt stay on record, marked reversed, and the balance is restored. To correct an amount, record a new payment afterwards.</p>
                        <TextAreaField id="reversal-reason" label="Reason for reversal" value={reason} onChange={(ev) => setReason(ev.target.value)} error={fields.reason} />
                        <div className="flex gap-2">
                          <Button type="submit" disabled={busy !== null}>{busy === "reverse" ? "Reversing…" : "Confirm reversal"}</Button>
                          <Button variant="secondary" type="button" onClick={close}>Cancel</Button>
                        </div>
                      </form>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {access.record && Number(e.fee.balance) > 0 && (
                        <Popup small variant="secondary" trigger="Record payment" label={`Record payment for ${e.academicYear.name}`} title="Record payment" description={`${e.academicYear.name} · ${e.unit.name}`}>
                          {(cancel) => <RecordPayment schoolId={schoolId} row={e} methods={activeMethods} replaceable={replaceable} done={(m) => { cancel(); setNotice(m); }} cancel={cancel} />}
                        </Popup>
                      )}
                      {access.assign && e.fee.paid === "0.00" && (
                        <Popup small variant="secondary" trigger="Correct fee" label={`Correct fee for ${e.academicYear.name}`} title="Correct fee" description={`${e.academicYear.name} · ${e.unit.name}`}>
                          {(cancel) => <CorrectFee schoolId={schoolId} row={e} configurations={configurations} done={(m) => { cancel(); setNotice(m); }} cancel={cancel} />}
                        </Popup>
                      )}
                    </div>
                    {e.earlierFees.length > 0 && (
                      <details className="text-muted-foreground">
                        <summary className="cursor-pointer">Earlier fees ({e.earlierFees.length})</summary>
                        <ul className="mt-1 list-disc pl-5">{e.earlierFees.map((f) => <li key={f.id}>{f.description}: {formatMoney(f.amount, f.currency)} ({f.unit.name}, replaced)</li>)}</ul>
                      </details>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {access.payments && fees.enrollments.length > 0 && (
          <p className="text-xs text-muted-foreground">Balances are calculated from the fee and its payments and reversals; nothing here can be edited after it is recorded.</p>
        )}
      </div>
    </Section>
  );
}

type Fee = NonNullable<Row["fee"]>;

/** The form to record one payment against a fee; made afresh each time the pop-up opens. */
function RecordPayment({ schoolId, row, methods, replaceable, done, cancel }: {
  schoolId: string; row: Row; methods: PaymentMethod[]; replaceable: FeeAssignmentDetail["payments"]; done: (message: string) => void; cancel: () => void;
}) {
  const fee = row.fee as Fee;
  const { run, busy, error, fields } = useMutation();
  const [form, setForm] = useState({ amount: "", paidOn: "", methodId: methods[0]?.id ?? "", reference: "", payerName: "", notes: "", replaces: "" });
  const [key] = useState(() => crypto.randomUUID());
  const [duplicate, setDuplicate] = useState(false);
  return (
    <form noValidate aria-label="Record payment" className="grid gap-3 sm:grid-cols-2" onSubmit={async (ev) => {
      ev.preventDefault();
      const r = await run("pay", `/schools/${schoolId}/fees/assignments/${fee.id}/payments`, {
        json: { amount: form.amount, methodId: form.methodId, paidOn: form.paidOn || undefined, reference: form.reference || undefined, payerName: form.payerName || undefined, notes: form.notes || undefined, idempotencyKey: key, confirmDuplicate: duplicate || undefined, replacesPaymentId: form.replaces || undefined },
      });
      if (r.ok) { done("Payment recorded. A receipt has been issued."); }
    }}>
      {error && <Alert tone="error">{error}</Alert>}
      <TextField id="pay-amount" label="Amount" inputMode="decimal" value={withCommas(form.amount)} onChange={(ev) => setForm({ ...form, amount: typedAmount(ev.target as HTMLInputElement) })} error={fields.amount} hint={`Outstanding: ${formatMoney(fee.balance, fee.currency)}`} />
      <TextField id="pay-date" label="Payment date" type="date" value={form.paidOn} onChange={(ev) => setForm({ ...form, paidOn: ev.target.value })} error={fields.paidOn} hint="Leave empty for today." />
      <SelectField id="pay-method" label="Payment method" value={form.methodId} onChange={(ev) => setForm({ ...form, methodId: ev.target.value })} options={Object.fromEntries(methods.map((m) => [m.id, m.name]))} error={fields.methodId} />
      <TextField id="pay-reference" label="Reference number" value={form.reference} onChange={(ev) => setForm({ ...form, reference: ev.target.value })} error={fields.reference} />
      <TextField id="pay-payer" label="Paid by" value={form.payerName} onChange={(ev) => setForm({ ...form, payerName: ev.target.value })} error={fields.payerName} />
      <TextField id="pay-notes" label="Notes" value={form.notes} onChange={(ev) => setForm({ ...form, notes: ev.target.value })} error={fields.notes} />
      {replaceable.length > 0 && (
        <SelectField id="pay-replaces" label="Replaces a reversed payment" value={form.replaces} onChange={(ev) => setForm({ ...form, replaces: ev.target.value })} error={fields.replacesPaymentId}
          options={{ "": "No, a new payment", ...Object.fromEntries(replaceable.map((p) => [p.id, `${p.receipt ? `Receipt ${p.receipt.number}` : dateOnly(p.paidOn)} · ${formatMoney(p.amount, p.currency)}`])) }} />
      )}
      {error && /identical payment/.test(error) && (
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={duplicate} onChange={(ev) => setDuplicate(ev.target.checked)} /> This is a separate payment, not a repeat</label>
      )}
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" disabled={busy !== null}>{busy === "pay" ? "Recording…" : "Record payment"}</Button>
        <Button variant="secondary" type="button" onClick={cancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** The form to correct a fee that has no payments; made afresh each time the pop-up opens. */
function CorrectFee({ schoolId, row, configurations, done, cancel }: {
  schoolId: string; row: Row; configurations: FeeConfiguration[]; done: (message: string) => void; cancel: () => void;
}) {
  const fee = row.fee as Fee;
  const { run, busy, error, fields } = useMutation();
  const [reason, setReason] = useState("");
  const [withdraw, setWithdraw] = useState(false);
  return (
    <form noValidate aria-label="Correct fee" className="flex flex-col gap-3" onSubmit={async (ev) => {
      ev.preventDefault();
      const r = await run("correct", `/schools/${schoolId}/fees/assignments/${fee.id}/correct`, { json: { reason, withdraw: withdraw || undefined } });
      if (r.ok) done(withdraw ? "The fee was withdrawn. The original stays on record." : "The fee was corrected. The original stays on record.");
    }}>
      {error && <Alert tone="error">{error}</Alert>}
      <p className="text-sm">For a genuine mistake only. The original charge is kept with your reason, and {withdraw ? "no fee is left for this year" : `the fee that applies to ${row.unit.name} now takes its place (${configurations.find((c) => c.units.some((u) => u.id === row.unit.id) && c.academicYear.id === row.academicYear.id && c.status === "ACTIVE")?.name ?? "none is configured"})`}.</p>
      <TextAreaField id="correct-reason" label="Reason for the correction" value={reason} onChange={(ev) => setReason(ev.target.value)} error={fields.reason} />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={withdraw} onChange={(ev) => setWithdraw(ev.target.checked)} /> Withdraw the fee without a replacement</label>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy !== null}>{busy === "correct" ? "Saving…" : "Confirm correction"}</Button>
        <Button variant="secondary" type="button" onClick={cancel}>Cancel</Button>
      </div>
    </form>
  );
}
