import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { StaffForm } from "@/components/staff/staff-form";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { StaffDepartments } from "@/lib/types";

export const metadata = { title: "Add staff member · School Management" };

export default function NewStaffPage(props: PageProps<"/[schoolId]/staff/new">) {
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
  const [groups, can] = await Promise.all([serverGet<StaffDepartments>(`/schools/${schoolId}/staff-departments`), schoolPermissions(schoolId)]);
  if (groups.status === "unauthenticated") redirect("/login?reason=expired");
  if (groups.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s staff.</Alert>;
  if (groups.status !== "ok") notFound();
  if (!can.has("school.staff.manage")) return <Alert tone="warn">You are not allowed to add staff.</Alert>;
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Add staff member</h1>
      <StaffForm
        schoolId={schoolId}
        designations={groups.data.designations.filter((d) => d.status === "ACTIVE")}
        departments={can.has("school.staff.departments.manage") ? groups.data.departments.filter((d) => d.status === "ACTIVE") : []}
      />
    </div>
  );
}
