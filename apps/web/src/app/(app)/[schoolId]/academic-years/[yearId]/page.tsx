import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { YearDetail } from "@/components/school/year-detail";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { AcademicYear, AcademicYears } from "@/lib/types";

export const metadata = { title: "Academic year · School Management" };

export default function YearPage(props: PageProps<"/[schoolId]/academic-years/[yearId]">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} />
      </Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string; yearId: string }> }) {
  const { schoolId, yearId } = await params;
  const [year, years, can] = await Promise.all([
    serverGet<AcademicYear>(`/schools/${schoolId}/academic-years/${yearId}`),
    serverGet<AcademicYears>(`/schools/${schoolId}/academic-years`),
    schoolPermissions(schoolId),
  ]);
  if (year.status === "unauthenticated") redirect("/login?reason=expired");
  if (year.status !== "ok" || years.status !== "ok") notFound();

  return (
    <div className="flex flex-col gap-4">
      <Link href={`/${schoolId}/academic-years`} className="text-sm underline">
        All academic years
      </Link>
      <YearDetail
        schoolId={schoolId}
        year={year.data}
        usesPeriods={years.data.settings.usesAcademicPeriods}
        canManage={can.has("school.calendar.manage")}
      />
    </div>
  );
}
