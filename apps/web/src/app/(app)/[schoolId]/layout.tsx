import { SchoolAccountLinks } from "@/components/school/account-links";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { SchoolTime } from "@/components/moment";
import { SchoolNav } from "@/components/school/school-nav";
import { SchoolTabs } from "@/components/school/school-tabs";
import { ShellPortal } from "@/components/shell/slots";
import { Badge } from "@/components/ui/badge";
import { STAGES, stageTone } from "@/lib/labels";
import { getOverview, schoolPermissions } from "@/lib/school";

/** The frame of a school's own area: its name, status and the sections its user may open. */
export default function SchoolLayout({ children, params }: LayoutProps<"/[schoolId]">) {
  return (
    <Suspense fallback={<p className="page text-sm">Loading…</p>}>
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
  const allRequests = can.has("school.procurement.requests.read") || can.has("school.procurement.requests.approve") || can.has("school.procurement.requests.reject");
  // School-wide upkeep lives together: one sidebar entry, with each of these as a tab.
  const management = [
    { href: "/academic-years", label: "Academic years", show: can.has("school.academic.read") },
    { href: "/structure", label: "Structure", show: can.has("school.academic.read") },
    { href: "/subjects", label: "Subjects", show: can.has("school.academic.read") },
    { href: "/departments", label: "Departments", show: can.has("school.staff.read") },
    { href: "/members", label: "People & access", show: can.has("school.members.read") },
    { href: "/history", label: "History", show: can.has("school.history.read") },
  ].filter((tab) => tab.show);

  // Moving students up follows from their results, so progression sits with the examinations.
  const examinations = [
    { href: "/exams", label: "All examinations", show: can.has("school.exams.read") },
    { href: "/exams/grading", label: "Grades and exam types", show: can.has("school.exams.read") },
    { href: "/progression", label: "Progression", show: can.has("school.progression.manage") || can.has("school.enrollments.read") },
  ].filter((tab) => tab.show);

  // Every report is reached from here, whichever area it is about.
  const reporting = [
    { href: "/reporting", label: "All reports", show: reports || allRequests },
    { href: "/reports", label: "Staff", show: can.has("school.staff.reports.read") },
    { href: "/student-reports", label: "Students", show: can.has("school.students.reports.read") },
    { href: "/fees/reports", label: "Fees", show: can.has("school.fees.reports.read") },
    { href: "/attendance/reports", label: "Attendance", show: can.has("school.attendance.reports.read") },
    { href: "/exams/reports", label: "Examinations", show: can.has("school.exams.reports.read") },
  ].filter((tab) => tab.show);

  // Seeing every request comes with reading them all, or with approving or rejecting them; the waiting list is for deciders.
  const procurement = [
    { href: "/procurement/requests", label: "My requests", show: can.has("school.procurement.requests.read_own") },
    { href: "/procurement/approvals", label: "Approvals", show: can.has("school.procurement.requests.approve") || can.has("school.procurement.requests.reject") },
    { href: "/procurement/all", label: "All requests", show: allRequests },
    { href: "/procurement/dashboard", label: "Overview", show: allRequests || can.has("school.procurement.requests.read_own") },
    { href: "/procurement/catalogue", label: "Supply catalogue", show: can.has("school.procurement.catalogue.read") },
    { href: "/procurement/categories", label: "Categories", show: can.has("school.procurement.catalogue.read") },
    { href: "/procurement/approval-settings", label: "Approval settings", show: can.has("school.procurement.workflows.manage") },
  ].filter((tab) => tab.show);

  // In the order people use them, in groups that the sidebar draws a line between.
  const links = [
    [
      { href: "/dashboard", label: "Dashboard", icon: "dashboard" as const, show: reports },
    ],
    [
      { href: "/students", label: "Students", icon: "students" as const, show: can.has("school.students.read") },
      { href: "/attendance", label: "Attendance", icon: "attendance" as const, show: can.has("school.attendance.read") },
      { href: examinations[0]?.href ?? "", label: "Examinations", icon: "exams" as const, show: examinations.length > 0, covers: ["/exams", "/progression"] },
      { href: "/fees", label: "Fees", icon: "fees" as const, show: ["configurations.read", "assignments.read", "payments.read", "reports.read"].some((k) => can.has(`school.fees.${k}`)) },
    ],
    [
      { href: "/staff", label: "Staff", icon: "staff" as const, show: can.has("school.staff.read") },
      { href: "/teaching", label: "Teaching", icon: "teaching" as const, show: can.has("school.teaching.read") },
      { href: procurement[0]?.href ?? "/procurement", label: "Procurement", icon: "procurement" as const, show: procurement.length > 0, covers: ["/procurement"] },
      { href: management[0]?.href ?? "", label: "Management", icon: "management" as const, show: management.length > 0, covers: management.map((tab) => tab.href) },
    ],
    [
      { href: reporting[0]?.href ?? "", label: "Reports", icon: "reporting" as const, show: reporting.length > 0, covers: reporting.map((tab) => tab.href) },
    ],
    [
      { href: "/notifications", label: "Messaging", icon: "messaging" as const, show: can.has("school.notifications.read") },
      { href: "/data", label: "Import & export", icon: "data" as const, show: can.has("school.imports.read") || can.has("school.exports.manage") },
    ],
  ]
    .map((group) => group.filter((l) => l.show))
    .filter((group) => group.length > 0);

  // The sections within an area, shown as tabs in the top bar. An area's first tab is its own front page.
  const areas = [
    { path: "", label: "Report sections", tabs: reporting },
    { path: "", label: "Management sections", tabs: management },
    { path: "/fees", label: "Fee sections", tabs: [
      { href: "", label: "All fees", show: true },
      { href: "/payments", label: "Payments", show: can.has("school.fees.payments.read") },
    ] },
    { path: "/attendance", label: "Attendance sections", tabs: [
      { href: "", label: "Registers", show: true },
      { href: "/settings", label: "Attendance settings", show: can.has("school.attendance.configuration.manage") },
    ] },
    { path: "", label: "Examination sections", tabs: examinations },
    { path: "/teaching", label: "Teaching", tabs: [
      { href: "", label: "Classes", show: can.has("school.teaching.read") },
      { href: "/courses", label: "Courses", show: can.has("school.teaching.read") },
      { href: "/teachers", label: "Teachers", show: can.has("school.teaching.read") },
    ] },
    { path: "/procurement", label: "Procurement sections", tabs: procurement.map((tab) => ({ ...tab, href: tab.href.replace("/procurement", "") })) },
    { path: "/data", label: "Data", tabs: [
      { href: "", label: "Imports", show: can.has("school.imports.read") },
      { href: "/templates", label: "Mapping templates", show: can.has("school.imports.read") },
      { href: "/exports", label: "Exports", show: can.has("school.exports.manage") },
    ] },
  ];

  return (
    <>
      <ShellPortal to="title">
        <div
          className={`flex min-w-0 items-center gap-3 ${school.branding.primaryColor ? "border-l-4 pl-3" : ""}`}
          style={{ borderLeftColor: school.branding.primaryColor ?? undefined }}
        >
          {school.branding.logoVersion && (
            // eslint-disable-next-line @next/next/no-img-element -- served by the authenticated API, not a static asset
            <img
              src={`/api/schools/${schoolId}/logo?v=${school.branding.logoVersion}`}
              alt={`${school.branding.shortName ?? school.name} logo`}
              className="h-10 w-10 rounded object-contain"
            />
          )}
          <div className="min-w-0">
            <p className="truncate text-base font-semibold text-navy-900">{school.branding.shortName ?? school.name}</p>
            {school.branding.shortName && <p className="truncate text-xs text-muted-foreground">{school.name}</p>}
          </div>
          <Badge tone={stageTone(school.status)}>{STAGES[school.status]}</Badge>
        </div>
      </ShellPortal>
      <ShellPortal to="nav"><SchoolNav base={`/${schoolId}`} groups={links} /></ShellPortal>
      <ShellPortal to="account">
        <SchoolAccountLinks base={`/${schoolId}`} settings={can.has("school.settings.read")} />
      </ShellPortal>
      <SchoolTabs base={`/${schoolId}`} areas={areas} />
      <SchoolTime timeZone={school.timeZone}>{children}</SchoolTime>
    </>
  );
}
