import { Breadcrumb } from "@/components/ui/breadcrumb";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { DepartmentsPanel, AccountPanel, PhotoPanel, StatusPanel } from "@/components/staff/staff-panels";
import { StaffDocumentsPanel } from "@/components/staff/staff-documents-panel";
import { StaffForm } from "@/components/staff/staff-form";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { dateOnly, describeStaffEvent, STAFF_STATUS, STAFF_TYPE, staffTone } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { ConfigurationEvent, StaffDepartments, StaffDocument, StaffProfile, TeachingAssignment } from "@/lib/types";
import { Moment } from "@/components/moment";

export const metadata = { title: "Staff member · School Management" };

export default function StaffProfilePage(props: PageProps<"/[schoolId]/staff/[staffId]">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} />
      </Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string; staffId: string }> }) {
  const { schoolId, staffId } = await params;
  const base = `/schools/${schoolId}`;
  const can = await schoolPermissions(schoolId);
  const [profile, groups, candidates, documents, assignments, history] = await Promise.all([
    serverGet<StaffProfile>(`${base}/staff/${staffId}`),
    serverGet<StaffDepartments>(`${base}/staff-departments`),
    can.has("school.staff.accounts.manage") ? serverGet<{ id: string; fullName: string; email: string }[]>(`${base}/staff/account-candidates`) : null,
    can.has("school.staff.documents.read") ? serverGet<StaffDocument[]>(`${base}/staff/${staffId}/documents`) : null,
    can.has("school.teaching.read") ? serverGet<TeachingAssignment[]>(`${base}/teaching-assignments?staffId=${staffId}&state=all`) : null,
    can.has("school.staff.reports.read") ? serverGet<{ events: ConfigurationEvent[] }>(`${base}/staff/history?staffId=${staffId}&limit=20`) : null,
  ]);
  if (profile.status === "unauthenticated") redirect("/login?reason=expired");
  if (profile.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s staff.</Alert>;
  if (profile.status !== "ok") notFound();
  const staff = profile.data;
  const manage = can.has("school.staff.manage");
  const groupData = groups.status === "ok" ? groups.data : { departments: [], designations: [] };

  return (
    <div className="flex flex-col gap-6">
      <Breadcrumb items={[{ label: "Staff", href: `${base}/staff` }, { label: staff.name }]} />
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="page-title">{staff.name}</h1>
        <Badge tone={staffTone(staff.status)}>{STAFF_STATUS[staff.status]}</Badge>
        <Badge>{STAFF_TYPE[staff.staffType]}</Badge>
      </div>
      <p className="-mt-3 text-sm text-muted-foreground">
        {[staff.staffNumber && `No. ${staff.staffNumber}`, staff.designation?.name, staff.dateJoined && `Joined ${dateOnly(staff.dateJoined)}`, staff.dateLeft && `Left ${dateOnly(staff.dateLeft)}`].filter(Boolean).join(" · ")}
      </p>

      <StaffForm schoolId={schoolId} staff={staff} designations={groupData.designations.filter((d) => d.status === "ACTIVE" || d.id === staff.designationId)} canManage={manage} />
      {manage && <StatusPanel schoolId={schoolId} staff={staff} />}
      <PhotoPanel schoolId={schoolId} staff={staff} canManage={manage} />
      <DepartmentsPanel schoolId={schoolId} staff={staff} departments={groupData.departments} canManage={can.has("school.staff.departments.manage")} />
      <AccountPanel schoolId={schoolId} staff={staff} candidates={candidates?.status === "ok" ? candidates.data : []} canManage={can.has("school.staff.accounts.manage")} />
      {documents?.status === "ok" && <StaffDocumentsPanel schoolId={schoolId} staffId={staffId} documents={documents.data} canManage={can.has("school.staff.documents.manage")} />}

      {assignments?.status === "ok" && (
        <Section title="Teaching" description="Classes and subjects this person teaches or has taught, by academic year.">
          {assignments.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">No teaching assignments.</p>
          ) : (
            <ul aria-label="Teaching assignments" className="divide-y divide-border text-sm">
              {assignments.data.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                  <span>
                    {a.kind === "subject" ? `${a.subject?.name} in ${a.unitName}` : `Class teacher of ${a.unitName}`}
                    <span className="text-muted-foreground"> · {a.academicYear} · from {dateOnly(a.startedOn)}{a.endedOn ? ` to ${dateOnly(a.endedOn)}` : ""}</span>
                  </span>
                  {!a.open && <Badge>Ended</Badge>}
                </li>
              ))}
            </ul>
          )}
          {can.has("school.teaching.manage") && (
            <p className="mt-3 text-sm"><Link className="link" href={`${base}/teaching`}>Manage teaching assignments</Link></p>
          )}
        </Section>
      )}

      {history?.status === "ok" && (
        <Section title="History" description="Changes made to this record, newest first.">
          {history.data.events.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing recorded.</p>
          ) : (
            <ol aria-label="History" className="flex flex-col divide-y divide-border">
              {history.data.events.map((e) => (
                <li key={e.id} className="py-2 text-sm first:pt-0 last:pb-0">
                  <p>{describeStaffEvent(e)}</p>
                  <p className="text-muted-foreground">{e.actor?.fullName ?? "The system"} · <Moment value={e.occurredAt} /></p>
                </li>
              ))}
            </ol>
          )}
        </Section>
      )}
    </div>
  );
}
