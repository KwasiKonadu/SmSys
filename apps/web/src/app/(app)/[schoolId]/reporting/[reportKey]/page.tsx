import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/data/auto-refresh";
import { ReportExport } from "@/components/reporting/report-export";
import { type FilterInfo, type ReportFile, type ReportInfo, type ReportResult, type Value, words } from "@/components/reporting/types";
import { Stat, Stats } from "@/components/reporting/widgets";
import { Alert, Section } from "@/components/ui/section";
import { serverGet } from "@/lib/server-api";
import { Moment } from "@/components/moment";

export const metadata = { title: "Report · School Management" };

export default function ReportPage(props: PageProps<"/[schoolId]/reporting/[reportKey]">) {
  return (
    <main className="mx-auto w-full max-w-6xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

const PAGE_SIZE = 50;
const NUMERIC = ["int", "money", "decimal", "percent"];
const show = (v: Value) => (v === null ? "—" : v);
const control = "h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm";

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
        <p className="text-sm"><Link className="underline" href={`/${schoolId}/reporting`}>← Reporting</Link></p>
        <h1 className="mt-1 text-2xl font-semibold">{report.name}</h1>
        <p className="mt-1 text-sm text-foreground/70">{report.description} {report.dateContext}</p>
        {report.sensitive && <p className="mt-1 text-sm text-foreground/70">Viewing this report is recorded.</p>}
      </div>

      {report.filterInfo.length > 0 && (
        <form method="get" action={here} aria-label="Filter report" className="flex flex-wrap items-end gap-3">
          {report.filterInfo.map((f) => (
            <div key={f.key} className="flex flex-col gap-1.5">
              <label htmlFor={`f-${f.key}`} className="text-sm font-medium">{f.label}{f.required ? " (required)" : ""}</label>
              {f.type === "choice" ? (
                <select id={`f-${f.key}`} name={f.key} defaultValue={one(f.key)} className={control}>
                  <option value="">All</option>
                  {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : (
                <input id={`f-${f.key}`} name={f.key} type={f.type} defaultValue={one(f.key)} className={control} />
              )}
            </div>
          ))}
          <button type="submit" className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background">Show</button>
          <Link className="h-10 content-center text-sm underline" href={here}>Clear</Link>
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
              {data.coverage.batch > 1 && <Link className="underline" href={link({ examinationBatch: String(Math.min(data.coverage.batch - 1, data.coverage.batches)), page: "1" })}>Newer examinations</Link>}{" "}
              {data.coverage.batch < data.coverage.batches && <Link className="underline" href={link({ examinationBatch: String(data.coverage.batch + 1), page: "1" })}>Older examinations</Link>}
            </Alert>
          )}
          {data.summary.length > 0 && <Stats>{data.summary.map((m) => <Stat key={m.label} label={m.label} value={show(m.value)} />)}</Stats>}
          {data.notes.length > 0 && <ul aria-label="Notes" className="list-disc pl-5 text-sm text-foreground/70">{data.notes.filter((n) => data.coverage?.complete !== false || n !== data.coverage.description).map((n) => <li key={n}>{n}</li>)}</ul>}
          <Section title="Results" description={<>{data.total} row(s), as of <Moment value={data.generatedAt} />.</>}>
            {data.total === 0 ? (
              <p className="text-sm text-foreground/70">{data.coverage && !data.coverage.complete ? "Nothing in the examinations searched." : "Nothing matches."}</p>
            ) : (
              <div className="overflow-x-auto">
                <table aria-label={report.name} className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-foreground/15">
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
                  <tbody className="divide-y divide-foreground/10">
                    {data.rows.map((row, i) => (
                      <tr key={i}>
                        {data.columns.map((c) => {
                          const value = row[c.key] ?? null;
                          const target = c.key !== linked ? null : row.studentId ? `/schools/${schoolId}/students/${row.studentId}` : row.staffId ? `/schools/${schoolId}/staff/${row.staffId}` : null;
                          const text = c.type === "datetime" && typeof value === "string" ? <Moment value={value} /> : show(value);
                          return <td key={c.key} className={`py-2 pr-4 ${NUMERIC.includes(c.type) ? "text-right tabular-nums" : ""}`}>{target ? <Link className="underline" href={target}>{text}</Link> : text}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {pages > 1 && (
              <nav aria-label="Pages" className="mt-3 flex items-center gap-3 text-sm">
                {data.page > 1 && <Link className="underline" href={link({ page: String(data.page - 1) })}>Previous</Link>}
                <span>Page {data.page} of {pages}</span>
                {data.page < pages && <Link className="underline" href={link({ page: String(data.page + 1) })}>Next</Link>}
              </nav>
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
            <thead><tr className="border-b border-foreground/15"><th className="py-2 font-medium">Report</th><th className="py-2 font-medium">Requested</th><th className="py-2 font-medium">Status</th><th className="py-2 font-medium">File</th></tr></thead>
            <tbody className="divide-y divide-foreground/10">
              {files.data.items.map((f) => (
                <tr key={f.id}>
                  <td className="py-2">{f.label} ({f.format})</td>
                  <td className="py-2"><Moment value={f.requestedAt} /></td>
                  <td className="py-2">{f.status === "QUEUED" || f.status === "PROCESSING" ? "Being made…" : words(f.status)}{f.error ? `: ${f.error}` : ""}</td>
                  <td className="py-2">{f.status === "READY" ? <a className="underline" href={`/api/schools/${schoolId}/reporting/exports/${f.id}/file`}>Download</a> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </div>
  );
}
