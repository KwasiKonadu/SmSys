"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "./ui/button";

export function SignOutButton({ csrfToken }: { csrfToken: string }) {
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
        router.replace("/login");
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
        <span role="alert" className="text-sm text-red-600">
          Could not sign out. Try again.
        </span>
      )}
      <Button variant="secondary" onClick={signOut} disabled={pending}>
        {pending ? "Signing out…" : "Sign out"}
      </Button>
    </div>
  );
}
