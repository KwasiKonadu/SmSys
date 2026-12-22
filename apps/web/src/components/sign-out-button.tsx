"use client";

import { LogOut } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "./ui/button";

/** `stay` signs out without leaving the page, for a sign-in page the visitor is already on. */
export function SignOutButton({ csrfToken, stay }: { csrfToken: string; stay?: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setPending(true);
    setFailed(false);
    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST",
        headers: { "X-CSRF-Token": csrfToken },
      });
      // 401 means the session had already ended, which is the goal anyway.
      if (response.ok || response.status === 401) {
        if (!stay) router.replace("/login?reason=signed-out");
        router.refresh();
        return;
      }
    } catch {
      // Network failure: fall through to the message below.
    }
    setFailed(true);
    setPending(false);
  }

  return (
    <div className="flex items-center gap-3">
      {failed && (
        <span role="alert" className="text-sm text-destructive">
          Could not sign out. Try again.
        </span>
      )}
      <Button variant="secondary" onClick={signOut} disabled={pending}>
        <LogOut aria-hidden className="h-4 w-4" />
        <span className="max-sm:sr-only">{pending ? "Signing out…" : "Sign out"}</span>
      </Button>
    </div>
  );
}
