import { Breadcrumb } from "@/components/ui/breadcrumb";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { GradingEditor } from "@/components/exams/grading-editor";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { ExamTypeView, GradingSystemView } from "@/lib/types";

export const metadata = { title: "Grades and exam types · School Management" };

export default function GradingPage(props: PageProps<"/[schoolId]/exams/grading">) {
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
  const [systems, types] = await Promise.all([
    serverGet<{ items: GradingSystemView[] }>(`/schools/${schoolId}/exams/grading-systems`),
    serverGet<{ items: ExamTypeView[] }>(`/schools/${schoolId}/exams/types`),
  ]);
  if (systems.status === "unauthenticated") redirect("/login?reason=expired");
  if (systems.status !== "ok" || types.status !== "ok") notFound();
  return (
    <div className="flex flex-col gap-4">
      <Breadcrumb items={[{ label: "Examinations", href: `/${schoolId}/exams` }, { label: "Grades and exam types" }]} />
      <h1 className="page-title">Grades and exam types</h1>
      <GradingEditor schoolId={schoolId} systems={systems.data.items} types={types.data.items} canGrading={can.has("school.exams.grading.manage")} />
    </div>
  );
}
