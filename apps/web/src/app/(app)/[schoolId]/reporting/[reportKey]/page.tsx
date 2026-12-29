import { ToolbarControls } from "@/components/shell/toolbar";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { Pager } from "@/components/ui/pager";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/data/auto-refresh";
import { ReportExport } from "@/components/reporting/report-export";
import { type FilterInfo, type ReportFile, type ReportInfo, type ReportResult, type Value, words } from "@/components/reporting/types";
import { Stat, Stats } from "@/components/reporting/widgets";
import { DateInput } from "@/components/ui/date-input";
import { Alert, Section } from "@/components/ui/section";
import { serverGet } from "@/lib/server-api";
import { Moment } from "@/components/moment";

export const metadata = { title: "Report · School Management" };

export default function ReportPage(props: PageProps<"/[schoolId]/reporting/[reportKey]">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

const PAGE_SIZE = 50;
const NUMERIC = ["int", "money", "decimal", "percent"];
const show = (v: Value) => (v === null ? "—" : v);
const control = "h-9 px-3 text-sm";

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string; reportKey: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId, reportKey } = await params;
  const raw = await searchParams;
  const one = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string) : "");
  const api = `/schools/${schoolId}/reporting/reports/${encodeURIComponent(reportKey)}`;
  const described = await serverGet<ReportInfo & { filterInfo: FilterInfo[] }>(api);
  if (described.status === "unauthenticated") redirect("/login?reason=expired");
  if (described.status === "forbidden") return <Alert tone="warn">You do not have access to this report.</Alert>;
  if (described.status !== "ok") notFound();
  const report = described.data;
  // Procurement reports have many choices side by side, so each control says what it chooses.
  const named = report.category === "Procurement";

  const filters = Object.fromEntries(report.filterInfo.map((f) => [f.key, one(f.key)]).filter(([, v]) => v !== ""));
  const missing = report.filterInfo.filter((f) => f.required && !filters[f.key]);
  const page = Math.max(1, Number.parseInt(one("page") || "1", 10) || 1);
  const query = new URLSearchParams(filters);
  const sorting = one("sort") ? { sort: one("sort"), direction: one("direction") === "desc" ? "desc" : "asc" } : null;
  const results = missing.length
    ? null
    : await serverGet<ReportResult>(`${api}/results?${new URLSearchParams([...query, ...Object.entries(sorting ?? {}), ["page", String(page)], ["pageSize", String(PAGE_SIZE)]])}`);
  if (results && results.status === "unauthenticated") redirect("/login?reason=expired");
  const data = results?.status === "ok" ? results.data : null;
  const files = report.canExport ? await serverGet<{ items: ReportFile[] }>(`/schools/${schoolId}/reporting/exports`) : null;

  const here = `/schools/${schoolId}/reporting/${reportKey}`;
  const link = (extra: Record<string, string>) => `${here}?${new URLSearchParams({ ...filters, ...(sorting ?? {}), ...extra })}`;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const linked = data?.columns.find((c) => c.key === "name" || c.key === "student")?.key;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Breadcrumb items={[{ label: "Reports", href: `/${schoolId}/reporting` }, { label: report.name }]} />
        <h1 className="mt-2 page-title">{report.name}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{report.description} {report.dateContext}</p>
        {report.sensitive && <p className="mt-1 text-sm text-muted-foreground">Viewing this report is recorded.</p>}
      </div>

      {report.filterInfo.length > 0 && (
        <form method="get" action={here} aria-label="Filter report" className="data-toolbar">
          {report.filterInfo.map((f) => (
            <div key={f.key} className="flex flex-col gap-1.5">
              <label htmlFor={`f-${f.key}`} className="text-xs font-medium text-muted-foreground">{f.label}{f.required ? " (required)" : ""}</label>
              {f.type === "choice" ? (
                <select id={`f-${f.key}`} name={f.key} defaultValue={one(f.key)} className={control}>
                  <option value="">{named ? `Any ${f.label.toLowerCase()}` : "All"}</option>
                  {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : named && f.type === "date" ? (
                <DateInput id={`f-${f.key}`} name={f.key} defaultValue={one(f.key)} className={control} />
              ) : (
                <input placeholder={named && f.type === "text" ? "Person, item or number…" : undefined} id={`f-${f.key}`} name={f.key} type={f.type} defaultValue={one(f.key)} className={control} />
              )}
            </div>
          ))}
          <button type="submit" className="btn btn-outline">Show</button>
          <Link className="text-xs link" href={here}>Clear</Link>
        <ToolbarControls />
</form>
      )}

      {missing.length > 0 && <Alert tone="info">Choose {missing.map((f) => f.label.toLowerCase()).join(" and ")} to see this report.</Alert>}
      {results && results.status === "forbidden" && <Alert tone="warn">You do not have access to this report.</Alert>}
      {results && (results.status === "not-found") && <Alert tone="error">These filters cannot be used together, or nothing matches the number entered. Check them and try again.</Alert>}

      {data && (
        <>
          {data.coverage && !data.coverage.complete && (
            <Alert tone="warn">
              {data.coverage.description}{" "}
              {data.coverage.batch > 1 && <Link className="link" href={link({ examinationBatch: String(Math.min(data.coverage.batch - 1, data.coverage.batches)), page: "1" })}>Newer examinations</Link>}{" "}
              {data.coverage.batch < data.coverage.batches && <Link className="link" href={link({ examinationBatch: String(data.coverage.batch + 1), page: "1" })}>Older examinations</Link>}
            </Alert>
          )}
          {data.summary.length > 0 && <Stats>{data.summary.map((m) => <Stat key={m.label} label={m.label} value={show(m.value)} />)}</Stats>}
          {data.notes.length > 0 && <ul aria-label="Notes" className="list-disc pl-5 text-sm text-muted-foreground">{data.notes.filter((n) => data.coverage?.complete !== false || n !== data.coverage.description).map((n) => <li key={n}>{n}</li>)}</ul>}
          <Section title="Results" description={<>{data.total} row(s), as of <Moment value={data.generatedAt} />.</>}>
            {data.total === 0 ? (
              <p className="text-sm text-muted-foreground">{data.coverage && !data.coverage.complete ? "Nothing in the examinations searched." : "Nothing matches."}</p>
            ) : (
              <div className="overflow-x-auto">
                <table aria-label={report.name} className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-navy-200">
                      {data.columns.map((c) => {
                        const active = data.sort.column === c.key;
                        return (
                          <th key={c.key} aria-sort={active ? (data.sort.direction === "asc" ? "ascending" : "descending") : undefined} className={`py-2 pr-4 font-medium ${NUMERIC.includes(c.type) ? "text-right" : ""}`}>
                            <Link href={link({ sort: c.key, direction: active && data.sort.direction === "asc" ? "desc" : "asc", page: "1" })}>{c.label}{active ? (data.sort.direction === "asc" ? " ↑" : " ↓") : ""}</Link>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.rows.map((row, i) => (
                      <tr key={i}>
                        {data.columns.map((c) => {
                          const value = row[c.key] ?? null;
                          const target = c.key === "reference" && row.requestId ? `/${schoolId}/procurement/all/${row.requestId}` : c.key !== linked ? null : row.studentId ? `/schools/${schoolId}/students/${row.studentId}` : row.staffId ? `/schools/${schoolId}/staff/${row.staffId}` : null;
                          const text = c.type === "datetime" && typeof value === "string" ? <Moment value={value} /> : show(value);
                          return <td key={c.key} className={`py-2 pr-4 ${NUMERIC.includes(c.type) ? "text-right tabular-nums" : ""}`}>{target ? <Link className="link" href={target}>{text}</Link> : text}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {pages > 1 && (
              <Pager page={data.page} pageSize={data.pageSize} total={data.total} href={(p) => link({ page: String(p) })} />
            )}
          </Section>

          {report.canExport && (
            <Section title="Export" description={data.coverage && !data.coverage.complete ? `Only the examinations searched above (${data.coverage.from} to ${data.coverage.to} of ${data.coverage.total}), with these filters and this order. The file name says so.` : "The whole result with these filters and this order, made in the background."}>
              <ReportExport schoolId={schoolId} reportKey={reportKey} columns={data.columns} filters={filters} sort={data.sort.column} direction={data.sort.direction} />
            </Section>
          )}
        </>
      )}

      {files?.status === "ok" && files.data.items.length > 0 && (
        <Section title="Your report files">
          <AutoRefresh active={files.data.items.some((f) => f.status === "QUEUED" || f.status === "PROCESSING")} />
          <table aria-label="Your report files" className="w-full text-left text-sm">
            <thead><tr className="border-b border-navy-200"><th className="py-2 font-medium">Report</th><th className="py-2 font-medium">Requested</th><th className="py-2 font-medium">Status</th><th className="py-2 font-medium">File</th></tr></thead>
            <tbody className="divide-y divide-border">
              {files.data.items.map((f) => (
                <tr key={f.id}>
                  <td className="py-2">{f.label} ({f.format})</td>
                  <td className="py-2"><Moment value={f.requestedAt} /></td>
                  <td className="py-2">{f.status === "QUEUED" || f.status === "PROCESSING" ? "Being made…" : words(f.status)}{f.error ? `: ${f.error}` : ""}</td>
                  <td className="py-2">{f.status === "READY" ? <a className="link" href={`/api/schools/${schoolId}/reporting/exports/${f.id}/file`}>Download</a> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </div>
  );
}
