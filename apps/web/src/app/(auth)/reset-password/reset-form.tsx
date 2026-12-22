"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { api } from "@/lib/api-client";
import { takeLinkToken } from "@/lib/link-token";

export function ResetForm() {
  const router = useRouter();
  // null until the address has been read, which only the browser can do.
  const [token, setToken] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [errors, setErrors] = useState<{ password?: string; confirm?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    void Promise.resolve().then(() => setToken((held) => held || takeLinkToken()));
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    const found: typeof errors = {};
    if (password.length < 12) found.password = "Use at least 12 characters";
    else if (password !== form.get("confirm")) found.confirm = "The passwords do not match";
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length) return;

    setPending(true);
    const result = await api<{ school: string | null }>("/auth/password/reset", { method: "POST", json: { token, password } });
    if (result.ok) return router.replace(`${result.data.school ? `/${result.data.school}` : ""}/login?reason=reset`);
    setPending(false);
    if (result.error.code === "LINK_NOT_VALID") return setInvalid(true);
    setFormError(result.message);
  }

  if (token === null) return <p className="text-sm">Loading…</p>;
  if (!token || invalid) {
    return (
      <Alert tone="error">
        This link is not valid, has already been used, or has expired.{" "}
        <Link href="/forgot-password" className="link">
          Request a new one
        </Link>
        .
      </Alert>
    );
  }
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      {formError && <Alert tone="error">{formError}</Alert>}
      <TextField id="password" name="password" type="password" label="New password (12 characters or more)" autoComplete="new-password" autoFocus error={errors.password} />
      <TextField id="confirm" name="confirm" type="password" label="Confirm new password" autoComplete="new-password" error={errors.confirm} />
      <p className="text-xs text-muted-foreground">Changing your password signs you out everywhere.</p>
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Change password"}
      </Button>
    </form>
  );
}
