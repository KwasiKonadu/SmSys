import { Breadcrumb } from "@/components/ui/breadcrumb";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { PrintButton } from "@/components/fees/print-button";
import { Alert } from "@/components/ui/section";
import { schoolPermissions, getOverview } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { ExamHistoryItem, ExamOverall, StudentProfile } from "@/lib/types";

export const metadata = { title: "Report card · School Management" };

export default function ReportCardPage(props: PageProps<"/[schoolId]/students/[studentId]/report-card">) {
  return (
    <main className="page print:p-0">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

const score = (c: ExamHistoryItem["components"][number]) => (c.state === "ENTERED" ? c.score : c.state === "ABSENT" ? "Absent" : c.state === "EXEMPT" ? "Exempt" : "—");

function ordinal(n: number) {
  const r = n % 100;
  return `${n}${r >= 11 && r <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string; studentId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId, studentId } = await params;
  const raw = await searchParams;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.exams.history.read")) return <Alert tone="warn">You do not have access to examination results.</Alert>;
  const [profile, history, overview] = await Promise.all([
    serverGet<StudentProfile>(`/schools/${schoolId}/students/${studentId}`),
    serverGet<{ items: ExamHistoryItem[]; overall: ExamOverall[] }>(`/schools/${schoolId}/exams/students/${studentId}`),
    getOverview(schoolId),
  ]);
  if (history.status === "unauthenticated") redirect("/login?reason=expired");
  if (profile.status !== "ok" || history.status !== "ok") notFound();
  const student = profile.data;
  const school = overview.status === "ok" ? overview.data : null;

  // Only finalized results go on a report card; the others are counted so nobody is surprised by a gap.
  const years = [...new Map(history.data.items.flatMap((r) => (r.academicYear ? [[r.academicYear.id, r.academicYear.name] as const] : []))).entries()];
  const wanted = typeof raw.year === "string" ? raw.year : (years.at(-1)?.[0] ?? "");
  const inYear = history.data.items.filter((r) => r.academicYear?.id === wanted);
  const final = inYear.filter((r) => r.status === "FINALIZED");
  const pending = inYear.length - final.length;
  const all = [...new Map(final.map((r) => [r.examination.id, r.examination])).values()].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  const periods = [...new Map(all.flatMap((e) => { const p = final.find((r) => r.examination.id === e.id)?.academicPeriod; return p ? [[p.id, p.name] as const] : []; })).entries()];
  const period = typeof raw.period === "string" && periods.some(([id]) => id === raw.period) ? raw.period : "";
  const exams = period ? all.filter((e) => final.find((r) => r.examination.id === e.id)?.academicPeriod?.id === period) : all;
  const periodName = periods.find(([id]) => id === period)?.[1] ?? "";
  const here = `/${schoolId}/students/${studentId}/report-card`;
  const href = (y: string, p: string) => `${here}?year=${y}${p ? `&period=${p}` : ""}`;
  const className = inYear[0]?.unit.name ?? student.currentEnrollments[0]?.unit.name ?? "—";
  // With one period on the card its place in class goes at the top; with several, each goes under its own table.
  const single = exams.length === 1;
  const places = !single ? [] : exams.flatMap((e) => {
    const o = history.data.overall.find((x) => x.examinationId === e.id);
    const label = final.find((r) => r.examination.id === e.id)?.academicPeriod?.name ?? e.name;
    return o?.position ? [{ id: e.id, label, ...o.position }] : [];
  });
  const yearName = years.find(([id]) => id === wanted)?.[1] ?? "";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Breadcrumb items={[{ label: student.name, href: `/${schoolId}/students/${studentId}` }, { label: "Report card" }]} />
        <div className="flex items-center gap-3">
          {years.length > 1 && years.map(([id, name]) => <Link key={id} className={id === wanted ? "text-sm font-medium" : "link text-sm"} href={href(id, "")}>{name}</Link>)}
          <PrintButton label="Download PDF" title={`Report card - ${student.name}${yearName ? ` - ${yearName}` : ""}${periodName ? ` - ${periodName}` : ""}`} />
        </div>
      </div>
      {periods.length > 1 && (
        <nav aria-label="Period" className="flex flex-wrap gap-2 print:hidden">
          {[["", "All periods"] as const, ...periods].map(([id, name]) => <Link key={id} aria-current={id === period ? "page" : undefined} className={`btn ${id === period ? "btn-primary" : "btn-outline"}`} href={href(wanted, id)}>{name}</Link>)}
        </nav>
      )}
      {pending > 0 && <Alert tone="warn"><span className="print:hidden">{pending} result(s) in this year are not finalized yet, so they are left off.</span></Alert>}
      <article aria-label="Report card" className="flex flex-col gap-5 rounded-lg border border-input p-6 print:border-0">
        <header className="flex items-center gap-4 border-b border-input pb-4">
          {school?.branding.logoVersion && (
            // eslint-disable-next-line @next/next/no-img-element -- served by the authenticated API, not a static asset
            <img src={`/api/schools/${schoolId}/logo?v=${school.branding.logoVersion}`} alt="" className="h-16 w-16 object-contain" />
          )}
          <div>
            <h1 className="text-xl font-semibold">{school?.name ?? "School"}</h1>
            <p className="text-sm text-muted-foreground">Report card{yearName ? ` · ${yearName}` : ""}{periodName ? ` · ${periodName}` : ""}</p>
          </div>
        </header>
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
          <div><dt className="text-muted-foreground">Student</dt><dd className="font-medium">{student.name}</dd></div>
          <div><dt className="text-muted-foreground">Admission number</dt><dd className="font-medium">{student.admissionNumber ?? "—"}</dd></div>
          <div><dt className="text-muted-foreground">Class</dt><dd className="font-medium">{className}</dd></div>
          {places.map((p) => <div key={p.id}><dt className="text-muted-foreground">Position</dt><dd className="font-medium">{ordinal(p.rank)} out of {p.of}</dd></div>)}
        </dl>
        {exams.length === 0 ? <p className="text-sm text-muted-foreground">No finalized results for this year yet.</p> : exams.map((e) => {
          const rows = final.filter((r) => r.examination.id === e.id).sort((a, b) => a.subject.name.localeCompare(b.subject.name));
          const parts = [...new Set(rows.flatMap((r) => r.components.map((c) => c.name)))];
          const period = rows[0]?.academicPeriod?.name;
          const overall = history.data.overall.find((o) => o.examinationId === e.id);
          return (
            <section key={e.id} aria-label={e.name} className="break-inside-avoid">
              <h2 className="mb-1 text-base font-semibold">{period ?? e.name}{period && <span className="ml-2 text-sm font-normal text-muted-foreground">{e.name}</span>}</h2>
              <table aria-label={`${e.name} results`} className="w-full text-left text-sm">
                <thead><tr className="border-b border-navy-200">
                  <th className="py-1.5 font-medium">Subject</th>
                  {parts.map((p) => <th key={p} className="py-1.5 text-right font-medium">{p}</th>)}
                  <th className="py-1.5 text-right font-medium">Total</th><th className="py-1.5 pl-4 font-medium">Grade</th><th className="py-1.5 pl-4 font-medium">Remark</th>
                </tr></thead>
                <tbody className="divide-y divide-border">
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td className="py-1.5">{r.subject.name}</td>
                      {parts.map((p) => { const c = r.components.find((x) => x.name === p); return <td key={p} className="py-1.5 text-right">{c ? `${score(c)}` : "—"}</td>; })}
                      <td className="py-1.5 text-right font-medium">{r.total ?? "—"}</td>
                      <td className="py-1.5 pl-4">{r.grade ?? "—"}</td>
                      <td className="py-1.5 pl-4">{r.gradeDescription ?? r.remark ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {overall?.complete && overall.total && <p className="mt-1 text-sm">Overall average: <span className="font-medium">{overall.total}</span>{overall.grade ? ` · Grade ${overall.grade}` : ""}{!single && overall.position ? <> · Position: <span className="font-medium">{ordinal(overall.position.rank)}</span> out of {overall.position.of}</> : null}</p>}
            </section>
          );
        })}
        <footer className="mt-4 grid gap-8 text-sm sm:grid-cols-2">
          <div><div className="h-10 border-b border-foreground/40" /><p className="mt-1 text-muted-foreground">Class teacher&apos;s remark and signature</p></div>
          <div><div className="h-10 border-b border-foreground/40" /><p className="mt-1 text-muted-foreground">Head teacher&apos;s signature and date</p></div>
        </footer>
      </article>
    </div>
  );
}
