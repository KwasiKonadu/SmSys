import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { FeeConfigurationForm } from "@/components/fees/fee-configuration-form";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { FeeConfiguration, Structure } from "@/lib/types";

export const metadata = { title: "Fee · School Management" };

export default function FeePage(props: PageProps<"/[schoolId]/fees/[configId]">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string; configId: string }> }) {
  const { schoolId, configId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.fees.configurations.manage")) return <Alert tone="warn">You do not have permission to change fees.</Alert>;
  const [fee, structure] = await Promise.all([serverGet<FeeConfiguration>(`/schools/${schoolId}/fees/configurations/${configId}`), serverGet<Structure>(`/schools/${schoolId}/structure`)]);
  if (fee.status === "unauthenticated") redirect("/login?reason=expired");
  if (fee.status !== "ok" || structure.status !== "ok") notFound();
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">{fee.data.name}</h1>
      {fee.data.locked && <Alert tone="info">{fee.data.assignmentCount} enrolment(s) have this fee. Its amount and classes are fixed; to charge something different, deactivate it and create a new fee.</Alert>}
      <FeeConfigurationForm schoolId={schoolId} years={structure.data.years} units={structure.data.units} fee={fee.data} currency={fee.data.currency} />
    </div>
  );
}
