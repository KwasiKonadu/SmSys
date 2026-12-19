"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { api } from "@/lib/api-client";
import { SCHOOL_TYPES } from "@/lib/labels";

export function CreateRegistration() {
  const router = useRouter();
  const csrfToken = useCsrfToken();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const json = {
      name: String(form.get("name") ?? "").trim(),
      schoolType: String(form.get("schoolType") ?? ""),
      countryCode: String(form.get("countryCode") ?? "GH").trim().toUpperCase() || "GH",
    };
    const found: Record<string, string> = {};
    if (json.name.length < 2) found.name = "Enter the school's name";
    if (!json.schoolType) found.schoolType = "Choose a school type";
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;

    setPending(true);
    const result = await api<{ id: string }>("/platform/registrations", { method: "POST", json, csrfToken });
    if (result.ok) return router.push(`/platform/schools/${result.data.id}`);
    setErrors(result.fields);
    setFormError(result.message);
    setPending(false);
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      {formError && <Alert tone="error">{formError}</Alert>}
      <TextField id="name" name="name" label="School name" autoFocus error={errors.name} />
      <SelectField id="schoolType" name="schoolType" label="School type" options={SCHOOL_TYPES} error={errors.schoolType} />
      <TextField id="countryCode" name="countryCode" label="Country (two-letter code)" defaultValue="GH" maxLength={2} error={errors.countryCode} />
      <Button type="submit" disabled={pending}>
        {pending ? "Creating…" : "Create draft"}
      </Button>
    </form>
  );
}
