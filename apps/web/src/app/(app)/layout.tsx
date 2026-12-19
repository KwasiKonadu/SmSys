import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AppNav } from "@/components/app-nav";
import { UnreadLink } from "@/components/notifications/unread-link";
import { CsrfProvider } from "@/components/csrf-context";
import { SignOutButton } from "@/components/sign-out-button";
import { getSession } from "@/lib/server-api";

export default function AppLayout({ children }: LayoutProps<"/">) {
  // The session is read per request, so it streams in behind a boundary.
  return (
    <Suspense fallback={<p className="p-8 text-sm">Loading…</p>}>
      <SessionGate>{children}</SessionGate>
    </Suspense>
  );
}

/** Every page in this group requires a valid session. */
async function SessionGate({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect("/login?reason=expired");

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-foreground/10 px-6 py-3">
        <div className="flex items-center gap-6">
          <span className="font-semibold">School Management</span>
          <AppNav />
        </div>
        <div className="flex items-center gap-4">
          <UnreadLink />
          <Link href="/account" className="text-sm hover:underline">
            {session.user.fullName}
          </Link>
          <SignOutButton csrfToken={session.csrfToken} />
        </div>
      </header>
      <CsrfProvider token={session.csrfToken}>{children}</CsrfProvider>
    </div>
  );
}
