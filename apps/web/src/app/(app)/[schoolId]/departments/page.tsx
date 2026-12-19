import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { DepartmentsManager } from "@/components/staff/departments-manager";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { StaffDepartments, StaffPage } from "@/lib/types";

export const metadata = { title: "Departments · School Management" };

export default function DepartmentsPage(props: PageProps<"/[schoolId]/departments">) {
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
  const [groups, people, can] = await Promise.all([
    serverGet<StaffDepartments>(`/schools/${schoolId}/staff-departments`),
    serverGet<StaffPage>(`/schools/${schoolId}/staff?status=ACTIVE&pageSize=100`),
    schoolPermissions(schoolId),
  ]);
  if (groups.status === "unauthenticated") redirect("/login?reason=expired");
  if (groups.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s departments.</Alert>;
  if (groups.status !== "ok") notFound();
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Departments</h1>
        <p className="mt-1 text-sm text-foreground/70">Organise staff the way the school does. Names, heads and membership are the school&apos;s own.</p>
      </div>
      <DepartmentsManager
        schoolId={schoolId}
        data={groups.data}
        people={people.status === "ok" ? people.data.items.map((s) => ({ id: s.id, name: s.name })) : []}
        canManage={can.has("school.staff.departments.manage")}
      />
    </div>
  );
}
