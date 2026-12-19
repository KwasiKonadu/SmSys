import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/data/auto-refresh";
import { DataNav } from "@/components/data/data-nav";
import { ImportActions } from "@/components/data/import-actions";
import { ImportRows } from "@/components/data/import-rows";
import { MappingForm } from "@/components/data/mapping-form";
import { MODE_LABELS, MOVING, STATUS_LABELS, statusTone, type ImportRow, type ImportTypeInfo, type ImportView, type Paged, type Template } from "@/components/data/types";
import { Pager } from "@/components/notifications/pager";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import { Moment } from "@/components/moment";

export const metadata = { title: "Import · School Management" };

const SHOW: Record<string, string> = { all: "All rows", problems: "Problems", create: "To create", update: "To update", skip: "To skip" };

export default function ImportPage(props: PageProps<"/[schoolId]/data/imports/[importId]">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} search={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ params, search }: { params: Promise<{ schoolId: string; importId: string }>; search: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ schoolId, importId }, q] = await Promise.all([params, search]);
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.imports.read")) return <Alert tone="warn">You do not have access to imports.</Alert>;
  const show = typeof q.show === "string" && q.show in SHOW ? q.show : "all";
  const page = Math.max(1, Number(q.page) || 1);
  const api = `/schools/${schoolId}/imports`;

  const found = await serverGet<ImportView>(`${api}/${importId}`);
  if (found.status === "unauthenticated") redirect("/login?reason=expired");
  if (found.status !== "ok") notFound();
  const job = found.data;
  const [types, templates, rows] = await Promise.all([
    serverGet<ImportTypeInfo[]>(`${api}/types`),
    serverGet<{ items: Template[] }>(`${api}/templates?type=${job.type}`),
    can.has("school.imports.review") ? serverGet<Paged<ImportRow>>(`${api}/${importId}/rows?show=${show}&page=${page}&pageSize=25`) : null,
  ]);
  const type = types.status === "ok" ? types.data.find((t) => t.type === job.type) : undefined;
  if (!type) notFound();
  const editable = ["MAPPING_REQUIRED", "READY_FOR_REVIEW", "VALIDATION_FAILED"].includes(job.status) && !job.purged;
  const manage = can.has("school.imports.manage") && type.allowed;
  const validated = job.status !== "MAPPING_REQUIRED" && job.status !== "UPLOADED";
  const base = `/schools/${schoolId}/data/imports/${importId}`;
  const s = job.summary;
  const counts: [string, number | undefined][] = [
    ["Total rows", job.totalRows], ["Valid", s.valid], ["Invalid", s.invalid], ["Duplicate", s.duplicate], ["Conflicts", s.conflict], ["Need a decision", s.review],
    ["Will create", s.create], ["Will update", s.update], ["Will skip", s.skip],
  ];

  return (
    <div className="flex flex-col gap-6">
      <DataNav schoolId={schoolId} can={can} />
      <div>
        <h1 className="text-2xl font-semibold break-words">{job.fileName}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={statusTone(job.status)}>{STATUS_LABELS[job.status]}</Badge>
          <span>{job.label} · {job.format} · {job.totalRows} rows · {MODE_LABELS[job.mode]}</span>
        </p>
      </div>
      <AutoRefresh active={MOVING.includes(job.status)} />
      {job.error && <Alert tone="error">{job.error}</Alert>}
      {!type.allowed && <Alert tone="warn">Your role does not include the permissions for these records, so you can only follow this import.</Alert>}
      {(job.status === "PROCESSING" || job.status === "APPROVED" || job.processedRows > 0) && (
        <Section title="Progress">
          <progress aria-label="Rows processed" className="w-full" max={job.totalRows} value={job.processedRows} />
          <p className="text-sm">{job.processedRows} of {job.totalRows} rows · {job.created} created · {job.updated} updated · {job.skipped} skipped · {job.failed} failed</p>
        </Section>
      )}
      {validated && Object.keys(s).length > 0 && (
        <Section title="Preview">
          <dl className="grid grid-cols-3 gap-3 text-sm">
            {counts.map(([label, n]) => (
              <div key={label}>
                <dt className="text-foreground/70">{label}</dt>
                <dd className="text-lg font-semibold">{n ?? 0}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}
      <ImportActions key={job.revision} schoolId={schoolId} job={job} canApprove={can.has("school.imports.approve") && type.allowed} canManage={manage} />
      {editable && manage && (
        <Section title="Columns" description="Say which column of your file holds what. Columns you do not choose are ignored.">
          <MappingForm key={job.revision} schoolId={schoolId} job={job} type={type} templates={templates.status === "ok" ? templates.data.items : []} canSaveTemplates={can.has("school.imports.templates.manage")} />
        </Section>
      )}
      {rows?.status === "ok" && type.allowed && validated && (
        <Section
          title="Rows"
          actions={!job.purged && <a className="text-sm underline" href={`/api${api}/${importId}/errors.csv`}>Download error report</a>}
        >
          <nav aria-label="Filter rows" className="mb-3 flex flex-wrap gap-3 text-sm">
            {Object.entries(SHOW).map(([key, label]) => (
              <Link key={key} href={`${base}?show=${key}`} aria-current={show === key ? "page" : undefined} className={show === key ? "font-semibold" : "underline"}>{label}</Link>
            ))}
          </nav>
          <ImportRows key={`${job.revision}-${show}-${page}`} schoolId={schoolId} importId={importId} rows={rows.data.items} editable={editable && manage && job.status !== "MAPPING_REQUIRED"} />
          <Pager page={rows.data.page} pageSize={rows.data.pageSize} total={rows.data.total} href={(p) => `${base}?show=${show}&page=${p}`} />
        </Section>
      )}
      <Section title="History">
        <ol aria-label="Import history" className="text-sm">
          {job.history?.map((h, i) => (
            <li key={i}><Moment value={h.at} /> · {STATUS_LABELS[h.to]}{h.by && ` · ${h.by}`}{h.note && ` · ${h.note}`}</li>
          ))}
        </ol>
      </Section>
    </div>
  );
}
