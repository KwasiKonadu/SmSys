import { ToolbarControls } from "@/components/shell/toolbar";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { RESULT_STATUS, resultTone } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { ExamListItem, ExamMissingItem, ExamReportRow, ExamSummaryRow, Paged } from "@/lib/types";
import { ClickableRow } from "@/components/ui/clickable-row";

export const metadata = { title: "Examination reports · School Management" };

export default function ExamReportsPage(props: PageProps<"/[schoolId]/exams/reports">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

const button = "btn btn-outline";

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const pick = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : "");
  const filter = new URLSearchParams(Object.fromEntries(["examinationId", "status"].map((k) => [k, pick(k)]).filter(([, v]) => v)));
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.exams.reports.read")) return <Alert tone="warn">You do not have access to examination reports.</Alert>;
  const [exams, summary, results, missing] = await Promise.all([
    serverGet<{ items: ExamListItem[] }>(`/schools/${schoolId}/exams/examinations`),
    serverGet<{ rows: ExamSummaryRow[]; distribution: { examinationId: string; subjectId: string; subject: string; grade: string; count: number }[] }>(`/schools/${schoolId}/exams/reports/summary?${filter}`),
    serverGet<Paged<ExamReportRow>>(`/schools/${schoolId}/exams/reports/results?${new URLSearchParams({ ...Object.fromEntries(filter), pageSize: "100" })}`),
    serverGet<{ items: ExamMissingItem[] }>(`/schools/${schoolId}/exams/reports/missing-scores?${filter}`),
  ]);
  if (summary.status === "unauthenticated") redirect("/login?reason=expired");
  if (exams.status !== "ok" || summary.status !== "ok" || results.status !== "ok" || missing.status !== "ok") notFound();
  const examId = pick("examinationId");

  return (
    <div className="flex flex-col gap-6">
      <Breadcrumb items={[{ label: "Reports", href: `/${schoolId}/reporting` }, { label: "Examination reports" }]} />
      <h1 className="page-title">Examination reports</h1>
      <form method="get" aria-label="Filter reports" className="data-toolbar">
        <div className="flex flex-col gap-1.5"><label htmlFor="rep-exam" className="text-xs font-medium text-muted-foreground">Examination</label>
          <select id="rep-exam" name="examinationId" defaultValue={examId} className="h-9 px-3 text-sm"><option value="">All examinations</option>{exams.data.items.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.academicYear.name})</option>)}</select></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="rep-status" className="text-xs font-medium text-muted-foreground">Status</label>
          <select id="rep-status" name="status" defaultValue={pick("status")} className="h-9 px-3 text-sm"><option value="">Any status</option>{Object.entries(RESULT_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <button type="submit" className="btn btn-outline">Show</button>
        <ToolbarControls />
{can.has("school.exams.export") && <div className="toolbar-actions">
          <a className={button} href={`/api/schools/${schoolId}/exams/export?${new URLSearchParams({ ...Object.fromEntries(filter), kind: "results" })}`}>Export results CSV</a>
          <a className={button} href={`/api/schools/${schoolId}/exams/export?${new URLSearchParams({ ...Object.fromEntries(filter), kind: "summary" })}`}>Export summary CSV</a>
        </div>}
      </form>

      <Section title="Class performance" description="Averages use only results that have a total. Incomplete results are counted separately and never as zero.">
        {summary.data.rows.length === 0 ? <p className="text-sm text-muted-foreground">No results yet.</p> : (
          <table aria-label="Class performance" className="w-full text-left text-sm">
            <thead><tr className="border-b border-navy-200"><th className="py-2 font-medium">Examination</th><th className="py-2 font-medium">Class</th><th className="py-2 font-medium">Subject</th><th className="py-2 text-right font-medium">Results</th><th className="py-2 text-right font-medium">Incomplete</th><th className="py-2 text-right font-medium">Draft</th><th className="py-2 text-right font-medium">In review</th><th className="py-2 text-right font-medium">Approved</th><th className="py-2 text-right font-medium">Finalized</th><th className="py-2 text-right font-medium">Average</th><th className="py-2 text-right font-medium">High</th><th className="py-2 text-right font-medium">Low</th></tr></thead>
            <tbody className="divide-y divide-border">{summary.data.rows.map((r) => (
              <tr key={`${r.examinationId}${r.unitId}${r.subjectId}`}><td className="py-2">{r.examination}</td><td className="py-2">{r.unit}</td><td className="py-2">{r.subject}</td><td className="py-2 text-right">{r.results}</td><td className="py-2 text-right">{r.incomplete}</td><td className="py-2 text-right">{r.calculated}</td><td className="py-2 text-right">{r.underReview}</td><td className="py-2 text-right">{r.approved}</td><td className="py-2 text-right">{r.finalized}</td><td className="py-2 text-right">{r.average ?? "—"}</td><td className="py-2 text-right">{r.highest ?? "—"}</td><td className="py-2 text-right">{r.lowest ?? "—"}</td></tr>
            ))}</tbody>
          </table>
        )}
      </Section>

      <Section title="Grade distribution">
        {summary.data.distribution.length === 0 ? <p className="text-sm text-muted-foreground">No graded results yet.</p> : (
          <ul className="text-sm">{[...new Set(summary.data.distribution.map((d) => d.subject))].map((subject) => (
            <li key={subject} className="py-1"><span className="font-medium">{subject}:</span> {summary.data.distribution.filter((d) => d.subject === subject).map((d) => `${d.grade} ${d.count}`).join(" · ")}</li>
          ))}</ul>
        )}
      </Section>

      <Section title="Missing and incomplete scores" description="Sheets with scores not yet entered, or results that are incomplete.">
        {missing.data.items.length === 0 ? <p className="text-sm text-muted-foreground">Nothing is missing.</p> : (
          <table aria-label="Missing scores" className="w-full text-left text-sm">
            <thead><tr className="border-b border-navy-200"><th className="py-2 font-medium">Examination</th><th className="py-2 font-medium">Class</th><th className="py-2 font-medium">Subject</th><th className="py-2 text-right font-medium">Not entered</th><th className="py-2 text-right font-medium">Incomplete results</th></tr></thead>
            <tbody className="divide-y divide-border">{missing.data.items.map((m) => (
              <ClickableRow key={`${m.examinationId}${m.unit.id}${m.subject.id}`} href={`/${schoolId}/exams/${m.examinationId}/sheet?subjectId=${m.subject.id}&unitId=${m.unit.id}`}><td className="py-2"><Link className="link" href={`/${schoolId}/exams/${m.examinationId}/sheet?subjectId=${m.subject.id}&unitId=${m.unit.id}`}>{m.examination}</Link></td><td className="py-2">{m.unit.name}</td><td className="py-2">{m.subject.name}</td><td className="py-2 text-right">{m.notEntered}</td><td className="py-2 text-right">{m.results.INCOMPLETE ?? 0}</td></ClickableRow>
            ))}</tbody>
          </table>
        )}
      </Section>

      <Section title="Results" description={`${results.data.total} result(s). The status of each is shown; drafts are not final.`}>
        <table aria-label="Results" className="w-full text-left text-sm">
          <thead><tr className="border-b border-navy-200"><th className="py-2 font-medium">Student</th><th className="py-2 font-medium">Examination</th><th className="py-2 font-medium">Class</th><th className="py-2 font-medium">Subject</th><th className="py-2 text-right font-medium">Total</th><th className="py-2 pl-4 font-medium">Grade</th><th className="py-2 pl-4 font-medium">Status</th></tr></thead>
          <tbody className="divide-y divide-border">{results.data.items.map((r) => (
            <ClickableRow key={r.id} href={can.has("school.exams.history.read") ? `/${schoolId}/exams/students/${r.studentId}` : undefined}><td className="py-2">{can.has("school.exams.history.read") ? <Link className="link" href={`/${schoolId}/exams/students/${r.studentId}`}>{r.name}</Link> : r.name}</td><td className="py-2">{r.examination}</td><td className="py-2">{r.unit}</td><td className="py-2">{r.subject}</td><td className="py-2 text-right">{r.total ?? "—"}</td><td className="py-2 pl-4">{r.grade ?? "—"}</td><td className="py-2 pl-4"><Badge tone={resultTone(r.status)}>{RESULT_STATUS[r.status]}</Badge>{r.stale && <span className="ml-1 text-xs">out of date</span>}</td></ClickableRow>
          ))}</tbody>
        </table>
      </Section>
    </div>
  );
}
