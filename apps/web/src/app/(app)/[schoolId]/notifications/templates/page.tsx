import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { TemplateEditor } from "@/components/notifications/template-editor";
import type { Catalogue, Template } from "@/components/notifications/types";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";

export const metadata = { title: "Notification templates · School Management" };

export default function TemplatesPage(props: PageProps<"/[schoolId]/notifications/templates">) {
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
  const [catalogue, templates] = await Promise.all([
    serverGet<Catalogue>(`/schools/${schoolId}/notifications/catalogue`),
    serverGet<{ items: Template[] }>(`/schools/${schoolId}/notifications/templates`),
  ]);
  if (catalogue.status === "unauthenticated") redirect("/login?reason=expired");
  if (catalogue.status !== "ok" || templates.status !== "ok") notFound();

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Templates</h1>
      <TemplateEditor schoolId={schoolId} catalogue={catalogue.data} templates={templates.data.items} canManage={can.has("school.notifications.templates.manage")} />
    </div>
  );
}
