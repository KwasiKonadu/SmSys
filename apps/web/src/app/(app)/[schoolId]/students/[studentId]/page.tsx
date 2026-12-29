import { Breadcrumb } from "@/components/ui/breadcrumb";
import { BookOpen, FileText, History, LayoutGrid, Mail, MapPin, NotebookText, Phone, School, Users } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { StudentFeesPanel } from "@/components/fees/student-fees-panel";
import { EnrollmentPanel } from "@/components/students/enrollment-panel";
import { GuardiansPanel } from "@/components/students/guardians-panel";
import { StudentDocumentsPanel } from "@/components/students/student-documents-panel";
import { EditStudent } from "@/components/students/edit-student";
import { StudentStatusPanel } from "@/components/students/student-panels";
import { SuspensionPanel } from "@/components/students/suspension-panel";
import { Stat, Stats } from "@/components/reporting/widgets";
import { Badge } from "@/components/ui/badge";
import { DetailRow } from "@/components/ui/detail-row";
import { ProfileTabs } from "@/components/ui/profile-tabs";
import { Alert, Section } from "@/components/ui/section";
import { dateOnly, describeStudentEvent, formatMoney, GENDERS, RELATIONSHIP_TYPE, STUDENT_STATUS, studentTone } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { FeeAssignmentDetail, FeeConfiguration, PaymentMethod, StudentFees } from "@/lib/types";
import type { ConfigurationEvent, EnrollmentHistory, Structure, StudentDocument, StudentGuardian, StudentProfile } from "@/lib/types";
import { Moment } from "@/components/moment";
import { StudentSubjectsPanel } from "@/components/students/student-subjects";
import type { ExamHistoryItem, StudentSubjects, Suspension } from "@/lib/types";

export const metadata = { title: "Student · School Management" };

export default function StudentProfilePage(props: PageProps<"/[schoolId]/students/[studentId]">) {
  return (
    <main className="page">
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
  const [profile, guardians, endedGuardians, documents, enrollments, structure, history, fees, methods, configs, subjects, results, suspensions] = await Promise.all([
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
    can.has("school.enrollments.read") ? serverGet<StudentSubjects>(`${base}/students/${studentId}/subjects`) : null,
    can.has("school.exams.history.read") ? serverGet<{ items: ExamHistoryItem[] }>(`${base}/exams/students/${studentId}`) : null,
    serverGet<{ items: Suspension[] }>(`${base}/students/${studentId}/suspensions`),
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

  const suspendedNow = suspensions.status === "ok" && suspensions.data.items.some((s) => s.state === "CURRENT");
  const icon = "h-4 w-4";
  const initials = student.name.split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase();
  const classes = student.currentEnrollments.map((e) => `${e.unit.name} (${e.academicYear.name})`).join(", ");
  const address = [student.addressLine, student.town, student.region].filter(Boolean).join(", ");
  const day = (value: string | null) => value && dateOnly(value);
  const contacts = [
    { icon: School, text: classes || "Not currently enrolled" },
    { icon: Phone, text: student.phone },
    { icon: Mail, text: student.email },
    { icon: MapPin, text: [student.town, student.region].filter(Boolean).join(", ") },
  ].filter((c) => c.text);

  const summary = (
    <>
      <div aria-hidden className="h-20 bg-linear-to-r from-[#4776e6] to-[#8e54e9]" />
      <div className="flex flex-col gap-3 px-4 pb-4 md:flex-row md:items-start md:gap-4 md:px-6">
        <span aria-hidden className="relative -mt-12 flex h-32 w-32 shrink-0 items-center justify-center overflow-hidden rounded-2xl border-4 border-white bg-navy-50 text-4xl font-semibold text-navy-800 shadow-sm">
          {student.photo ? (
            // eslint-disable-next-line @next/next/no-img-element -- served by the authenticated API
            <img src={`/api${base}/students/${studentId}/photo?v=${encodeURIComponent(student.photo.updatedAt)}`} alt="" className="h-full w-full object-cover" />
          ) : (
            initials
          )}
        </span>
        <div className="min-w-0 flex-1 md:pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="page-title">{student.name}</h1>
            <Badge tone={studentTone(student.status)}>{STUDENT_STATUS[student.status]}</Badge>
            {student.admissionNumber && <Badge>No. {student.admissionNumber}</Badge>}
            {suspendedNow && <Badge tone="bad">Suspended</Badge>}
          </div>
          <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            {contacts.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-1.5">
                <Icon aria-hidden className="h-3.5 w-3.5" />
                {text}
              </li>
            ))}
          </ul>
          <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {can.has("school.exams.history.read") && <Link className="link" href={`${base}/exams/students/${studentId}`}>View examination results</Link>}
            {can.has("school.attendance.history.read") && <Link className="link" href={`${base}/attendance/students/${studentId}`}>View attendance history</Link>}
          </div>
        </div>
        {manage && (
          <div className="md:pt-3">
            <EditStudent schoolId={schoolId} student={student} />
          </div>
        )}
      </div>
    </>
  );

  const current = guardians?.status === "ok" ? guardians.data : null;
  const overview = (
    <>
      <Stats>
        <Stat label="Enrolments" value={student.enrollmentCount} />
        <Stat label="Guardians" value={student.guardianCount} />
        <Stat label="Documents" value={student.documentCount} />
        {fees?.status === "ok" && fees.data.totals.length > 0 ? (
          fees.data.totals.map((t) => <Stat key={t.currency} label={`Fees owed (${t.currency})`} value={formatMoney(t.balance, t.currency)} />)
        ) : (
          <Stat label="Registered" value={day(student.registeredOn) ?? "—"} />
        )}
      </Stats>

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <div className="flex flex-col gap-4">
          <Section title="Student details">
            <dl>
              <DetailRow label="Full name">{[student.firstName, student.otherNames, student.lastName].filter(Boolean).join(" ")}</DetailRow>
              <DetailRow label="Preferred name">{student.displayName}</DetailRow>
              <DetailRow label="Gender">{student.gender && GENDERS[student.gender]}</DetailRow>
              <DetailRow label="Date of birth">{day(student.dateOfBirth)}</DetailRow>
              <DetailRow label="Nationality">{student.nationality}</DetailRow>
              <DetailRow label="Registration date">{day(student.registeredOn)}</DetailRow>
              {Object.entries(student.extra).map(([key, value]) => <DetailRow key={key} label={key}>{value}</DetailRow>)}
            </dl>
          </Section>
          {/* Kept by an archived record too, which is restored from here. */}
          {suspensions.status === "ok" && <SuspensionPanel schoolId={schoolId} studentId={studentId} items={suspensions.data.items} canManage={manage} />}
          {can.has("school.students.manage") && <StudentStatusPanel schoolId={schoolId} student={student} />}
        </div>

        <div className="flex flex-col gap-4">
          <Section title="Contact and address">
            <dl>
              <DetailRow label="Email">{student.email}</DetailRow>
              <DetailRow label="Phone">{[student.phone, student.altPhone].filter(Boolean).join(", ")}</DetailRow>
              <DetailRow label="Address">{address}</DetailRow>
              <DetailRow label="Postal address">{student.postalAddress}</DetailRow>
            </dl>
          </Section>

          {current && current.length > 0 && (
            <Section title="Family">
              <dl>
                {current.map((g) => (
                  <DetailRow key={g.id} label={g.relationshipLabel || RELATIONSHIP_TYPE[g.relationshipType]}>
                    {g.person.name}
                    {g.person.phone && <span className="block text-muted-foreground">{g.person.phone}</span>}
                  </DetailRow>
                ))}
              </dl>
            </Section>
          )}

          <Section title="Previous school">
            <dl>
              <DetailRow label="School">{student.previousSchool}</DetailRow>
              <DetailRow label="Notes">{student.previousSchoolNotes}</DetailRow>
              <DetailRow label="Transfer">{student.transferInfo}</DetailRow>
            </dl>
          </Section>
        </div>
      </div>
    </>
  );

  // Fees are charged by enrolment, so the two are read together.
  const enrolmentPanel = enrollments?.status === "ok" && structure?.status === "ok" && (
    <EnrollmentPanel schoolId={schoolId} studentId={studentId} studentStatus={student.status} history={enrollments.data} years={structure.data.years} units={structure.data.units} canManage={can.has("school.enrollments.manage")} />
  );
  const feesPanel = fees?.status === "ok" && (
    <StudentFeesPanel
      schoolId={schoolId} fees={fees.data} details={details} methods={methods?.status === "ok" ? methods.data.items : []} configurations={configs?.status === "ok" ? configs.data.items : []}
      access={{ assign: can.has("school.fees.assignments.manage"), payments: can.has("school.fees.payments.read"), record: can.has("school.fees.payments.record") && can.has("school.fees.payments.read"), reverse: can.has("school.fees.payments.reverse") && can.has("school.fees.payments.read"), receipts: can.has("school.fees.receipts.read") }}
    />
  );

  const tabs = [
    { key: "overview", label: "Overview", icon: <LayoutGrid aria-hidden className={icon} />, content: overview },
    (enrolmentPanel || feesPanel) && { key: "enrolment", label: "Enrolment", icon: <BookOpen aria-hidden className={icon} />, content: <>{enrolmentPanel}{feesPanel}</> },
    subjects?.status === "ok" && { key: "subjects", label: "Subjects", icon: <NotebookText aria-hidden className={icon} />, content: <StudentSubjectsPanel schoolId={schoolId} studentId={studentId} subjects={subjects.data} results={results?.status === "ok" ? results.data.items : null} canManage={can.has("school.enrollments.manage")} /> },
    guardians?.status === "ok" && {
      key: "guardians", label: "Guardians", icon: <Users aria-hidden className={icon} />,
      content: <GuardiansPanel schoolId={schoolId} studentId={studentId} guardians={guardians.data} ended={endedGuardians?.status === "ok" ? endedGuardians.data.filter((g) => g.endedOn) : []} canManage={can.has("school.students.guardians.manage") && student.status !== "ARCHIVED"} />,
    },
    documents?.status === "ok" && { key: "documents", label: "Documents", icon: <FileText aria-hidden className={icon} />, content: <StudentDocumentsPanel schoolId={schoolId} studentId={studentId} documents={documents.data} canManage={can.has("school.students.documents.manage")} /> },
    history?.status === "ok" && {
      key: "history", label: "History", icon: <History aria-hidden className={icon} />,
      content: (
        <Section title="History" description="Changes made to this student's record, newest first.">
          {history.data.events.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing recorded.</p>
          ) : (
            <ol aria-label="History" className="flex flex-col divide-y divide-border">
              {history.data.events.map((e) => (
                <li key={e.id} className="py-2 text-sm first:pt-0 last:pb-0">
                  <p>{describeStudentEvent(e)}</p>
                  <p className="text-muted-foreground">{e.actor?.fullName ?? "The system"} · <Moment value={e.occurredAt} /></p>
                </li>
              ))}
            </ol>
          )}
        </Section>
      ),
    },
  ].filter((tab) => !!tab);

  return (
    <div className="flex flex-col gap-4">
      <Breadcrumb items={[{ label: "Students", href: `${base}/students` }, { label: student.name }]} />
      {/* Keyed, so moving to another student starts on their overview. */}
      <ProfileTabs key={student.id} label="Student profile" summary={summary} notice={student.status === "DRAFT" && <Alert tone="info">This is a draft. Make the student active to enrol them.</Alert>} tabs={tabs} />
    </div>
  );
}
