import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { StudentForm } from "@/components/students/student-form";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";

export const metadata = { title: "Register student · School Management" };

export default function NewStudentPage(props: PageProps<"/[schoolId]/students/new">) {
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
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.students.read")) redirect(`/${schoolId}`);
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm"><Link className="underline" href={`/${schoolId}/students`}>← Students</Link></p>
      <h1 className="text-2xl font-semibold">Register a student</h1>
      {can.has("school.students.manage") ? <StudentForm schoolId={schoolId} /> : <Alert tone="warn">You are not allowed to register students.</Alert>}
    </div>
  );
}
