import { Suspense } from "react";
import { redirect } from "next/navigation";
import { SectionTabs } from "@/components/shell/section-tabs";
import { getAccess } from "@/lib/server-api";

/**
 * The platform area. Visitors without platform permissions see a forbidden
 * page; the API checks every call as well, so this only avoids showing screens
 * that could not work.
 */
export default function PlatformLayout({ children }: LayoutProps<"/platform">) {
  return (
    <Suspense fallback={<p className="page text-sm">Loading…</p>}>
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
      <main className="page">
        <h1 className="text-xl font-semibold">Not available</h1>
        <p className="mt-2 text-sm text-muted-foreground">Your account does not have access to platform administration.</p>
      </main>
    );
  }

  return (
    <div className="page">
      <SectionTabs
          label="Platform"
          links={[
            ...(permissions.includes("platform.dashboard.read") ? [{ href: "/platform", label: "Schools" }] : []),
            ...(permissions.includes("platform.registrations.read") ? [{ href: "/platform/schools", label: "Registrations" }] : []),
          ]}
      />
      {children}
    </div>
  );
}
