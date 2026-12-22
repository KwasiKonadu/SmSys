"use client";

import { useRouter } from "next/navigation";
import { type ChangeEvent, useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { Button } from "@/components/ui/button";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { api } from "@/lib/api-client";
import { IDENTIFIER_SCHEMES, missingLabel, OWNERSHIP_TYPES, SCHOOL_TYPES } from "@/lib/labels";
import type { Registration } from "@/lib/types";

type Values = Record<string, string>;
const TEXT_FIELDS = [
  "name", "schoolType", "ownershipType", "countryCode", "yearEstablished", "estimatedEnrolment", "website",
  "region", "district", "town", "addressLine", "digitalAddress", "schoolEmail", "schoolPhone",
  "registrantName", "registrantEmail", "registrantPhone", "registrantRole",
  "adminName", "adminEmail", "adminPhone", "noIdentifierReason",
] as const;
const NUMBER_FIELDS = new Set(["yearEstablished", "estimatedEnrolment"]);

const initial = (r: Registration): Values =>
  Object.fromEntries(TEXT_FIELDS.map((f) => [f, r[f] == null ? "" : String(r[f])]));

/**
 * The registration details. Used by the registrant, and by platform
 * administrators on a school's behalf (`base` differs; the API decides who may
 * do what). "Save" keeps a draft that may be incomplete; "Submit" saves, then
 * asks the API to submit, and lists anything still missing.
 */
export function RegistrationForm({ registration, base }: { registration: Registration; base: string }) {
  const router = useRouter();
  const csrfToken = useCsrfToken();
  const [values, setValues] = useState<Values>(() => initial(registration));
  const [identifiers, setIdentifiers] = useState(() =>
    registration.identifiers.map((i) => ({ scheme: i.scheme, value: i.value })),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: "error" | "good" | "warn"; text: string; list?: string[] } | null>(null);
  const [busy, setBusy] = useState<"save" | "submit" | null>(null);
  const readOnly = !registration.editable;

  const set = (name: string) => (event: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setValues((v) => ({ ...v, [name]: event.target.value }));

  const field = (name: (typeof TEXT_FIELDS)[number], label: string, extra: Record<string, unknown> = {}) => (
    <TextField
      id={name}
      label={label}
      value={values[name]}
      onChange={set(name)}
      error={errors[name]}
      disabled={readOnly}
      {...extra}
    />
  );

  function body() {
    const payload: Record<string, unknown> = {};
    for (const name of TEXT_FIELDS) {
      const value = values[name].trim();
      payload[name] = NUMBER_FIELDS.has(name) ? (value === "" ? null : Number(value)) : value;
    }
    // The country code cannot be blank; leave it as it is.
    if (!payload.countryCode) delete payload.countryCode;
    payload.identifiers = identifiers.filter((i) => i.value.trim() !== "").map((i) => ({ scheme: i.scheme, value: i.value.trim() }));
    return payload;
  }

  async function save(): Promise<boolean> {
    const result = await api(base, { method: "PATCH", json: body(), csrfToken });
    if (result.ok) {
      setErrors({});
      return true;
    }
    setErrors(result.fields);
    setMessage({ tone: "error", text: result.message });
    return false;
  }

  async function onSave() {
    setBusy("save");
    setMessage(null);
    if (await save()) {
      setMessage({ tone: "good", text: "Saved." });
      router.refresh();
    }
    setBusy(null);
  }

  async function onSubmit() {
    setBusy("submit");
    setMessage(null);
    if (await save()) {
      const result = await api(`${base}/submit`, { method: "POST", csrfToken });
      if (result.ok) {
        router.refresh();
        return setBusy(null);
      }
      setMessage({
        tone: result.status === 422 ? "warn" : "error",
        text: result.status === 422 ? "This registration is not complete yet. Still needed:" : result.message,
        list: result.error.missing?.map(missingLabel),
      });
    }
    setBusy(null);
  }

  return (
    <form onSubmit={(e) => e.preventDefault()} noValidate className="flex flex-col gap-8">
      {message && (
        <Alert tone={message.tone}>
          {message.text}
          {message.list && (
            <ul className="mt-1 list-disc pl-5">
              {message.list.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}

      <fieldset className="grid gap-4 sm:grid-cols-2" disabled={readOnly}>
        <legend className="mb-3 font-medium">The school</legend>
        <div className="sm:col-span-2">{field("name", "School name")}</div>
        <SelectField id="schoolType" label="School type" options={SCHOOL_TYPES} value={values.schoolType} onChange={set("schoolType")} error={errors.schoolType} />
        <SelectField id="ownershipType" label="Ownership (optional)" options={OWNERSHIP_TYPES} value={values.ownershipType} onChange={set("ownershipType")} error={errors.ownershipType} />
        {field("countryCode", "Country (two-letter code)", { maxLength: 2, hint: "GH for Ghana" })}
        {field("yearEstablished", "Year established (optional)", { inputMode: "numeric" })}
        {field("estimatedEnrolment", "Approximate number of students (optional)", { inputMode: "numeric" })}
        {field("website", "Website (optional)", { type: "url", placeholder: "https://" })}
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2" disabled={readOnly}>
        <legend className="mb-3 font-medium">Location and contact</legend>
        {field("region", "Region (optional)")}
        {field("district", "District (optional)")}
        {field("town", "Town or community (optional)")}
        {field("digitalAddress", "Digital address (Ghana Post GPS) (optional)", { placeholder: "GA-123-4567" })}
        <div className="sm:col-span-2">{field("addressLine", "Address (optional)")}</div>
        {field("schoolPhone", "School phone", { type: "tel" })}
        {field("schoolEmail", "School email (optional)", { type: "email" })}
      </fieldset>

      <fieldset className="flex flex-col gap-4" disabled={readOnly}>
        <legend className="mb-1 font-medium">Registration numbers</legend>
        <p className="text-sm text-muted-foreground">
          Numbers issued by regulators, for example the Ghana Education Service. They are checked by the
          platform team. Optional: a school without any can leave this empty.
        </p>
        {identifiers.map((identifier, index) => (
          <div key={index} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <SelectField
              id={`scheme-${index}`}
              label="Type"
              options={IDENTIFIER_SCHEMES}
              placeholder="Select type…"
              value={identifier.scheme}
              onChange={(e) => setIdentifiers((list) => list.map((it, i) => (i === index ? { ...it, scheme: e.target.value } : it)))}
            />
            <TextField
              id={`identifier-${index}`}
              label="Number"
              value={identifier.value}
              error={errors[`identifiers.${index}.value`]}
              onChange={(e) => setIdentifiers((list) => list.map((it, i) => (i === index ? { ...it, value: e.target.value } : it)))}
            />
            <Button type="button" variant="secondary" onClick={() => setIdentifiers((list) => list.filter((_, i) => i !== index))}>
              Remove
            </Button>
          </div>
        ))}
        {errors.identifiers && <p className="text-sm text-destructive">{errors.identifiers}</p>}
        {!readOnly && (
          <div>
            <Button type="button" variant="secondary" onClick={() => setIdentifiers((list) => [...list, { scheme: "gh.ges", value: "" }])}>
              Add a registration number
            </Button>
          </div>
        )}
        <TextAreaField
          id="noIdentifierReason"
          label="No registration number? Say why (optional)"
          hint="For example, a newly opened school whose certificate is still being processed."
          value={values.noIdentifierReason}
          onChange={set("noIdentifierReason")}
          error={errors.noIdentifierReason}
        />
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2" disabled={readOnly}>
        <legend className="mb-3 font-medium">The person registering the school</legend>
        {field("registrantName", "Full name")}
        {field("registrantRole", "Role at the school (optional)", { placeholder: "Proprietor, head teacher…" })}
        {field("registrantEmail", "Email", { type: "email" })}
        {field("registrantPhone", "Phone (optional)", { type: "tel" })}
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2" disabled={readOnly}>
        <legend className="mb-1 font-medium">Primary school administrator (proposed)</legend>
        <p className="text-sm text-muted-foreground sm:col-span-2">
          The person who will manage the school on the platform. The platform team confirms this when
          approving. It can be you.
        </p>
        {field("adminName", "Full name")}
        {field("adminEmail", "Email", { type: "email" })}
        {field("adminPhone", "Phone (optional)", { type: "tel" })}
      </fieldset>

      {!readOnly && (
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="secondary" onClick={onSave} disabled={busy !== null}>
            {busy === "save" ? "Saving…" : "Save draft"}
          </Button>
          <Button type="button" onClick={onSubmit} disabled={busy !== null}>
            {busy === "submit" ? "Submitting…" : registration.status === "RETURNED" ? "Resubmit for verification" : "Submit for verification"}
          </Button>
        </div>
      )}
    </form>
  );
}
