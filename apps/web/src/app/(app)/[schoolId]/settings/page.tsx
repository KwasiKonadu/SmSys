import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { LogoPanel } from "@/components/school/logo-panel";
import { SettingsForm } from "@/components/school/settings-form";
import { Alert, Section } from "@/components/ui/section";
import { getOverview, schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { SchoolSettings } from "@/lib/types";

export const metadata = { title: "School settings · School Management" };

export default function SettingsPage(props: PageProps<"/[schoolId]/settings">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} />
      </Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const [result, overview, can] = await Promise.all([
    serverGet<SchoolSettings>(`/schools/${schoolId}/settings`),
    getOverview(schoolId),
    schoolPermissions(schoolId),
  ]);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status === "forbidden") {
    return <Alert tone="warn">You do not have access to this school&apos;s settings.</Alert>;
  }
  if (result.status !== "ok") notFound();
  const canManage = can.has("school.settings.manage");

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">School settings</h1>
      <Section title="Logo" description="Shown in the school's header. Kept private to the school's members.">
        <LogoPanel
          schoolId={schoolId}
          logo={result.data.profile.logo}
          version={overview.status === "ok" ? overview.data.branding.logoVersion : null}
          canManage={canManage}
        />
      </Section>
      <SettingsForm schoolId={schoolId} settings={result.data} canManage={canManage} />
    </div>
  );
}
