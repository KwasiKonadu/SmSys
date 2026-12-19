import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { ResultsPanel } from "@/components/exams/results-panel";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { ResultBatchView, ScoreSheetView } from "@/lib/types";

export const metadata = { title: "Results · School Management" };

export default function ResultsPage(props: PageProps<"/[schoolId]/exams/[examId]/results">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string; examId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId, examId } = await params;
  const raw = await searchParams;
  const query = new URLSearchParams({ subjectId: typeof raw.subjectId === "string" ? raw.subjectId : "", unitId: typeof raw.unitId === "string" ? raw.unitId : "" });
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.exams.read")) return <Alert tone="warn">You do not have access to examinations.</Alert>;
  const [batch, sheet] = await Promise.all([
    serverGet<ResultBatchView>(`/schools/${schoolId}/exams/examinations/${examId}/results?${query}`),
    serverGet<ScoreSheetView>(`/schools/${schoolId}/exams/examinations/${examId}/sheet?${query}`),
  ]);
  if (batch.status === "unauthenticated") redirect("/login?reason=expired");
  if (batch.status !== "ok" || sheet.status !== "ok") notFound();
  const base = `/schools/${schoolId}/exams/${examId}`;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm"><Link className="underline" href={base}>← {sheet.data.examination.name}</Link>{" · "}<Link className="underline" href={`${base}/sheet?${query}`}>Scores</Link></p>
      <ResultsPanel
        schoolId={schoolId} examId={examId} batch={batch.data} sheet={sheet.data}
        access={{ review: can.has("school.exams.results.review"), approve: can.has("school.exams.results.approve"), finalize: can.has("school.exams.results.finalize"), correct: can.has("school.exams.results.correct"), history: can.has("school.exams.history.read") }}
      />
    </div>
  );
}
