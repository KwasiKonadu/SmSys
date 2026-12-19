import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { GroupsEditor } from "@/components/notifications/groups-editor";
import { RulesEditor } from "@/components/notifications/rules-editor";
import type { Catalogue, Targets } from "@/components/notifications/types";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";

export const metadata = { title: "Notification rules · School Management" };

export default function RulesPage(props: PageProps<"/[schoolId]/notifications/rules">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.notifications.read")) return <Alert tone="warn">You do not have access to notification settings.</Alert>;
  const [catalogue, targets] = await Promise.all([
    serverGet<Catalogue>(`/schools/${schoolId}/notifications/catalogue`),
    serverGet<Targets>(`/schools/${schoolId}/notifications/targets`),
  ]);
  if (catalogue.status === "unauthenticated") redirect("/login?reason=expired");
  if (catalogue.status !== "ok" || targets.status !== "ok") notFound();

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Events and recipients</h1>
      {can.has("school.notifications.config.manage") && <GroupsEditor schoolId={schoolId} targets={targets.data} />}
      <RulesEditor schoolId={schoolId} catalogue={catalogue.data} targets={targets.data} canManage={can.has("school.notifications.rules.manage")} />
    </div>
  );
}
