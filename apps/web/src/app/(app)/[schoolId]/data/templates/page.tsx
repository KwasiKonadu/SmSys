import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { RemoveTemplate } from "@/components/data/remove-template";
import type { ImportTypeInfo, Template } from "@/components/data/types";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import { Moment } from "@/components/moment";

export const metadata = { title: "Mapping templates · School Management" };

export default function TemplatesPage(props: PageProps<"/[schoolId]/data/templates">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.imports.read")) return <Alert tone="warn">You do not have access to imports.</Alert>;
  const [templates, types] = await Promise.all([
    serverGet<{ items: Template[] }>(`/schools/${schoolId}/imports/templates`),
    serverGet<ImportTypeInfo[]>(`/schools/${schoolId}/imports/types`),
  ]);
  if (templates.status === "unauthenticated") redirect("/login?reason=expired");
  if (templates.status !== "ok" || types.status !== "ok") notFound();

  return (
    <div className="flex flex-col gap-6">
      <h1 className="page-title">Mapping templates</h1>
      <p className="text-sm text-muted-foreground">A template remembers which of your columns hold what. Save one from the column mapping of an import.</p>
      {templates.data.items.length === 0 ? <p className="text-sm">No templates saved yet.</p> : (
        <ul aria-label="Templates" className="divide-y divide-border panel">
          {templates.data.items.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
              <div>
                <p className="font-medium">{t.name}</p>
                <p className="text-muted-foreground">
                  {types.data.find((x) => x.type === t.type)?.label} · {Object.keys(t.mapping.fields).length} columns · saved <Moment value={t.updatedAt} />
                  {t.stale && " · made for older fields: check it before use"}
                </p>
              </div>
              {can.has("school.imports.templates.manage") && <RemoveTemplate schoolId={schoolId} id={t.id} name={t.name} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
