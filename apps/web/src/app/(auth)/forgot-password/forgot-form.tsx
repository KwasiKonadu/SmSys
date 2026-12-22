"use client";

import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { api } from "@/lib/api-client";

export function ForgotForm({ school }: { school?: string }) {
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState<{ emailDelivery: boolean } | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email") ?? "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setFieldError("Enter a valid email address");
    setFieldError(undefined);
    setError(null);
    setPending(true);
    const result = await api<{ emailDelivery: boolean }>("/auth/password/forgot", { method: "POST", json: { email, school } });
    setPending(false);
    if (result.ok) return setSent(result.data);
    setError(result.message);
  }

  if (sent) {
    return sent.emailDelivery ? (
      <Alert tone="good">
        If an account exists for that address, we have sent it a link to choose a new password. The link works once, for
        30 minutes. Check your spam folder if it does not arrive.
      </Alert>
    ) : (
      <Alert tone="warn">
        This system cannot send email at the moment, so no link was sent. Ask your school or platform administrator for
        help.
      </Alert>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">Enter your email address and we will send you a link to choose a new password.</p>
      {error && <Alert tone="error">{error}</Alert>}
      <TextField id="email" name="email" type="email" label="Email" autoComplete="username" autoFocus error={fieldError} />
      <Button type="submit" disabled={pending}>
        {pending ? "Sending…" : "Send the link"}
      </Button>
    </form>
  );
}
