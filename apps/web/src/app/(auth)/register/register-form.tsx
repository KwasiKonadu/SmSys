"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/text-field";
import { Alert } from "@/components/ui/section";
import { api } from "@/lib/api-client";

export function RegisterForm() {
  const router = useRouter();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const fullName = String(form.get("fullName") ?? "").trim();
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const confirm = String(form.get("confirm") ?? "");

    const found: Record<string, string> = {};
    if (fullName.length < 2) found.fullName = "Enter your full name";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) found.email = "Enter a valid email address";
    if (password.length < 12) found.password = "Use at least 12 characters";
    else if (password !== confirm) found.confirm = "The passwords do not match";
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;

    setPending(true);
    const created = await api("/onboarding/accounts", { method: "POST", json: { fullName, email, password } });
    if (!created.ok) {
      setErrors(created.fields);
      setFormError(
        created.error.code === "ACCOUNT_EXISTS"
          ? "An account with this email address already exists. Sign in instead."
          : created.message,
      );
      setPending(false);
      return;
    }

    const session = await api("/auth/login", { method: "POST", json: { email, password } });
    if (session.ok) {
      router.replace("/registrations");
      router.refresh();
      setPending(false);
      return;
    }
    // The account exists; signing in failed for another reason.
    router.replace("/login");
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      {formError && <Alert tone="error">{formError}</Alert>}
      <TextField id="fullName" name="fullName" label="Your full name" autoComplete="name" autoFocus error={errors.fullName} />
      <TextField id="email" name="email" type="email" label="Email" autoComplete="username" error={errors.email} />
      <TextField id="password" name="password" type="password" label="Password (12 characters or more)" autoComplete="new-password" error={errors.password} />
      <TextField id="confirm" name="confirm" type="password" label="Confirm password" autoComplete="new-password" error={errors.confirm} />
      <Button type="submit" disabled={pending}>
        {pending ? "Creating account…" : "Create account"}
      </Button>
      <p className="text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link href="/login" className="link">
          Sign in
        </Link>
      </p>
    </form>
  );
}
