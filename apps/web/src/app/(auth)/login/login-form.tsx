"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/text-field";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Only follow same-site paths, never a link to another site. */
function safeNext(value: string | null): string {
  return value && /^\/(?![/\\])/.test(value) ? value : "/";
}

export function LoginForm({ school }: { school?: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const [errors, setErrors] = useState<{ email?: string; password?: string }>(
    {},
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const notice =
    {
      expired: "Your session has expired. Sign in again to continue.",
      reset: "Your password was changed. Sign in with the new one.",
      email:
        "Your email address was changed. Sign in with the new one, then verify it.",
      activated:
        "Your account was created. Sign in, then verify your email address.",
    }[params.get("reason") ?? ""] ?? null;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");

    const found: typeof errors = {};
    if (!email) found.email = "Enter your email address";
    else if (!EMAIL_PATTERN.test(email))
      found.email = "Enter a valid email address";
    if (!password) found.password = "Enter your password";
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;

    setPending(true);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Which accounts the address can mean: this school's, or those belonging to no school.
        body: JSON.stringify({ email, password, school }),
      });

      if (response.ok) {
        const next = safeNext(params.get("next"));
        router.replace(next !== "/" ? next : school ? `/${school}` : "/start");
        router.refresh();
        // The page can stay mounted, hidden, after signing in; it must not come back stuck on "Signing in…".
        // Nor keep the typed password.
        element.reset();
        setPending(false);
        return;
      }
      setFormError(
        {
          400: "Check your email and password and try again.",
          401: "Invalid email or password.",
          403: "We could not verify this request. Reload the page and try again.",
          429: "Too many sign-in attempts. Wait a minute and try again.",
        }[response.status] ?? "Something went wrong. Try again later.",
      );
    } catch {
      setFormError(
        "Could not reach the server. Check your connection and try again.",
      );
    }
    setPending(false);
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <TextField
        id="email"
        name="email"
        type="email"
        label="Email"
        autoComplete="username"
        autoFocus
        error={errors.email}
      />
      <TextField
        id="password"
        name="password"
        type="password"
        label="Password"
        autoComplete="current-password"
        error={errors.password}
      />
      {/* A full page load: a client-side move keeps this form in the page, with the same field IDs. */}
      <a
        href={school ? `/forgot-password?school=${school}` : "/forgot-password"}
        className="self-start text-sm link"
      >
        Forgot your password?
      </a>
      <Button type="submit" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </Button>
      {notice && (
        <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">
          {notice}
        </p>
      )}
      {formError && (
        <p
          role="alert"
          className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {formError}
        </p>
      )}
    </form>
  );
}
