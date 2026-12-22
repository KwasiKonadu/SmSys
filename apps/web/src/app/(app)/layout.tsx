import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AppShell } from "@/components/shell/app-shell";
import type { NavLink } from "@/components/shell/nav-item";
import { UnreadLink } from "@/components/notifications/unread-link";
import { CsrfProvider } from "@/components/csrf-context";
import { RememberSchool } from "@/components/remember-school";
import { SplashScreen } from "@/components/shell/splash-screen";
import { AccountMenu } from "@/components/shell/account-menu";
import { getAccess, getSession } from "@/lib/server-api";

export default function AppLayout({ children }: LayoutProps<"/">) {
  // The session is read per request, so it streams in behind a boundary.
  return (
    <Suspense fallback={<p className="page text-sm">Loading…</p>}>
      <SessionGate>{children}</SessionGate>
    </Suspense>
  );
}

/** Every page in this group requires a valid session. */
async function SessionGate({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect("/login?reason=expired");

  const access = await getAccess();
  const platform = access?.platform.permissions.some((p) =>
    ["platform.dashboard.read", "platform.registrations.read"].includes(p),
  );
  // Links to the areas this person can use. The API still decides what they may do there.
  // Home is for platform administrators and people without a school to open: anyone else's home is their school.
  const home = platform || !access?.schools.some((s) => !s.emailVerificationRequired && s.school.status !== "SUSPENDED");
  const links: NavLink[] = [
    ...(home ? [{ href: "/", label: "Home", icon: "home" } as const] : []),
    ...(platform ? [{ href: "/platform", label: "Platform administration", icon: "platform" } as const] : []),
  ];
  const { fullName } = session.user;

  return (
    <CsrfProvider token={session.csrfToken}>
      <SplashScreen />
      <RememberSchool slug={access?.schools[0]?.school.slug} />
      <AppShell
        links={links}
        actions={
          <>
            <UnreadLink />
            <AccountMenu name={fullName} csrfToken={session.csrfToken} />
          </>
        }
      >
        {children}
      </AppShell>
    </CsrfProvider>
  );
}
