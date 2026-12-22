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
    <main className="page">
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
      <h1 className="page-title">{fee.data.name}</h1>
      {fee.data.assignmentCount > 0 && <Alert tone="info">{fee.data.assignmentCount} student(s) have this fee. A new amount or class list applies to those who have paid nothing yet; those who have paid keep what they were charged.</Alert>}
      <FeeConfigurationForm schoolId={schoolId} years={structure.data.years} units={structure.data.units} fee={fee.data} currency={fee.data.currency} />
    </div>
  );
}
