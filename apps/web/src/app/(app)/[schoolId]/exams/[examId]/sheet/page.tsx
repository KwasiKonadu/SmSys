import { Breadcrumb } from "@/components/ui/breadcrumb";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { ScoreSheet } from "@/components/exams/score-sheet";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { ResultBatchView, ScoreSheetView } from "@/lib/types";

export const metadata = { title: "Scores and results · School Management" };

export default function SheetPage(props: PageProps<"/[schoolId]/exams/[examId]/sheet">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string; examId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId, examId } = await params;
  const raw = await searchParams;
  const subjectId = typeof raw.subjectId === "string" ? raw.subjectId : "";
  const unitId = typeof raw.unitId === "string" ? raw.unitId : "";
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.exams.read")) return <Alert tone="warn">You do not have access to examinations.</Alert>;
  const query = new URLSearchParams({ subjectId, unitId });
  const [sheet, batch] = await Promise.all([
    serverGet<ScoreSheetView>(`/schools/${schoolId}/exams/examinations/${examId}/sheet?${query}`),
    serverGet<ResultBatchView>(`/schools/${schoolId}/exams/examinations/${examId}/results?${query}`),
  ]);
  if (sheet.status === "unauthenticated") redirect("/login?reason=expired");
  if (sheet.status !== "ok" || batch.status !== "ok") notFound();
  const base = `/schools/${schoolId}/exams/${examId}`;
  return (
    <div className="flex flex-col gap-4">
      <Breadcrumb items={[{ label: sheet.data.examination.name, href: base }, { label: "Scores" }]} />
      <ScoreSheet
        schoolId={schoolId} sheet={sheet.data} batch={batch.data} canEnter={can.has("school.exams.scores.enter")}
        access={{ review: can.has("school.exams.results.review"), approve: can.has("school.exams.results.approve"), finalize: can.has("school.exams.results.finalize"), correct: can.has("school.exams.results.correct"), history: can.has("school.exams.history.read") }}
      />
    </div>
  );
}
