import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { DepartmentMembers } from "@/components/staff/departments-manager";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { StaffPage } from "@/lib/types";

export const metadata = { title: "Department · School Management" };

interface Department {
  id: string;
  name: string;
  description: string | null;
  status: string;
  head: { id: string; name: string } | null;
  members: { id: string; name: string; staffType: string; staffNumber: string | null }[];
}

export default function DepartmentPage(props: PageProps<"/[schoolId]/departments/[departmentId]">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} />
      </Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string; departmentId: string }> }) {
  const { schoolId, departmentId } = await params;
  const [result, people, can] = await Promise.all([
    serverGet<Department>(`/schools/${schoolId}/staff-departments/${departmentId}`),
    serverGet<StaffPage>(`/schools/${schoolId}/staff?status=ACTIVE&pageSize=100`),
    schoolPermissions(schoolId),
  ]);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s departments.</Alert>;
  if (result.status !== "ok") notFound();
  const d = result.data;
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm"><Link className="underline" href={`/${schoolId}/departments`}>← Departments</Link></p>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{d.name}</h1>
        {d.status === "INACTIVE" && <Badge tone="warn">Inactive</Badge>}
      </div>
      {d.description && <p className="-mt-3 text-sm text-foreground/70">{d.description}</p>}
      <DepartmentMembers
        schoolId={schoolId}
        department={d}
        members={d.members}
        candidates={people.status === "ok" ? people.data.items.map((s) => ({ id: s.id, name: s.name })) : []}
        canManage={can.has("school.staff.departments.manage")}
      />
    </div>
  );
}
