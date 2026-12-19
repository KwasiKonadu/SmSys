import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { SchoolTime } from "@/components/moment";
import { SchoolNav } from "@/components/school/school-nav";
import { Badge } from "@/components/ui/badge";
import { STAGES, stageTone } from "@/lib/labels";
import { getOverview, schoolPermissions } from "@/lib/school";

/** The frame of a school's own area: its name, status and the sections its user may open. */
export default function SchoolLayout({ children, params }: LayoutProps<"/[schoolId]">) {
  return (
    <Suspense fallback={<p className="p-8 text-sm">Loading…</p>}>
      <Frame params={params}>{children}</Frame>
    </Suspense>
  );
}

async function Frame({ params, children }: { params: Promise<{ schoolId: string }>; children: React.ReactNode }) {
  const { schoolId } = await params;
  const result = await getOverview(schoolId);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") notFound();
  const { data: school } = result;
  const can = await schoolPermissions(schoolId);

  const reports = [...can].some((k) => k.endsWith(".reports.read") || k === "school.reports.operational.read");
  const links = [
    { href: "", label: "Setup", show: true },
    { href: "/dashboard", label: "Dashboard", show: reports },
    { href: "/reporting", label: "Reporting", show: reports },
    { href: "/settings", label: "Settings", show: can.has("school.settings.read") },
    { href: "/academic-years", label: "Academic years", show: can.has("school.academic.read") },
    { href: "/structure", label: "Structure", show: can.has("school.academic.read") },
    { href: "/subjects", label: "Subjects", show: can.has("school.academic.read") },
    { href: "/students", label: "Students", show: can.has("school.students.read") },
    { href: "/progression", label: "Progression", show: can.has("school.progression.manage") || can.has("school.enrollments.read") },
    { href: "/student-reports", label: "Student reports", show: can.has("school.students.reports.read") },
    { href: "/fees", label: "Fees", show: ["configurations.read", "assignments.read", "payments.read", "reports.read"].some((k) => can.has(`school.fees.${k}`)) },
    { href: "/attendance", label: "Attendance", show: can.has("school.attendance.read") },
    { href: "/exams", label: "Examinations", show: can.has("school.exams.read") },
    { href: "/staff", label: "Staff", show: can.has("school.staff.read") },
    { href: "/departments", label: "Departments", show: can.has("school.staff.read") },
    { href: "/teaching", label: "Teaching", show: can.has("school.teaching.read") },
    { href: "/reports", label: "Staff reports", show: can.has("school.staff.reports.read") },
    { href: "/notifications", label: "Messaging", show: ["read", "history.read", "preferences.manage"].some((k) => can.has(`school.notifications.${k}`)) },
    { href: "/data", label: "Import & export", show: can.has("school.imports.read") || can.has("school.exports.manage") },
    { href: "/members", label: "People & access", show: can.has("school.members.read") },
    { href: "/history", label: "History", show: can.has("school.history.read") },
  ].filter((l) => l.show);

  return (
    <div className="flex flex-1 flex-col">
      <div
        className="flex flex-wrap items-center gap-4 border-t-4 px-6 py-4 print:hidden"
        style={{ borderTopColor: school.branding.primaryColor ?? "transparent" }}
      >
        {school.branding.logoVersion && (
          // eslint-disable-next-line @next/next/no-img-element -- served by the authenticated API, not a static asset
          <img
            src={`/api/schools/${schoolId}/logo?v=${school.branding.logoVersion}`}
            alt={`${school.branding.shortName ?? school.name} logo`}
            className="h-12 w-12 rounded object-contain"
          />
        )}
        <div>
          <p className="text-lg font-semibold">{school.branding.shortName ?? school.name}</p>
          {school.branding.shortName && <p className="text-sm text-foreground/70">{school.name}</p>}
        </div>
        <Badge tone={stageTone(school.status)}>{STAGES[school.status]}</Badge>
      </div>
      <div className="print:hidden"><SchoolNav base={`/${schoolId}`} links={links} /></div>
      <SchoolTime timeZone={school.timeZone}>{children}</SchoolTime>
    </div>
  );
}
