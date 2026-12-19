import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/data/auto-refresh";
import { DataNav } from "@/components/data/data-nav";
import { ExportForm, FullExportButton, type Kind } from "@/components/data/export-form";
import { MOVING, STATUS_LABELS, statusTone, type ExportView, type Paged } from "@/components/data/types";
import { Pager } from "@/components/notifications/pager";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { formatSize } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { Structure } from "@/lib/types";
import { Moment } from "@/components/moment";

export const metadata = { title: "Exports · School Management" };

export default function ExportsPage(props: PageProps<"/[schoolId]/data/exports">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} search={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ params, search }: { params: Promise<{ schoolId: string }>; search: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ schoolId }, q] = await Promise.all([params, search]);
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.exports.manage")) return <Alert tone="warn">You do not have access to exports.</Alert>;
  const page = Math.max(1, Number(q.page) || 1);
  const [kinds, list, structure] = await Promise.all([
    serverGet<{ items: Kind[]; full: { allowed: boolean } }>(`/schools/${schoolId}/exports/kinds`),
    serverGet<Paged<ExportView>>(`/schools/${schoolId}/exports?page=${page}&pageSize=20`),
    serverGet<Structure>(`/schools/${schoolId}/structure`),
  ]);
  if (list.status === "unauthenticated") redirect("/login?reason=expired");
  if (list.status !== "ok" || kinds.status !== "ok") notFound();
  // Without access to the structure the year and class filters are simply empty.
  const { years, units } = structure.status === "ok" ? structure.data : { years: [], units: [] };

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Exports</h1>
      <DataNav schoolId={schoolId} can={can} />
      <Section title="Export records" description="One kind of record as a spreadsheet.">
        <ExportForm schoolId={schoolId} kinds={kinds.data.items} years={years} units={units} />
      </Section>
      {kinds.data.full.allowed && (
        <Section title="Full school export" description="A ZIP package of the school’s records, their relationships and documents, with checksums, for safekeeping or a later move.">
          <FullExportButton schoolId={schoolId} />
        </Section>
      )}
      <Section title="Export history">
        <AutoRefresh active={list.data.items.some((i) => MOVING.includes(i.status))} />
        {list.data.items.length === 0 ? <p className="text-sm text-foreground/70">Nothing has been exported yet.</p> : (
          <ul aria-label="Exports" className="divide-y divide-foreground/10 text-sm">
            {list.data.items.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <p className="font-medium">{e.label} · {e.format}</p>
                  <p className="text-foreground/70">
                    {e.requestedBy} · <Moment value={e.requestedAt} />
                    {e.records !== null && ` · ${e.records} records`}
                    {e.sizeBytes !== null && ` · ${formatSize(e.sizeBytes)}`}
                    {e.status === "READY" && e.expiresAt && <> · available until <Moment value={e.expiresAt} /></>}
                  </p>
                  {e.error && <p className="text-red-600">{e.error}</p>}
                </div>
                <div className="flex items-center gap-3">
                  <Badge tone={statusTone(e.status)}>{STATUS_LABELS[e.status]}</Badge>
                  {e.status === "READY" && can.has("school.exports.download") && <a className="underline" href={`/api/schools/${schoolId}/exports/${e.id}/file`}>Download</a>}
                </div>
              </li>
            ))}
          </ul>
        )}
        <Pager page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} href={(p) => `/${schoolId}/data/exports?page=${p}`} />
      </Section>
    </div>
  );
}
