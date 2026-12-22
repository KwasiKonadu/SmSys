"use client";

import { useRouter } from "next/navigation";
import { type ChangeEvent, useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { GENDERS, STAFF_TYPE } from "@/lib/labels";
import type { StaffProfile } from "@/lib/types";

const TEXT = [
  "staffNumber", "firstName", "otherNames", "lastName", "dateOfBirth", "email", "phone", "addressLine", "town", "region",
  "nationality", "emergencyContactName", "emergencyContactPhone", "dateJoined",
] as const;
type Key = (typeof TEXT)[number];

const initial = (p?: StaffProfile) => Object.fromEntries(TEXT.map((f) => [f, p?.[f] ?? ""])) as Record<Key, string>;

/**
 * Registers or edits a member of staff. Only the names are required: a profile
 * may be saved incomplete and finished later. A login account is never needed here.
 */
export function StaffForm({
  schoolId,
  staff,
  designations,
  departments,
  canManage = true,
}: {
  schoolId: string;
  staff?: StaffProfile;
  designations: { id: string; name: string }[];
  departments?: { id: string; name: string }[];
  canManage?: boolean;
}) {
  const router = useRouter();
  const { run, busy, error, fields } = useMutation();
  const [values, setValues] = useState(() => initial(staff));
  const [gender, setGender] = useState(staff?.gender ?? "");
  const [staffType, setStaffType] = useState<string>(staff?.staffType ?? "TEACHING");
  const [designationId, setDesignationId] = useState(staff?.designationId ?? "");
  const [departmentIds, setDepartmentIds] = useState<string[]>([]);
  const [extra, setExtra] = useState<{ key: string; value: string }[]>(() => Object.entries(staff?.extra ?? {}).map(([key, value]) => ({ key, value })));
  const [saved, setSaved] = useState(false);

  const set = (name: Key) => (event: ChangeEvent<HTMLInputElement>) => {
    setSaved(false);
    setValues((v) => ({ ...v, [name]: event.target.value }));
  };
  const text = (name: Key, label: string, extraProps: Record<string, unknown> = {}) => (
    <TextField id={name} label={label} value={values[name]} onChange={set(name)} error={fields[name]} disabled={!canManage} {...extraProps} />
  );

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaved(false);
    const clean = Object.fromEntries(TEXT.map((f) => [f, values[f].trim()]));
    const json: Record<string, unknown> = {
      ...(staff ? clean : Object.fromEntries(Object.entries(clean).filter(([k, v]) => v !== "" || k === "firstName" || k === "lastName"))),
      gender: gender || (staff ? null : undefined),
      staffType,
      designationId: designationId || (staff ? null : undefined),
      extra: Object.fromEntries(extra.filter((e) => e.key.trim()).map((e) => [e.key.trim(), e.value.trim()])),
    };
    if (staff) {
      json.expectedUpdatedAt = staff.updatedAt;
      const result = await run<StaffProfile>("save", `/schools/${schoolId}/staff/${staff.id}`, { method: "PATCH", json });
      if (result.ok) setSaved(true);
    } else {
      json.departmentIds = departmentIds;
      const result = await run<StaffProfile>("save", `/schools/${schoolId}/staff`, { json, refresh: false });
      if (result.ok) router.push(`/${schoolId}/staff/${result.data.id}`);
    }
  }

  return (
    <form noValidate aria-label={staff ? "Edit staff member" : "New staff member"} onSubmit={submit} className="flex flex-col gap-6">
      {error && <Alert tone="error">{error}</Alert>}
      {saved && <Alert tone="good">Saved.</Alert>}
      <Section title="Name and number" description="Only the names are required. Everything else can be added later.">
        <div className="grid gap-4 sm:grid-cols-2">
          {text("firstName", "First name")}
          {text("lastName", "Last name")}
          {text("otherNames", "Other names")}
          {text("staffNumber", "Staff number", { hint: "Unique within this school." })}
          <SelectField id="gender" label="Gender" value={gender} onChange={(e) => (setSaved(false), setGender(e.target.value as typeof gender))} options={GENDERS} placeholder="Not recorded" disabled={!canManage} error={fields.gender} />
          {text("dateOfBirth", "Date of birth", { type: "date" })}
        </div>
      </Section>
      <Section title="Role">
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField id="staffType" label="Category" value={staffType} onChange={(e) => (setSaved(false), setStaffType(e.target.value))} options={STAFF_TYPE} disabled={!canManage} error={fields.staffType} />
          <SelectField id="designationId" label="Designation" value={designationId} onChange={(e) => (setSaved(false), setDesignationId(e.target.value))} options={Object.fromEntries(designations.map((d) => [d.id, d.name]))} placeholder="None" disabled={!canManage} error={fields.designationId} />
          {text("dateJoined", "Date joined", { type: "date" })}
        </div>
        {!staff && departments && departments.length > 0 && (
          <fieldset className="mt-4 flex flex-col gap-2">
            <legend className="text-sm font-medium">Departments</legend>
            <div className="flex flex-wrap gap-4">
              {departments.map((d) => (
                <label key={d.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={departmentIds.includes(d.id)} onChange={(e) => setDepartmentIds((ids) => (e.target.checked ? [...ids, d.id] : ids.filter((i) => i !== d.id)))} />
                  {d.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </Section>
      <Section title="Contact and personal details">
        <div className="grid gap-4 sm:grid-cols-2">
          {text("email", "Email")}
          {text("phone", "Phone")}
          {text("addressLine", "Address")}
          {text("town", "Town")}
          {text("region", "Region")}
          {text("nationality", "Nationality")}
          {text("emergencyContactName", "Emergency contact name")}
          {text("emergencyContactPhone", "Emergency contact phone")}
        </div>
      </Section>
      <Section title="Additional information" description="Anything else the school records, as a label and a value (for example Union membership).">
        <div className="flex flex-col gap-3">
          {extra.map((row, i) => (
            <div key={i} className="flex items-end gap-2">
              <TextField id={`extra-key-${i}`} label="Label" value={row.key} onChange={(e) => setExtra((rows) => rows.map((r, j) => (j === i ? { ...r, key: e.target.value } : r)))} disabled={!canManage} />
              <TextField id={`extra-value-${i}`} label="Value" value={row.value} onChange={(e) => setExtra((rows) => rows.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)))} disabled={!canManage} />
              {canManage && (
                <Button type="button" variant="secondary" aria-label={`Remove additional field ${i + 1}`} onClick={() => setExtra((rows) => rows.filter((_, j) => j !== i))}>
                  Remove
                </Button>
              )}
            </div>
          ))}
          {fields.extra && <p className="text-sm text-destructive">{fields.extra}</p>}
          {canManage && (
            <div>
              <Button type="button" variant="secondary" onClick={() => setExtra((rows) => [...rows, { key: "", value: "" }])}>
                Add a field
              </Button>
            </div>
          )}
        </div>
      </Section>
      {canManage && (
        <div>
          <Button type="submit" disabled={busy !== null}>
            {busy ? "Saving…" : staff ? "Save changes" : "Add staff member"}
          </Button>
        </div>
      )}
    </form>
  );
}
