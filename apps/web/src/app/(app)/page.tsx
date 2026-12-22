import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PlatformDashboardSections } from "@/components/platform/dashboard-sections";
import { BarList, Stat, Stats } from "@/components/reporting/widgets";
import { Section } from "@/components/ui/section";
import { STAGES } from "@/lib/labels";
import { getAccess, getSession, serverGet } from "@/lib/server-api";
import type { Dashboard, PlatformSchools } from "@/lib/types";

export default function Home() {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Welcome />
      </Suspense>
    </main>
  );
}

async function Welcome() {
  const [session, access] = await Promise.all([getSession(), getAccess()]);
  if (!session || !access) return null; // The layout redirects in this case.

  const dashboard = access.platform.permissions.includes("platform.dashboard.read");
  // An account has at most one school, and that school is its home. This page only stays for one that cannot be
  // opened yet, to say why.
  const own = access.schools[0];
  if (!dashboard && own && !own.emailVerificationRequired && own.school.status !== "SUSPENDED") redirect(`/${own.school.slug}`);

  return (
    <>
      <h1 className="page-title">
        {dashboard ? "Dashboard" : `Welcome, ${session.user.fullName}`}
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">{dashboard ? `Welcome, ${session.user.fullName}. The platform at a glance.` : session.user.email}</p>

      {!session.user.emailVerifiedAt && (
        <p role="status" className="mt-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Your email address is not verified.{" "}
          <Link href="/account" className="link">
            Verify it from your account page
          </Link>
          .
        </p>
      )}

      {dashboard && (
        <Suspense fallback={<p className="mt-4 text-sm">Loading…</p>}>
          <PlatformFigures />
        </Suspense>
      )}

      {!dashboard &&
        (own ? (
          <div className="mt-8 flex justify-between gap-4 panel px-4 py-3">
            <span>
              {own.school.name}
              <span className="ml-2 text-sm text-amber-700">
                {own.school.status === "SUSPENDED"
                  ? `${STAGES.SUSPENDED}: access is closed until the platform reactivates it`
                  : "Opens once your email is verified"}
              </span>
            </span>
            <span className="text-sm text-muted-foreground">{own.roles.map((role) => role.name).join(", ") || "No role"}</span>
          </div>
        ) : (
          <p className="mt-8 text-sm text-muted-foreground">You are not a member of any school yet.</p>
        ))}
    </>
  );
}

async function PlatformFigures() {
  const [schools, figures] = await Promise.all([serverGet<PlatformSchools>("/platform/schools?page=1"), serverGet<Dashboard>("/platform/dashboard")]);

  return (
    <div className="mt-4 flex flex-col gap-6">
      {schools.status === "ok" && (
        <Stats>
          <Stat label="Total schools" value={schools.data.stats.total} />
          <Stat label="Active" value={schools.data.stats.active} />
          <Stat label="Inactive" value={schools.data.stats.inactive} />
          <Stat label="New this month" value={schools.data.stats.newThisMonth} />
        </Stats>
      )}

      {figures.status === "ok" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Section title="Schools by status">
            <BarList label="Schools by status" items={([["Setup in progress", figures.data.schools.setupInProgress], ["Operational", figures.data.schools.operational], ["Suspended", figures.data.schools.suspended]] as const).map(([label, value]) => ({ key: label, label, value }))} />
          </Section>
          <Section title="Last 30 days">
            <BarList label="Last 30 days" items={([["Submitted", figures.data.last30Days.submissions], ["Approved", figures.data.last30Days.approvals], ["Rejected", figures.data.last30Days.rejections]] as const).map(([label, value]) => ({ key: label, label, value }))} />
          </Section>
        </div>
      )}

      <PlatformDashboardSections />
    </div>
  );
}
