import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getAccess } from "@/lib/server-api";

/**
 * The platform area. Visitors without platform permissions see a forbidden
 * page; the API checks every call as well, so this only avoids showing screens
 * that could not work.
 */
export default function PlatformLayout({ children }: LayoutProps<"/platform">) {
  return (
    <Suspense fallback={<p className="p-8 text-sm">Loading…</p>}>
      <Gate>{children}</Gate>
    </Suspense>
  );
}

async function Gate({ children }: { children: React.ReactNode }) {
  const access = await getAccess();
  if (!access) redirect("/login?reason=expired");
  const permissions = access.platform.permissions;
  if (!permissions.some((p) => p.startsWith("platform."))) {
    return (
      <main className="mx-auto w-full max-w-2xl flex-1 p-8">
        <h1 className="text-xl font-semibold">Not available</h1>
        <p className="mt-2 text-sm text-foreground/70">Your account does not have access to platform administration.</p>
      </main>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 p-8">
      <nav aria-label="Platform" className="mb-6 flex gap-4 border-b border-foreground/10 pb-3 text-sm font-medium">
        {permissions.includes("platform.dashboard.read") && (
          <Link href="/platform" className="hover:underline">
            Schools
          </Link>
        )}
        {permissions.includes("platform.registrations.read") && (
          <Link href="/platform/schools" className="hover:underline">
            Registrations
          </Link>
        )}
      </nav>
      {children}
    </div>
  );
}
