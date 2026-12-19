import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { ExamStructure } from "@/components/exams/exam-structure";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { dateOnly, RESULT_STATUS, resultTone } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { AssessmentCategoryView, ExamSheetItem, ExamView } from "@/lib/types";

export const metadata = { title: "Examination · School Management" };

export default function ExamPage(props: PageProps<"/[schoolId]/exams/[examId]">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string; examId: string }> }) {
  const { schoolId, examId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.exams.read")) return <Alert tone="warn">You do not have access to examinations.</Alert>;
  const [exam, sheets, categories] = await Promise.all([
    serverGet<ExamView>(`/schools/${schoolId}/exams/examinations/${examId}`),
    serverGet<{ items: ExamSheetItem[] }>(`/schools/${schoolId}/exams/examinations/${examId}/sheets`),
    serverGet<{ items: AssessmentCategoryView[] }>(`/schools/${schoolId}/exams/categories`),
  ]);
  if (exam.status === "unauthenticated") redirect("/login?reason=expired");
  if (exam.status !== "ok" || sheets.status !== "ok") notFound();
  const e = exam.data;
  const base = `/schools/${schoolId}/exams/${examId}`;
  const q = (s: ExamSheetItem) => `?subjectId=${s.subject.id}&unitId=${s.unit.id}`;
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm"><Link className="underline" href={`/${schoolId}/exams`}>← Examinations</Link></p>
      <div>
        <h1 className="text-2xl font-semibold">{e.name}</h1>
        <p className="mt-1 text-sm text-foreground/70">{e.academicYear.name}{e.academicPeriod ? ` · ${e.academicPeriod.name}` : ""} · {dateOnly(e.startsOn)} – {dateOnly(e.endsOn)} · Grading: {e.gradingSystem?.name ?? "none chosen"}</p>
        {e.description && <p className="mt-1 text-sm">{e.description}</p>}
        <p className="mt-1 text-sm text-foreground/70">Covers: {e.units.map((u) => u.name).join(", ")}{e.subjects.length ? ` · Subjects: ${e.subjects.map((s) => s.name).join(", ")}` : " · All subjects offered"}</p>
      </div>
      <ExamStructure schoolId={schoolId} exam={e} categories={categories.status === "ok" ? categories.data.items : []} canManage={can.has("school.exams.manage")} />
      {e.status !== "DRAFT" && (
        <Section title="Score sheets" description="One sheet for each class and subject you can work on.">
          {sheets.data.items.length === 0 ? <p className="text-sm text-foreground/70">No sheets are available to you.</p> : (
            <table aria-label="Score sheets" className="w-full text-left text-sm">
              <thead><tr className="border-b border-foreground/15"><th className="py-2 font-medium">Class</th><th className="py-2 font-medium">Subject</th><th className="py-2 text-right font-medium">Scores recorded</th><th className="py-2 text-right font-medium">Not entered</th><th className="py-2 pl-4 font-medium">Results</th><th /></tr></thead>
              <tbody className="divide-y divide-foreground/10">
                {sheets.data.items.map((s) => (
                  <tr key={`${s.unit.id}${s.subject.id}`}>
                    <td className="py-2">{s.unit.name}</td><td className="py-2">{s.subject.name}</td>
                    <td className="py-2 text-right">{s.recorded} of {s.expected}</td><td className="py-2 text-right">{s.notEntered}</td>
                    <td className="py-2 pl-4"><span className="flex flex-wrap gap-1">{(Object.keys(RESULT_STATUS) as (keyof typeof RESULT_STATUS)[]).filter((k) => s.results[k]).map((k) => <Badge key={k} tone={resultTone(k)}>{RESULT_STATUS[k]} {s.results[k]}</Badge>)}{Object.keys(s.results).length === 0 && <span className="text-foreground/60">Not calculated</span>}</span></td>
                    <td className="py-2 text-right"><Link className="underline" href={`${base}/sheet${q(s)}`}>Scores<span className="sr-only"> for {s.subject.name} {s.unit.name}</span></Link>{" · "}<Link className="underline" href={`${base}/results${q(s)}`}>Results<span className="sr-only"> for {s.subject.name} {s.unit.name}</span></Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      )}
    </div>
  );
}
