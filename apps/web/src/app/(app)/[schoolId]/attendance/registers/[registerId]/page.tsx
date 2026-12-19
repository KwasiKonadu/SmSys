import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { RegisterSheet } from "@/components/attendance/register-sheet";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { AttendanceCorrectionView, AttendanceSettingsView, RegisterView } from "@/lib/types";

export const metadata = { title: "Register · School Management" };

export default function RegisterPage(props: PageProps<"/[schoolId]/attendance/registers/[registerId]">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string; registerId: string }> }) {
  const { schoolId, registerId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.attendance.read")) return <Alert tone="warn">You do not have access to attendance.</Alert>;
  const [register, settings, corrections] = await Promise.all([
    serverGet<RegisterView>(`/schools/${schoolId}/attendance/registers/${registerId}`),
    serverGet<AttendanceSettingsView>(`/schools/${schoolId}/attendance/settings`),
    can.has("school.attendance.correct") ? serverGet<{ items: AttendanceCorrectionView[] }>(`/schools/${schoolId}/attendance/registers/${registerId}/corrections`) : null,
  ]);
  if (register.status === "unauthenticated") redirect("/login?reason=expired");
  if (register.status !== "ok" || settings.status !== "ok") notFound();
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm"><Link className="underline" href={`/${schoolId}/attendance`}>← Attendance</Link></p>
      <RegisterSheet
        schoolId={schoolId} register={register.data} statuses={settings.data.statuses} corrections={corrections?.status === "ok" ? corrections.data.items : []}
        access={{ mark: can.has("school.attendance.mark"), submit: can.has("school.attendance.submit"), correct: can.has("school.attendance.correct"), reopen: can.has("school.attendance.reopen") }}
      />
    </div>
  );
}
