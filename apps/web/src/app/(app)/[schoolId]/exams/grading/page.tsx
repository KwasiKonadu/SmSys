import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { GradingEditor } from "@/components/exams/grading-editor";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { AssessmentCategoryView, GradingSystemView } from "@/lib/types";

export const metadata = { title: "Grading systems · School Management" };

export default function GradingPage(props: PageProps<"/[schoolId]/exams/grading">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.exams.read")) return <Alert tone="warn">You do not have access to examinations.</Alert>;
  const [systems, categories] = await Promise.all([
    serverGet<{ items: GradingSystemView[] }>(`/schools/${schoolId}/exams/grading-systems`),
    serverGet<{ items: AssessmentCategoryView[] }>(`/schools/${schoolId}/exams/categories`),
  ]);
  if (systems.status === "unauthenticated") redirect("/login?reason=expired");
  if (systems.status !== "ok" || categories.status !== "ok") notFound();
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm"><Link className="underline" href={`/${schoolId}/exams`}>← Examinations</Link></p>
      <h1 className="text-2xl font-semibold">Grading systems</h1>
      <GradingEditor schoolId={schoolId} systems={systems.data.items} categories={categories.data.items} canGrading={can.has("school.exams.grading.manage")} canManage={can.has("school.exams.manage")} />
    </div>
  );
}
