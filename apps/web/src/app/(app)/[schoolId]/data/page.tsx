import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/data/auto-refresh";
import { DataNav } from "@/components/data/data-nav";
import { MOVING, STATUS_LABELS, statusTone, type ImportTypeInfo, type ImportView, type Paged } from "@/components/data/types";
import { UploadForm } from "@/components/data/upload-form";
import { Pager } from "@/components/notifications/pager";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import { Moment } from "@/components/moment";

export const metadata = { title: "Import and export · School Management" };

export default function DataPage(props: PageProps<"/[schoolId]/data">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} search={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ params, search }: { params: Promise<{ schoolId: string }>; search: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ schoolId }, q] = await Promise.all([params, search]);
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.imports.read")) {
    if (can.has("school.exports.manage")) redirect(`/${schoolId}/data/exports`);
    return <Alert tone="warn">You do not have access to imports.</Alert>;
  }
  const page = Math.max(1, Number(q.page) || 1);
  const [list, types, limits] = await Promise.all([
    serverGet<Paged<ImportView>>(`/schools/${schoolId}/imports?page=${page}&pageSize=20`),
    serverGet<ImportTypeInfo[]>(`/schools/${schoolId}/imports/types`),
    serverGet<{ maxBytes: number; maxRows: number }>(`/schools/${schoolId}/imports/limits`),
  ]);
  if (list.status === "unauthenticated") redirect("/login?reason=expired");
  if (list.status !== "ok" || types.status !== "ok" || limits.status !== "ok") notFound();
  const allowed = types.data.filter((t) => t.allowed);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Import and export</h1>
      <DataNav schoolId={schoolId} can={can} />
      {can.has("school.imports.manage") && (
        <Section title="New import" description="Bring in records from a spreadsheet.">
          {allowed.length ? <UploadForm schoolId={schoolId} types={allowed} limits={limits.data} /> : <p className="text-sm">Your role cannot write any of the records that can be imported.</p>}
        </Section>
      )}
      <Section title="Import history">
        <AutoRefresh active={list.data.items.some((i) => MOVING.includes(i.status))} />
        {list.data.items.length === 0 ? <p className="text-sm text-foreground/70">Nothing has been imported yet.</p> : (
          <ul aria-label="Imports" className="divide-y divide-foreground/10 text-sm">
            {list.data.items.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <Link className="font-medium underline" href={`/${schoolId}/data/imports/${i.id}`}>{i.fileName}</Link>
                  <p className="text-foreground/70">{i.label} · {i.totalRows} rows · {i.uploadedBy} · <Moment value={i.uploadedAt} /></p>
                </div>
                <Badge tone={statusTone(i.status)}>{STATUS_LABELS[i.status]}</Badge>
              </li>
            ))}
          </ul>
        )}
        <Pager page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} href={(p) => `/${schoolId}/data?page=${p}`} />
      </Section>
    </div>
  );
}
