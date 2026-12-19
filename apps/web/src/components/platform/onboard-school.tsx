"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { api } from "@/lib/api-client";
import { SCHOOL_TYPES } from "@/lib/labels";

interface Made {
  slug: string;
  primaryAdministrator: { email: string; fullName: string; invitationToken?: string };
}

/** Matches the API's rule, so the suggestion shown is what the school gets when it is free. */
const slugify = (name: string) =>
  name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "");

/** A side panel that adds a school and its administrator in one step. */
export function OnboardSchool() {
  const router = useRouter();
  const csrfToken = useCsrfToken();
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [made, setMade] = useState<Made | null>(null);

  function open() {
    form.current?.reset();
    setName("");
    setSlug("");
    setErrors({});
    setFormError(null);
    setMade(null);
    dialog.current?.showModal();
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? "").trim();
    const json = Object.fromEntries(
      ["name", "slug", "schoolType", "schoolPhone", "town", "adminFirstName", "adminLastName", "adminEmail", "adminPhone"].map((k) => [k, value(k)]),
    );
    const required: Record<string, string> = {
      name: "Enter the school's name",
      adminFirstName: "Enter a first name",
      adminLastName: "Enter a last name",
      adminEmail: "Enter an email address",
    };
    const found = Object.fromEntries(Object.entries(required).filter(([k]) => !json[k]));
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;

    setPending(true);
    const result = await api<Made>("/platform/schools", { method: "POST", json, csrfToken });
    setPending(false);
    if (result.ok) {
      setMade(result.data);
      router.refresh();
      return;
    }
    setErrors(result.fields);
    setFormError(result.message);
  }

  const invitation = made?.primaryAdministrator.invitationToken;
  return (
    <>
      <Button onClick={open}>Onboard school</Button>
      <dialog
        ref={dialog}
        aria-labelledby="onboard-title"
        className="m-0 ml-auto h-dvh max-h-dvh w-full max-w-md overflow-y-auto border-l border-foreground/15 bg-background p-6 text-foreground backdrop:bg-black/40"
      >
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <h2 id="onboard-title" className="text-lg font-semibold">
              {made ? "School added" : "Onboard school"}
            </h2>
            {!made && <p className="text-sm text-foreground/70">Add the school and the person who will run it.</p>}
          </div>
          <Button variant="secondary" className="h-8 px-3" onClick={() => dialog.current?.close()}>
            Close
          </Button>
        </div>

        {made && (
          <div className="flex flex-col gap-4 text-sm">
            <p>
              The school signs in at <strong className="break-all">/{made.slug}/login</strong>.
            </p>
            {invitation ? (
              <>
                <p>
                  Send this link to {made.primaryAdministrator.fullName} ({made.primaryAdministrator.email}). It is shown only
                  once and lets them set their password.
                </p>
                <input
                  readOnly
                  aria-label="Invitation link"
                  value={`${window.location.origin}/invitation?token=${invitation}`}
                  onFocus={(e) => e.currentTarget.select()}
                  className="w-full rounded-md border border-foreground/25 bg-background px-2 py-1.5 font-mono text-xs"
                />
                <Button onClick={() => navigator.clipboard?.writeText(`${window.location.origin}/invitation?token=${invitation}`)}>
                  Copy link
                </Button>
              </>
            ) : (
              <p>{made.primaryAdministrator.fullName} already has access.</p>
            )}
            <Button variant="secondary" onClick={open}>
              Onboard another school
            </Button>
          </div>
        )}

        <form ref={form} onSubmit={onSubmit} noValidate className={made ? "hidden" : "flex flex-col gap-4"}>
          {formError && <Alert tone="error">{formError}</Alert>}
          <p className="text-xs font-semibold tracking-wider text-foreground/60 uppercase">School</p>
          <TextField id="name" name="name" label="School name" value={name} onChange={(e) => setName(e.target.value)} error={errors.name} />
          <TextField
            id="slug"
            name="slug"
            label="Address (optional)"
            value={slug}
            placeholder={slugify(name)}
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
            hint={`Sign-in page: /${slug || slugify(name) || "school-name"}/login`}
            error={errors.slug}
          />
          <SelectField id="schoolType" name="schoolType" label="School type (optional)" options={SCHOOL_TYPES} error={errors.schoolType} />
          <TextField id="schoolPhone" name="schoolPhone" label="School phone (optional)" type="tel" error={errors.schoolPhone} />
          <TextField id="town" name="town" label="Town (optional)" error={errors.town} />
          <p className="pt-2 text-xs font-semibold tracking-wider text-foreground/60 uppercase">Administrator</p>
          <TextField id="adminFirstName" name="adminFirstName" label="First name" error={errors.adminFirstName} />
          <TextField id="adminLastName" name="adminLastName" label="Last name" error={errors.adminLastName} />
          <TextField id="adminEmail" name="adminEmail" label="Email" type="email" error={errors.adminEmail} />
          <TextField id="adminPhone" name="adminPhone" label="Phone (optional)" type="tel" error={errors.adminPhone} />
          <Button type="submit" disabled={pending}>
            {pending ? "Adding…" : "Add school"}
          </Button>
        </form>
      </dialog>
    </>
  );
}
