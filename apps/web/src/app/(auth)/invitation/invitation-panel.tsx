"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { api } from "@/lib/api-client";
import { formatDate } from "@/lib/labels";

interface Invitation {
  schoolName: string;
  schoolSlug: string;
  fullName: string;
  email: string;
  accountExists: boolean;
  appointsAdministrator: boolean;
  role: string;
  expiresAt: string;
}

/**
 * Taking up an invitation to a school. The token arrives in the link the
 * invitee was given; it is sent to the API in a request body,
 * never kept in the address bar after loading.
 */
export function InvitationPanel() {
  const router = useRouter();
  const params = useSearchParams();
  const [token] = useState(() => params.get("token") ?? "");
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [signedIn, setSignedIn] = useState<{ email: string; csrfToken: string } | null>(null);
  const [state, setState] = useState<"loading" | "invalid" | "ready">("loading");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    // Take the token out of the address bar and the history entry.
    if (token) window.history.replaceState(null, "", "/invitation");
    (async () => {
      if (!token) return setState("invalid");
      const [inspected, me] = await Promise.all([
        api<Invitation>("/invitations/inspect", { method: "POST", json: { token } }),
        api<{ user: { email: string }; csrfToken: string }>("/auth/me"),
      ]);
      if (me.ok) setSignedIn({ email: me.data.user.email, csrfToken: me.data.csrfToken });
      if (!inspected.ok) return setState("invalid");
      setInvitation(inspected.data);
      setState("ready");
    })();
  }, [token]);

  async function activate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    if (password.length < 12) return setError("Use at least 12 characters");
    if (password !== form.get("confirm")) return setError("The passwords do not match");
    setError(null);
    setPending(true);
    const result = await api("/invitations/activate", { method: "POST", json: { token, password } });
    if (result.ok && invitation) {
      // Straight in: they have just chosen the password, so there is no reason to ask for it again.
      const signedIn = await api("/auth/login", { method: "POST", json: { email: invitation.email, password, school: invitation.schoolSlug } });
      if (!signedIn.ok) return router.replace(`/${invitation.schoolSlug}/login?reason=activated`);
      const access = await api<{ schools: { school: { slug: string }; emailVerificationRequired: boolean }[] }>("/auth/me/access");
      const waiting = access.ok && access.data.schools.some((s) => s.school.slug === invitation.schoolSlug && s.emailVerificationRequired);
      // Home says what is left to do when an address has to be verified first.
      router.replace(waiting ? "/" : `/${invitation.schoolSlug}${invitation.appointsAdministrator ? "/dashboard" : ""}`);
      router.refresh();
      return;
    }
    if (result.ok) return router.replace("/login");
    setError(result.message);
    setPending(false);
  }

  async function accept() {
    if (!signedIn) return;
    setPending(true);
    setError(null);
    const result = await api("/invitations/accept", { method: "POST", json: { token }, csrfToken: signedIn.csrfToken });
    if (result.ok) {
      router.replace(invitation?.schoolSlug ? `/${invitation.schoolSlug}` : "/");
      router.refresh();
      return;
    }
    setError(result.message);
    setPending(false);
  }

  if (state === "loading") return <p className="text-sm">Checking your invitation…</p>;
  if (state === "invalid" || !invitation) {
    return (
      <Alert tone="error">
        This invitation is not valid, has already been used, or has expired. Ask whoever invited you
        for a new one.
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        You have been invited to {invitation.appointsAdministrator ? "administer" : "join"} <strong>{invitation.schoolName}</strong> as{" "}
        <strong>{invitation.fullName}</strong> ({invitation.email}){invitation.appointsAdministrator ? "" : `, with the role ${invitation.role}`}. This invitation is valid until{" "}
        {formatDate(invitation.expiresAt)}.
      </p>
      {error && <Alert tone="error">{error}</Alert>}

      {!invitation.accountExists && (
        <form onSubmit={activate} noValidate className="flex flex-col gap-4">
          <TextField id="password" name="password" type="password" label="Choose a password (12 characters or more)" autoComplete="new-password" />
          <TextField id="confirm" name="confirm" type="password" label="Confirm password" autoComplete="new-password" />
          <Button type="submit" disabled={pending}>
            {pending ? "Setting up…" : invitation.appointsAdministrator ? "Create my account and take up the school" : "Create my account and join the school"}
          </Button>
        </form>
      )}

      {invitation.accountExists && signedIn?.email === invitation.email && (
        <Button onClick={accept} disabled={pending}>
          {pending ? "Accepting…" : "Accept the invitation"}
        </Button>
      )}
      {invitation.accountExists && signedIn?.email !== invitation.email && (
        <Alert>
          An account already exists for {invitation.email}.{" "}
          {signedIn ? "You are signed in as someone else. Sign out, then sign in with that account, " : "Sign in with it, "}
          then open this link again to accept.{" "}
          <Link href={`/${invitation.schoolSlug}/login`} className="link">
            Go to sign in
          </Link>
        </Alert>
      )}
    </div>
  );
}
