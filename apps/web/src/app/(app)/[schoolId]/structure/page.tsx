import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { StructureEditor } from "@/components/school/structure-editor";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { Structure } from "@/lib/types";

export const metadata = { title: "Academic structure · School Management" };

export default function StructurePage(props: PageProps<"/[schoolId]/structure">) {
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
  const [result, can] = await Promise.all([serverGet<Structure>(`/schools/${schoolId}/structure`), schoolPermissions(schoolId)]);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s structure.</Alert>;
  if (result.status !== "ok") notFound();
  const { years } = result.data;
  // Show the year in use now, otherwise the next one coming, otherwise the latest.
  const current = years.find((y) => y.status === "ACTIVE") ?? years.find((y) => y.status === "UPCOMING") ?? years[0];

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Academic structure</h1>
        <p className="mt-1 text-sm text-foreground/70">
          Describe how your school is organised: its levels, grades, classes, streams or any grouping it uses. Subjects are attached to these on the Subjects page.
        </p>
      </div>
      <StructureEditor schoolId={schoolId} structure={result.data} canManage={can.has("school.structure.manage")} defaultYearId={current?.id ?? null} />
    </div>
  );
}
