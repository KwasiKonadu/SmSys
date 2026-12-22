"use client";

import { useRouter } from "next/navigation";
import { type ChangeEvent, useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { PanelFooter } from "@/components/ui/side-panel";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { GENDERS } from "@/lib/labels";
import type { StudentProfile } from "@/lib/types";

const TEXT = [
  "firstName", "otherNames", "lastName", "displayName", "dateOfBirth", "nationality", "registeredOn", "email", "phone", "altPhone",
  "addressLine", "town", "region", "postalAddress", "previousSchool", "previousSchoolNotes", "transferInfo",
] as const;
type Key = (typeof TEXT)[number];
const initial = (p?: StudentProfile) => Object.fromEntries(TEXT.map((f) => [f, p?.[f] ?? ""])) as Record<Key, string>;

/**
 * Registers or edits a student. Only the names are required: the record can be
 * saved as a draft and completed later. No class is chosen here; placement is
 * an enrolment in an academic year.
 */
export function StudentForm({ schoolId, student, canManage = true, onDone }: { schoolId: string; student?: StudentProfile; canManage?: boolean; /** given inside a side panel: closes it, and keeps the buttons at its foot */ onDone?: () => void }) {
  const router = useRouter();
  const { run, busy, error, fields } = useMutation();
  const [values, setValues] = useState(() => initial(student));
  const [gender, setGender] = useState(student?.gender ?? "");
  const [extra, setExtra] = useState<{ key: string; value: string }[]>(() => Object.entries(student?.extra ?? {}).map(([key, value]) => ({ key, value })));
  const [saved, setSaved] = useState(false);

  const set = (name: Key) => (event: ChangeEvent<HTMLInputElement>) => {
    setSaved(false);
    setValues((v) => ({ ...v, [name]: event.target.value }));
  };
  const text = (name: Key, label: string, extraProps: Record<string, unknown> = {}) => (
    <TextField id={name} label={label} value={values[name]} onChange={set(name)} error={fields[name]} disabled={!canManage} {...extraProps} />
  );

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(false);
    // Which button was used: a new student can be kept as a draft.
    const draft = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "DRAFT";
    const clean = Object.fromEntries(TEXT.map((f) => [f, values[f].trim()]));
    const json: Record<string, unknown> = {
      ...(student ? clean : Object.fromEntries(Object.entries(clean).filter(([k, v]) => v !== "" || k === "firstName" || k === "lastName"))),
      gender: gender || (student ? null : undefined),
      ...(draft && { status: "DRAFT" }),
      extra: Object.fromEntries(extra.filter((e) => e.key.trim()).map((e) => [e.key.trim(), e.value.trim()])),
    };
    if (student) {
      json.expectedUpdatedAt = student.updatedAt;
      const result = await run<StudentProfile>("save", `/schools/${schoolId}/students/${student.id}`, { method: "PATCH", json });
      if (result.ok) {
        setSaved(true);
        onDone?.();
      }
    } else {
      const result = await run<StudentProfile>("save", `/schools/${schoolId}/students`, { json, refresh: false });
      if (result.ok) router.push(`/${schoolId}/students/${result.data.id}`);
    }
  }

  return (
    <form noValidate aria-label={student ? "Edit student" : "New student"} onSubmit={submit} className={`flex flex-col gap-6 ${onDone ? "flex-1" : ""}`}>
      {error && !onDone && <Alert tone="error">{error}</Alert>}
      {saved && <Alert tone="good">Saved.</Alert>}
      <Section title="Identity" description="Only the names are required; the rest can be completed later.">
        <div className="grid gap-4 sm:grid-cols-2">
          {text("firstName", "First name")}
          {text("lastName", "Last name")}
          {text("otherNames", "Middle names")}
          {text("displayName", "Preferred name")}
          <TextField id="admissionNumber" label="Admission number" value={student?.admissionNumber ?? ""} placeholder="Given automatically" readOnly hint="Set by the system; it cannot be typed." />
          {text("registeredOn", "Registration date", { type: "date" })}
          <SelectField id="gender" label="Gender" value={gender} onChange={(e) => (setSaved(false), setGender(e.target.value as typeof gender))} options={GENDERS} placeholder="Not recorded" disabled={!canManage} error={fields.gender} />
          {text("dateOfBirth", "Date of birth", { type: "date" })}
          {text("nationality", "Nationality")}
        </div>
      </Section>
      <Section title="Contact and address">
        <div className="grid gap-4 sm:grid-cols-2">
          {text("email", "Email")}
          {text("phone", "Phone")}
          {text("altPhone", "Other phone")}
          {text("addressLine", "Residential address")}
          {text("town", "Town")}
          {text("region", "Region")}
          {text("postalAddress", "Postal address")}
        </div>
      </Section>
      <Section title="Previous school and transfer">
        <div className="grid gap-4 sm:grid-cols-2">
          {text("previousSchool", "Previous school")}
          {text("transferInfo", "Transfer information")}
          {text("previousSchoolNotes", "Notes about the previous school")}
        </div>
      </Section>
      <Section title="Additional information" description="Anything else the school records, as a label and a value (for example House).">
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
      {canManage && !onDone && (
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy !== null}>
            {busy ? "Saving…" : student ? "Save changes" : "Save student"}
          </Button>
          {!student && (
            <Button type="submit" value="DRAFT" variant="secondary" disabled={busy !== null}>
              Save as draft
            </Button>
          )}
        </div>
      )}
      {canManage && onDone && (
        <PanelFooter>
          {/* Beside the button that was pressed, not at the top of a long form. */}
          {error && <div className="w-full"><Alert tone="error">{error}</Alert></div>}
          <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
          <Button type="submit" disabled={busy !== null}>{busy ? "Saving…" : "Save changes"}</Button>
        </PanelFooter>
      )}
    </form>
  );
}
