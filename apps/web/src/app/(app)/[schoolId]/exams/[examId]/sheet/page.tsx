import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { ScoreSheet } from "@/components/exams/score-sheet";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { ScoreSheetView } from "@/lib/types";

export const metadata = { title: "Scores · School Management" };

export default function SheetPage(props: PageProps<"/[schoolId]/exams/[examId]/sheet">) {
  return (
    <main className="mx-auto w-full max-w-6xl flex-1 p-8">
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
  const sheet = await serverGet<ScoreSheetView>(`/schools/${schoolId}/exams/examinations/${examId}/sheet?${new URLSearchParams({ subjectId, unitId })}`);
  if (sheet.status === "unauthenticated") redirect("/login?reason=expired");
  if (sheet.status !== "ok") notFound();
  const base = `/schools/${schoolId}/exams/${examId}`;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm"><Link className="underline" href={base}>← {sheet.data.examination.name}</Link></p>
      <ScoreSheet schoolId={schoolId} sheet={sheet.data} canEnter={can.has("school.exams.scores.enter")} resultsHref={can.has("school.exams.results.review") || can.has("school.exams.results.approve") ? `${base}/results?subjectId=${subjectId}&unitId=${unitId}` : null} />
    </div>
  );
}
