import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { OpenRegisterForm } from "@/components/attendance/open-register-form";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { dateOnly, registerTone, REGISTER_STATE } from "@/lib/labels";
import { schoolPermissions, getOverview } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { AttendanceSettingsView, Paged, RegisterListItem, Structure } from "@/lib/types";

export const metadata = { title: "Attendance · School Management" };

export default function AttendancePage(props: PageProps<"/[schoolId]/attendance">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

const linkButton = "inline-flex h-10 items-center rounded-md border border-foreground/20 px-4 text-sm font-medium hover:bg-foreground/5";

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const state = typeof raw.state === "string" ? raw.state : "";
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.attendance.read")) return <Alert tone="warn">You do not have access to attendance.</Alert>;
  const query = new URLSearchParams({ pageSize: "30", ...(state === "open" ? { status: "OPEN" } : state === "submitted" ? { status: "SUBMITTED" } : {}) });
  const [settings, registers, structure] = await Promise.all([
    serverGet<AttendanceSettingsView>(`/schools/${schoolId}/attendance/settings`),
    serverGet<Paged<RegisterListItem>>(`/schools/${schoolId}/attendance/registers?${query}`),
    can.has("school.attendance.registers.create") ? serverGet<Structure>(`/schools/${schoolId}/structure`) : null,
  ]);
  if (settings.status === "unauthenticated") redirect("/login?reason=expired");
  if (settings.status !== "ok" || registers.status !== "ok") notFound();
  const overview = await getOverview(schoolId);
  if (overview.status !== "ok") notFound();
  const { today } = overview.data;
  const activeYear = structure?.status === "ok" ? structure.data.years.find((y) => y.status === "ACTIVE")?.id : undefined;
  const open = registers.data.items.filter((r) => r.state !== "SUBMITTED").length;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Attendance</h1>
        <p className="mt-1 text-sm text-foreground/70">
          {settings.data.mode === "DAILY" ? "Attendance is taken daily, one register per class and day." : "Attendance is taken by session, one register per class, day and session."}
          {" "}Unmarked students are never counted as present or absent.
        </p>
      </div>
      <nav aria-label="Attendance sections" className="flex flex-wrap gap-2">
        {can.has("school.attendance.reports.read") && <Link className={linkButton} href={`/${schoolId}/attendance/reports`}>Attendance reports</Link>}
        {can.has("school.attendance.configuration.manage") && <Link className={linkButton} href={`/${schoolId}/attendance/settings`}>Attendance settings</Link>}
      </nav>
      {structure?.status === "ok" && <OpenRegisterForm schoolId={schoolId} structure={structure.data} settings={settings.data} defaultYear={activeYear} today={today} />}

      <Section title="Registers" description={open > 0 ? `${open} of these still need to be completed or submitted.` : "Most recent first."}>
        <form method="get" aria-label="Filter registers" className="mb-3 flex items-end gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="reg-state" className="text-sm font-medium">Show</label>
            <select id="reg-state" name="state" defaultValue={state} className="h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm">
              <option value="">All registers</option><option value="open">Not yet submitted</option><option value="submitted">Submitted</option>
            </select>
          </div>
          <button type="submit" className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90">Show</button>
        </form>
        {registers.data.items.length === 0 ? <p className="text-sm text-foreground/70">No registers yet.</p> : (
          <table aria-label="Registers" className="w-full text-left text-sm">
            <thead><tr className="border-b border-foreground/15"><th className="py-2 font-medium">Date</th><th className="py-2 font-medium">Class</th><th className="py-2 font-medium">Session</th><th className="py-2 text-right font-medium">Marked</th><th className="py-2 text-right font-medium">Absent</th><th className="py-2 pl-4 font-medium">State</th></tr></thead>
            <tbody className="divide-y divide-foreground/10">
              {registers.data.items.map((r) => (
                <tr key={r.id}>
                  <td className="py-2"><Link className="underline" href={`/${schoolId}/attendance/registers/${r.id}`}>{dateOnly(r.date)}</Link></td>
                  <td className="py-2">{r.unit.name}</td>
                  <td className="py-2">{r.session ?? "Whole day"}</td>
                  <td className="py-2 text-right">{r.counts.marked} of {r.counts.eligible}</td>
                  <td className="py-2 text-right">{r.counts.absent}</td>
                  <td className="py-2 pl-4"><Badge tone={registerTone(r.state)}>{REGISTER_STATE[r.state]}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </div>
  );
}
