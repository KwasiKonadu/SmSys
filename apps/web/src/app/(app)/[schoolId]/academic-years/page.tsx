import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { YearsPanel } from "@/components/school/years-panel";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { AcademicYears } from "@/lib/types";

export const metadata = { title: "Academic years · School Management" };

export default function YearsPage(props: PageProps<"/[schoolId]/academic-years">) {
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
  const [result, can] = await Promise.all([serverGet<AcademicYears>(`/schools/${schoolId}/academic-years`), schoolPermissions(schoolId)]);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s academic years.</Alert>;
  if (result.status !== "ok") notFound();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Academic years</h1>
        <p className="mt-1 text-sm text-foreground/70">
          Years move from draft to upcoming to active, then complete and are archived. Completed years stay as history.
        </p>
      </div>
      <YearsPanel schoolId={schoolId} data={result.data} canManage={can.has("school.calendar.manage")} />
    </div>
  );
}
