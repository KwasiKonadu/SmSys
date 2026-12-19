import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { TeachingManager } from "@/components/staff/teaching-manager";
import { Alert } from "@/components/ui/section";
import { YEAR_STATUS } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { AcademicYears, StaffPage, TeachingView } from "@/lib/types";

export const metadata = { title: "Teaching · School Management" };

export default function TeachingPage(props: PageProps<"/[schoolId]/teaching">) {
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const [years, can] = await Promise.all([serverGet<AcademicYears>(`/schools/${schoolId}/academic-years`), schoolPermissions(schoolId)]);
  if (years.status === "unauthenticated") redirect("/login?reason=expired");
  if (years.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s teaching.</Alert>;
  if (years.status !== "ok") notFound();

  const list = years.data.years;
  const requested = typeof raw.year === "string" ? raw.year : undefined;
  const chosen = list.find((y) => y.id === requested) ?? list.find((y) => y.status === "ACTIVE") ?? list.find((y) => y.status === "UPCOMING") ?? list[0];
  const showEnded = raw.ended === "1";

  const [view, teachers] = chosen
    ? await Promise.all([
        serverGet<TeachingView>(`/schools/${schoolId}/teaching-view?academicYearId=${chosen.id}&state=${showEnded ? "all" : "open"}`),
        serverGet<StaffPage>(`/schools/${schoolId}/staff?type=TEACHING&status=ACTIVE&pageSize=100`),
      ])
    : [null, null];
  if (view && view.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s teaching.</Alert>;

  const select = "h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm";
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Teaching</h1>
        <p className="mt-1 text-sm text-foreground/70">Who teaches which classes and subjects, year by year. Earlier years stay on record.</p>
      </div>
      {list.length === 0 || !chosen ? (
        <Alert tone="info">Create an academic year first, under Academic years.</Alert>
      ) : (
        <>
          <form method="get" aria-label="Choose academic year" className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="teaching-year" className="text-sm font-medium">Academic year</label>
              <select id="teaching-year" name="year" defaultValue={chosen.id} className={select}>
                {list.map((y) => <option key={y.id} value={y.id}>{y.name} ({YEAR_STATUS[y.status]})</option>)}
              </select>
            </div>
            <label className="flex items-center gap-2 pb-2 text-sm">
              <input type="checkbox" name="ended" value="1" defaultChecked={showEnded} /> Include ended assignments
            </label>
            <button type="submit" className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90">Show</button>
          </form>
          {view && view.status === "ok" ? (
            <TeachingManager
              key={`${chosen.id}-${showEnded}`}
              schoolId={schoolId}
              view={view.data}
              teachers={teachers && teachers.status === "ok" ? teachers.data.items.map((s) => ({ id: s.id, name: s.name })) : []}
              canManage={can.has("school.teaching.manage")}
            />
          ) : (
            <Alert tone="warn">The teaching for this year could not be loaded.</Alert>
          )}
        </>
      )}
    </div>
  );
}
