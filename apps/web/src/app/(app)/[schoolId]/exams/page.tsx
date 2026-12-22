import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { ExamForm } from "@/components/exams/exam-form";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { dateOnly, EXAM_STATUS, examTone } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { AcademicYear, AcademicYears, ExamListItem, ExamTypeView, GradingSystemView, Structure, Subjects } from "@/lib/types";
import { ClickableRow } from "@/components/ui/clickable-row";

export const metadata = { title: "Examinations · School Management" };

export default function ExamsPage(props: PageProps<"/[schoolId]/exams">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}


async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.exams.read")) return <Alert tone="warn">You do not have access to examinations.</Alert>;
  const manage = can.has("school.exams.manage");
  const [exams, grading, types, structure, subjects, yearsList] = await Promise.all([
    serverGet<{ items: ExamListItem[] }>(`/schools/${schoolId}/exams/examinations`),
    serverGet<{ items: GradingSystemView[] }>(`/schools/${schoolId}/exams/grading-systems`),
    serverGet<{ items: ExamTypeView[] }>(`/schools/${schoolId}/exams/types`),
    manage ? serverGet<Structure>(`/schools/${schoolId}/structure`) : null,
    manage ? serverGet<Subjects>(`/schools/${schoolId}/subjects`) : null,
    manage ? serverGet<AcademicYears>(`/schools/${schoolId}/academic-years`) : null,
  ]);
  if (exams.status === "unauthenticated") redirect("/login?reason=expired");
  if (exams.status !== "ok" || grading.status !== "ok" || types.status !== "ok") notFound();
  const years: AcademicYear[] = [];
  if (yearsList?.status === "ok") {
    for (const y of yearsList.data.years.filter((x) => x.status !== "ARCHIVED")) {
      const detail = await serverGet<AcademicYear>(`/schools/${schoolId}/academic-years/${y.id}`);
      years.push(detail.status === "ok" ? detail.data : y);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="page-title">Examinations</h1>
        <p className="mt-1 text-sm text-muted-foreground">Scores that are not yet entered are never counted as zero. Only finalized results are final.</p>
      </div>
      {manage && structure?.status === "ok" && subjects?.status === "ok" && (
        <ExamForm schoolId={schoolId} years={years} structure={structure.data} hasGrades={grading.data.items.some((g) => g.standard)} types={types.data.items} subjects={subjects.data.subjects} exams={exams.data.items} />
      )}
      <Section title="Examinations" description="Most recent first.">
        {exams.data.items.length === 0 ? <p className="text-sm text-muted-foreground">No examinations yet.</p> : (
          <table aria-label="Examinations" className="w-full text-left text-sm">
            <thead><tr className="border-b border-navy-200"><th className="py-2 font-medium">Examination</th><th className="py-2 font-medium">Year</th><th className="py-2 font-medium">Period</th><th className="py-2 font-medium">Dates</th><th className="py-2 pl-4 font-medium">Status</th></tr></thead>
            <tbody className="divide-y divide-border">
              {exams.data.items.map((x) => (
                <ClickableRow key={x.id} href={`/${schoolId}/exams/${x.id}`}>
                  <td className="py-2"><Link className="link" href={`/${schoolId}/exams/${x.id}`}>{x.name}</Link></td>
                  <td className="py-2">{x.academicYear.name}</td><td className="py-2">{x.academicPeriod?.name ?? "Whole year"}</td>
                  <td className="py-2">{dateOnly(x.startsOn)} – {dateOnly(x.endsOn)}</td>
                  <td className="py-2 pl-4"><Badge tone={examTone(x.status)}>{EXAM_STATUS[x.status]}</Badge></td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </div>
  );
}
