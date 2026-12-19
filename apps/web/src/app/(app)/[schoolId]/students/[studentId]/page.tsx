import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { StudentFeesPanel } from "@/components/fees/student-fees-panel";
import { EnrollmentPanel } from "@/components/students/enrollment-panel";
import { GuardiansPanel } from "@/components/students/guardians-panel";
import { StudentDocumentsPanel } from "@/components/students/student-documents-panel";
import { StudentForm } from "@/components/students/student-form";
import { StudentPhotoPanel, StudentStatusPanel } from "@/components/students/student-panels";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { dateOnly, describeStudentEvent, STUDENT_STATUS, studentTone } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { FeeAssignmentDetail, FeeConfiguration, PaymentMethod, StudentFees } from "@/lib/types";
import type { ConfigurationEvent, EnrollmentHistory, Structure, StudentDocument, StudentGuardian, StudentProfile } from "@/lib/types";
import { Moment } from "@/components/moment";

export const metadata = { title: "Student · School Management" };

export default function StudentProfilePage(props: PageProps<"/[schoolId]/students/[studentId]">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} />
      </Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string; studentId: string }> }) {
  const { schoolId, studentId } = await params;
  const base = `/schools/${schoolId}`;
  const can = await schoolPermissions(schoolId);
  const [profile, guardians, endedGuardians, documents, enrollments, structure, history, fees, methods, configs] = await Promise.all([
    serverGet<StudentProfile>(`${base}/students/${studentId}`),
    can.has("school.students.guardians.read") ? serverGet<StudentGuardian[]>(`${base}/students/${studentId}/guardians`) : null,
    can.has("school.students.guardians.read") ? serverGet<StudentGuardian[]>(`${base}/students/${studentId}/guardians?includeEnded=true`) : null,
    can.has("school.students.documents.read") ? serverGet<StudentDocument[]>(`${base}/students/${studentId}/documents`) : null,
    can.has("school.enrollments.read") ? serverGet<EnrollmentHistory>(`${base}/students/${studentId}/enrollments`) : null,
    can.has("school.enrollments.read") ? serverGet<Structure>(`${base}/structure`) : null,
    can.has("school.students.reports.read") ? serverGet<{ events: ConfigurationEvent[] }>(`${base}/students/history?studentId=${studentId}&limit=20`) : null,
    can.has("school.fees.assignments.read") ? serverGet<StudentFees>(`${base}/fees/students/${studentId}`) : null,
    can.has("school.fees.payments.record") ? serverGet<{ items: PaymentMethod[] }>(`${base}/fees/payment-methods`) : null,
    can.has("school.fees.assignments.manage") && can.has("school.fees.configurations.read") ? serverGet<{ items: FeeConfiguration[] }>(`${base}/fees/configurations`) : null,
  ]);
  // Payment lines need their own permission; without it the panel shows the fee and balance only.
  const detailIds = fees?.status === "ok" && can.has("school.fees.payments.read") ? fees.data.enrollments.flatMap((e) => (e.fee ? [e.fee.id] : [])) : [];
  const detailResults = await Promise.all(detailIds.map((id) => serverGet<FeeAssignmentDetail>(`${base}/fees/assignments/${id}`)));
  const details = Object.fromEntries(detailResults.flatMap((r) => (r.status === "ok" ? [[r.data.id, r.data] as const] : [])));
  if (profile.status === "unauthenticated") redirect("/login?reason=expired");
  if (profile.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s students.</Alert>;
  if (profile.status !== "ok") notFound();
  const student = profile.data;
  const manage = can.has("school.students.manage") && student.status !== "ARCHIVED";

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm"><Link className="underline" href={`${base}/students`}>← Students</Link></p>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{student.name}</h1>
        <Badge tone={studentTone(student.status)}>{STUDENT_STATUS[student.status]}</Badge>
      </div>
      <p className="-mt-3 text-sm text-foreground/70">
        {[
          student.admissionNumber && `No. ${student.admissionNumber}`,
          student.currentEnrollments.map((e) => `${e.unit.name} (${e.academicYear.name})`).join(", ") || "Not currently enrolled",
          student.registeredOn && `Registered ${dateOnly(student.registeredOn)}`,
        ].filter(Boolean).join(" · ")}
      </p>
      {student.status === "DRAFT" && <Alert tone="info">This is a draft. Add an admission number and make the student active to enrol them.</Alert>}

      {can.has("school.exams.history.read") && <p className="text-sm"><Link className="underline" href={`${base}/exams/students/${studentId}`}>View examination results</Link></p>}
      {can.has("school.attendance.history.read") && <p className="text-sm"><Link className="underline" href={`${base}/attendance/students/${studentId}`}>View attendance history</Link></p>}
      <StudentForm schoolId={schoolId} student={student} canManage={manage} />
      {can.has("school.students.manage") && <StudentStatusPanel schoolId={schoolId} student={student} />}
      <StudentPhotoPanel schoolId={schoolId} student={student} canManage={can.has("school.students.manage")} />
      {enrollments?.status === "ok" && structure?.status === "ok" && (
        <EnrollmentPanel schoolId={schoolId} studentId={studentId} studentStatus={student.status} history={enrollments.data} years={structure.data.years} units={structure.data.units} canManage={can.has("school.enrollments.manage")} />
      )}
      {guardians?.status === "ok" && (
        <GuardiansPanel schoolId={schoolId} studentId={studentId} guardians={guardians.data} ended={endedGuardians?.status === "ok" ? endedGuardians.data.filter((g) => g.endedOn) : []} canManage={can.has("school.students.guardians.manage") && student.status !== "ARCHIVED"} />
      )}
      {fees?.status === "ok" && (
        <StudentFeesPanel
          schoolId={schoolId} fees={fees.data} details={details} methods={methods?.status === "ok" ? methods.data.items : []} configurations={configs?.status === "ok" ? configs.data.items : []}
          access={{ assign: can.has("school.fees.assignments.manage"), payments: can.has("school.fees.payments.read"), record: can.has("school.fees.payments.record") && can.has("school.fees.payments.read"), reverse: can.has("school.fees.payments.reverse") && can.has("school.fees.payments.read"), receipts: can.has("school.fees.receipts.read") }}
        />
      )}
      {documents?.status === "ok" && <StudentDocumentsPanel schoolId={schoolId} studentId={studentId} documents={documents.data} canManage={can.has("school.students.documents.manage")} />}

      {history?.status === "ok" && (
        <Section title="History" description="Changes made to this student's record, newest first.">
          {history.data.events.length === 0 ? (
            <p className="text-sm text-foreground/70">Nothing recorded.</p>
          ) : (
            <ol aria-label="History" className="flex flex-col divide-y divide-foreground/10">
              {history.data.events.map((e) => (
                <li key={e.id} className="py-2 text-sm first:pt-0 last:pb-0">
                  <p>{describeStudentEvent(e)}</p>
                  <p className="text-foreground/70">{e.actor?.fullName ?? "The system"} · <Moment value={e.occurredAt} /></p>
                </li>
              ))}
            </ol>
          )}
        </Section>
      )}
    </div>
  );
}
