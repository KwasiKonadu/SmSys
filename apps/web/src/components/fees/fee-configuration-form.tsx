"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import type { FeeConfiguration, StructureUnit } from "@/lib/types";
import { typedAmount, withCommas } from "@/lib/digits";

type Year = { id: string; name: string; status: string };

/**
 * Creates or edits an annual fee for a group of the school's own classes. After the fee has been given to an
 * enrolment its amount and classes are fixed (the API refuses), so the form shows them read-only then.
 */
export function FeeConfigurationForm({
  schoolId, years, units, fee, currency,
}: { schoolId: string; years: Year[]; units: StructureUnit[]; fee?: FeeConfiguration; currency: string }) {
  const router = useRouter();
  const { run, busy, error, fields } = useMutation();
  const [yearId, setYearId] = useState(fee?.academicYear.id ?? "");
  const [name, setName] = useState(fee?.name ?? "");
  const [description, setDescription] = useState(fee?.description ?? "");
  const [amount, setAmount] = useState(fee?.amount ?? "");
  const [status, setStatus] = useState<"ACTIVE" | "INACTIVE">(fee?.status ?? "ACTIVE");
  const [unitIds, setUnitIds] = useState<string[]>(fee?.units.map((u) => u.id) ?? []);
  const [saved, setSaved] = useState(false);
  const open = years.filter((y) => y.status !== "COMPLETED" && y.status !== "ARCHIVED");
  const choices = units.filter((u) => u.status === "ACTIVE" && yearId && (u.academicYearId === null || u.academicYearId === yearId));

  const toggle = (id: string) => setUnitIds((current) => (current.includes(id) ? current.filter((u) => u !== id) : [...current, id]));

  return (
    <form
      noValidate
      aria-label={fee ? "Edit fee" : "New fee"}
      className="flex max-w-xl flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setSaved(false);
        if (fee) {
          const result = await run<FeeConfiguration>("save", `/schools/${schoolId}/fees/configurations/${fee.id}`, {
            method: "PATCH",
            json: { name, description: description.trim() === "" ? null : description, status, expectedUpdatedAt: fee.updatedAt, amount, unitIds },
          });
          if (result.ok) setSaved(true);
        } else {
          const result = await run<FeeConfiguration>("save", `/schools/${schoolId}/fees/configurations`, {
            json: { academicYearId: yearId, name, description: description.trim() === "" ? undefined : description, amount, unitIds },
            refresh: false,
          });
          if (result.ok) router.push(`/${schoolId}/fees?year=${yearId}`);
        }
      }}
    >
      {error && <Alert tone="error">{error}</Alert>}
      {saved && <Alert tone="good">Saved.</Alert>}
      {fee ? (
        <p className="text-sm">Academic year: <strong>{fee.academicYear.name}</strong></p>
      ) : (
        <SelectField id="fee-year" label="Academic year" value={yearId} onChange={(e) => { setYearId(e.target.value); setUnitIds([]); }} options={Object.fromEntries(open.map((y) => [y.id, y.name]))} error={fields.academicYearId} />
      )}
      <TextField id="fee-name" label="Fee name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} hint="Your own name for the group, for example “Lower school”." />
      <TextField id="fee-description" label="Description" value={description} onChange={(e) => setDescription(e.target.value)} error={fields.description} />
      <TextField
        id="fee-amount" label={`Annual amount (${fee?.currency ?? currency})`} inputMode="decimal" value={withCommas(amount)} onChange={(e) => setAmount(typedAmount(e.target as HTMLInputElement))}
        error={fields.amount} hint="Every student in the group's classes is charged this amount."
      />
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">Classes in this fee group</legend>
        {!yearId && <p className="text-sm text-muted-foreground">Choose an academic year to see its classes.</p>}
        {yearId && choices.length === 0 && <p className="text-sm text-muted-foreground">This year has no classes to choose from.</p>}
        <div className="grid grid-cols-2 gap-1">
          {choices.map((u) => (
            <label key={u.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={unitIds.includes(u.id)} onChange={() => toggle(u.id)} />
              {u.name}
            </label>
          ))}
        </div>
        {fields.unitIds && <p className="text-sm text-destructive">{fields.unitIds}</p>}
      </fieldset>
      {fee && (
        <SelectField id="fee-status" label="Status" value={status} onChange={(e) => setStatus(e.target.value as "ACTIVE" | "INACTIVE")} options={{ ACTIVE: "Active", INACTIVE: "Inactive" }} placeholder="" hint="An inactive fee is not charged to new students. Fees already charged are unaffected." />
      )}
      <div>
        <Button type="submit" disabled={busy !== null}>{busy ? "Saving…" : fee ? "Save changes" : "Create fee"}</Button>
      </div>
    </form>
  );
}
