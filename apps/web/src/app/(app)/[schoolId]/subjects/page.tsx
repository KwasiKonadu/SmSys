import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { SubjectsEditor } from "@/components/school/subjects-editor";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { Structure, Subjects } from "@/lib/types";

export const metadata = { title: "Subjects · School Management" };

export default function SubjectsPage(props: PageProps<"/[schoolId]/subjects">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} />
      </Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const [subjects, structure, can] = await Promise.all([
    serverGet<Subjects>(`/schools/${schoolId}/subjects`),
    serverGet<Structure>(`/schools/${schoolId}/structure`),
    schoolPermissions(schoolId),
  ]);
  if (subjects.status === "unauthenticated") redirect("/login?reason=expired");
  if (subjects.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s subjects.</Alert>;
  if (subjects.status !== "ok" || structure.status !== "ok") notFound();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Subjects</h1>
        <p className="mt-1 text-sm text-foreground/70">
          Define the subjects the school teaches, then say where each is taught: in which grades or classes. Not every subject has to be taught everywhere.
        </p>
      </div>
      <SubjectsEditor schoolId={schoolId} data={subjects.data} structure={structure.data} canManage={can.has("school.subjects.manage")} />
    </div>
  );
}
