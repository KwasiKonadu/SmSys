import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { FeeConfigurationForm } from "@/components/fees/fee-configuration-form";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { SchoolSettings, Structure } from "@/lib/types";

export const metadata = { title: "New fee · School Management" };

export default function NewFeePage(props: PageProps<"/[schoolId]/fees/new">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.fees.configurations.manage")) return <Alert tone="warn">You do not have permission to configure fees.</Alert>;
  const [structure, settings] = await Promise.all([serverGet<Structure>(`/schools/${schoolId}/structure`), serverGet<SchoolSettings>(`/schools/${schoolId}/settings`)]);
  if (structure.status === "unauthenticated") redirect("/login?reason=expired");
  if (structure.status !== "ok") notFound();
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">New fee</h1>
      <FeeConfigurationForm schoolId={schoolId} years={structure.data.years} units={structure.data.units} currency={settings.status === "ok" ? settings.data.profile.currencyCode : "GHS"} />
    </div>
  );
}
