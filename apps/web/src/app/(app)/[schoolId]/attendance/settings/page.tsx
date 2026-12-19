import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { AttendanceSettingsPanel } from "@/components/attendance/settings-panel";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { AttendanceSettingsView } from "@/lib/types";

export const metadata = { title: "Attendance settings · School Management" };

export default function AttendanceSettingsPage(props: PageProps<"/[schoolId]/attendance/settings">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.attendance.read")) return <Alert tone="warn">You do not have access to attendance.</Alert>;
  const settings = await serverGet<AttendanceSettingsView>(`/schools/${schoolId}/attendance/settings`);
  if (settings.status === "unauthenticated") redirect("/login?reason=expired");
  if (settings.status !== "ok") notFound();
  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className="text-sm"><Link className="underline" href={`/${schoolId}/attendance`}>← Attendance</Link></p>
        <h1 className="mt-1 text-2xl font-semibold">Attendance settings</h1>
        <p className="mt-1 text-sm text-foreground/70">Changes apply from now on. Attendance already recorded keeps the status name and rule it was marked with.</p>
      </div>
      <AttendanceSettingsPanel schoolId={schoolId} settings={settings.data} canManage={can.has("school.attendance.configuration.manage")} />
    </div>
  );
}
