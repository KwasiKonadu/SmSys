"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/section";
import { api } from "@/lib/api-client";
import { takeLinkToken } from "@/lib/link-token";

/** Kept for this tab only, so that someone who has to sign in first does not need the email again. */
const KEY = "smsys.verification";
const SCHOOL_KEY = "smsys.verification.school";

type State = { step: "loading" } | { step: "missing" } | { step: "signin"; school: string | null } | { step: "confirm"; email: string; csrfToken: string } | { step: "done" } | { step: "failed"; message: string };

/** Verification is a button, not a page load, so that mail scanners that open links cannot spend it. */
export function VerifyPanel() {
  const [state, setState] = useState<State>({ step: "loading" });
  const [pending, setPending] = useState(false);

  useEffect(() => {
    (async () => {
      // Read before the token is taken, which clears the whole query from the address bar.
      const linked = new URLSearchParams(window.location.search).get("school");
      const fromLink = takeLinkToken();
      if (fromLink) {
        window.sessionStorage.setItem(KEY, fromLink);
        window.sessionStorage.setItem(SCHOOL_KEY, linked && /^[a-z0-9-]+$/.test(linked) ? linked : "");
      }
      if (!window.sessionStorage.getItem(KEY)) return setState({ step: "missing" });
      const me = await api<{ user: { email: string }; csrfToken: string }>("/auth/me");
      setState(me.ok ? { step: "confirm", email: me.data.user.email, csrfToken: me.data.csrfToken } : { step: "signin", school: window.sessionStorage.getItem(SCHOOL_KEY) || null });
    })();
  }, []);

  async function confirm(csrfToken: string) {
    setPending(true);
    const result = await api("/account/verify-email", { method: "POST", json: { token: window.sessionStorage.getItem(KEY) }, csrfToken });
    setPending(false);
    if (result.ok) {
      window.sessionStorage.removeItem(KEY);
      return setState({ step: "done" });
    }
    if (result.error.code === "LINK_NOT_VALID") window.sessionStorage.removeItem(KEY);
    setState({ step: "failed", message: result.message });
  }

  if (state.step === "loading") return <p className="text-sm">Loading…</p>;
  if (state.step === "signin") {
    return (
      <div className="flex flex-col gap-3">
        <Alert>Sign in with the account this email was sent to, then confirm.</Alert>
        {/* A full navigation, so that signing in returns here with the stored link. */}
        <Link href={`${state.school ? `/${state.school}` : ""}/login?next=/verify-email`} className="text-sm link">
          Sign in
        </Link>
      </div>
    );
  }
  if (state.step === "confirm") {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm">
          Confirm that <strong>{state.email}</strong> is your email address.
        </p>
        <Button disabled={pending} onClick={() => confirm(state.csrfToken)}>
          {pending ? "Confirming…" : "Confirm my email address"}
        </Button>
      </div>
    );
  }
  if (state.step === "done") {
    return (
      <div className="flex flex-col gap-3">
        <Alert tone="good">Your email address is verified.</Alert>
        {/* Reload, so pages rendered before verification are fetched again. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" className="text-sm link">
          Continue
        </a>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <Alert tone="error">{state.step === "failed" ? state.message : "This link is not valid or has expired."}</Alert>
      <Link href="/account" className="text-sm link">
        Send a new verification email from your account page
      </Link>
    </div>
  );
}
