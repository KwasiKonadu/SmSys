"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { formatMoney, fromCents, toCents } from "@/lib/labels";
import type { FeeBulkPreview } from "@/lib/types";

/**
 * Previews who would be charged what, lets the user choose, and assigns the chosen enrolments together after an
 * explicit confirmation. Enrolments that already have a fee, or whose class has no fee, cannot be chosen.
 */
export function BulkAssign({ schoolId, preview }: { schoolId: string; preview: FeeBulkPreview }) {
  const { run, busy, error } = useMutation();
  const eligible = preview.items.filter((i) => i.eligible);
  const [chosen, setChosen] = useState<Set<string>>(new Set(eligible.map((i) => i.enrollmentId)));
  const [reviewing, setReviewing] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [result, setResult] = useState<{ count: number; totals: { currency: string; amount: string }[] } | null>(null);

  const selected = eligible.filter((i) => chosen.has(i.enrollmentId));
  const totals = new Map<string, bigint>();
  for (const i of selected) totals.set(i.proposed!.currency, (totals.get(i.proposed!.currency) ?? BigInt(0)) + toCents(i.proposed!.amount));

  async function confirm() {
    setProblems([]);
    const r = await run<{ count: number; totals: { currency: string; amount: string }[] }>("assign", `/schools/${schoolId}/fees/assignments/bulk`, {
      json: { academicYearId: preview.academicYear.id, enrollmentIds: selected.map((i) => i.enrollmentId) },
    });
    if (r.ok) { setResult(r.data); setReviewing(false); }
  }

  if (result) {
    return (
      <Alert tone="good">
        Assigned fees to {result.count} enrolment(s): {result.totals.map((t) => formatMoney(t.amount, t.currency)).join(", ")}. You can close this page or choose another class.
      </Alert>
    );
  }

  return (
    <Section title={`Enrolments in ${preview.academicYear.name}`} description={`${preview.summary.eligible} can be given a fee now, ${preview.summary.alreadyAssigned} already have one, ${preview.summary.withoutFee} have no fee configured for their class.`}>
      <div className="flex flex-col gap-4">
        {error && <Alert tone="error">{error}</Alert>}
        {problems.length > 0 && <Alert tone="error">{problems.join(" ")}</Alert>}
        {preview.truncated && <Alert tone="warn">Only the first 2,000 enrolments are shown. Narrow the class and try again.</Alert>}
        {preview.items.length === 0 ? (
          <p className="text-sm text-foreground/70">There are no enrolments without a fee for this selection.</p>
        ) : (
          <table aria-label="Enrolments to assign" className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-foreground/15">
                <th className="w-8 py-2"><span className="sr-only">Choose</span></th>
                <th className="py-2 font-medium">Student</th>
                <th className="py-2 font-medium">Class</th>
                <th className="py-2 text-right font-medium">Fee</th>
                <th className="py-2 pl-4 font-medium">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/10">
              {preview.items.map((i) => (
                <tr key={i.enrollmentId}>
                  <td className="py-2">
                    <input type="checkbox" aria-label={`Assign a fee to ${i.student.name}`} disabled={!i.eligible || reviewing} checked={i.eligible && chosen.has(i.enrollmentId)}
                      onChange={() => setChosen((c) => { const n = new Set(c); if (n.has(i.enrollmentId)) n.delete(i.enrollmentId); else n.add(i.enrollmentId); return n; })} />
                  </td>
                  <td className="py-2">{i.student.name}{i.student.admissionNumber && <span className="text-foreground/60"> · {i.student.admissionNumber}</span>}</td>
                  <td className="py-2">{i.unit.name}</td>
                  <td className="py-2 text-right">{i.assigned ? formatMoney(i.assigned.amount, i.assigned.currency) : i.proposed ? formatMoney(i.proposed.amount, i.proposed.currency) : "—"}</td>
                  <td className="py-2 pl-4">{i.reason ? <Badge tone="neutral">{i.reason}</Badge> : <span className="text-foreground/60">{i.proposed?.name}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {eligible.length > 0 && !reviewing && (
          <div className="flex items-center gap-3">
            <Button disabled={selected.length === 0} onClick={() => { setProblems([]); setReviewing(true); }}>Review assignment</Button>
            <span className="text-sm text-foreground/70">{selected.length} of {eligible.length} chosen</span>
          </div>
        )}
        {reviewing && (
          <div role="group" aria-label="Confirm assignment" className="flex flex-col gap-3 rounded-md border border-foreground/25 p-4">
            <p className="text-sm">
              You are about to assign fees to <strong>{selected.length}</strong> enrolment(s) in {preview.academicYear.name}, totalling{" "}
              <strong>{[...totals].map(([currency, cents]) => formatMoney(fromCents(cents), currency)).join(", ")}</strong>. Each fee is recorded as it is now and does not change if the fee is edited later.
            </p>
            <div className="flex gap-2">
              <Button onClick={confirm} disabled={busy !== null}>{busy ? "Assigning…" : "Confirm and assign"}</Button>
              <Button variant="secondary" onClick={() => setReviewing(false)} disabled={busy !== null}>Back</Button>
            </div>
          </div>
        )}
      </div>
    </Section>
  );
}
