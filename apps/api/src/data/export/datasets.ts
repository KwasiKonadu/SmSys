import { z } from 'zod';
import type { SchoolPermissionKey } from '../../access/permission-catalog.js';
import { AttendancePermissions as A } from '../../access/permissions/attendance.permissions.js';
import { ExamPermissions as E } from '../../access/permissions/exams.permissions.js';
import { FeePermissions as P } from '../../access/permissions/fees.permissions.js';
import { StaffPermissions as F } from '../../access/permissions/staff.permissions.js';
import { StudentPermissions as S } from '../../access/permissions/student.permissions.js';
import type { Prisma } from '../../generated/prisma/client.js';

const date = z.iso.date();
export const exportFilters = z
  .object({
    academicYearId: z.uuid().optional(),
    unitId: z.uuid().optional(),
    status: z.string().regex(/^[A-Z_]{2,30}$/).optional(),
    from: date.optional(),
    to: date.optional(),
  })
  .strict();
export type ExportFilters = z.infer<typeof exportFilters>;

type Tx = Prisma.TransactionClient;
export interface Page {
  rows: unknown[][];
  /** The last identifier read, to continue after. */
  last?: string;
}
export interface Dataset {
  key: string;
  label: string;
  permissions: SchoolPermissionKey[];
  filters: (keyof ExportFilters)[];
  columns: string[];
  /** A page of rows in identifier order, after `after`. */
  page(tx: Tx, schoolId: string, filters: ExportFilters, after: string | undefined, take: number): Promise<Page>;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const stamp = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const money = (d: { toFixed(n: number): string }) => d.toFixed(2);
const yes = (b: boolean) => (b ? 'yes' : 'no');
const extraText = (extra: unknown) => Object.entries((extra ?? {}) as Record<string, string>).map(([k, v]) => `${k}: ${v}`).join('; ');
const cursor = (after: string | undefined) => (after ? { id: { gt: after } } : {});
const range = (f: ExportFilters) => (f.from || f.to ? { ...(f.from && { gte: new Date(`${f.from}T00:00:00Z`) }), ...(f.to && { lte: new Date(`${f.to}T00:00:00Z`) }) } : undefined);
const page = <T extends { id: string }>(rows: T[], map: (row: T) => unknown[]): Page => ({ rows: rows.map(map), last: rows.at(-1)?.id });
const personName = { select: { firstName: true, otherNames: true, lastName: true } };
const studentRef = { select: { id: true, admissionNumber: true, person: personName } };
const full = (p: { firstName: string; otherNames: string | null; lastName: string }) => [p.firstName, p.otherNames, p.lastName].filter(Boolean).join(' ');

/** Column headings match the import fields where there is one, so an export can be read back. */
export const DATASETS: Dataset[] = [
  {
    key: 'students', label: 'Students', permissions: [S.STUDENTS_READ, S.REPORTS_READ], filters: ['status', 'academicYearId', 'unitId'],
    columns: ['Student ID', 'Admission number', 'First name', 'Other names', 'Last name', 'Preferred name', 'Gender', 'Date of birth', 'Email', 'Phone', 'Address', 'Town', 'Region', 'Nationality', 'Status', 'Registered on', 'Previous school', 'Previous school notes', 'Additional fields'],
    async page(tx, schoolId, f, after, take) {
      const placed = f.academicYearId || f.unitId ? { some: { ...(f.academicYearId && { academicYearId: f.academicYearId }), ...(f.unitId && { unitId: f.unitId }) } } : undefined;
      const rows = await tx.student.findMany({ where: { schoolId, ...cursor(after), ...(f.status && { status: f.status as 'ACTIVE' }), ...(placed && { enrollments: placed }) }, include: { person: true }, orderBy: { id: 'asc' }, take });
      return page(rows, (s) => [s.id, s.admissionNumber, s.person.firstName, s.person.otherNames, s.person.lastName, s.person.displayName, s.person.gender, iso(s.person.dateOfBirth), s.person.email, s.person.phone, s.person.addressLine, s.person.town, s.person.region, s.person.nationality, s.status, iso(s.registeredOn), s.previousSchool, s.previousSchoolNotes, extraText(s.extra)]);
    },
  },
  {
    key: 'guardians', label: 'Guardians and relationships', permissions: [S.GUARDIANS_READ, S.STUDENTS_READ, S.REPORTS_READ], filters: [],
    columns: ['Relationship ID', 'Person ID', 'Student admission number', 'Student name', 'First name', 'Other names', 'Last name', 'Email', 'Phone', 'Other phone', 'Occupation', 'Relationship', 'Relationship description', 'Primary contact', 'Emergency contact', 'Financial responsibility', 'Can collect student', 'Educational responsibility', 'Relationship start date', 'Relationship end date'],
    async page(tx, schoolId, _f, after, take) {
      const rows = await tx.studentGuardian.findMany({ where: { schoolId, ...cursor(after) }, include: { person: true, student: studentRef }, orderBy: { id: 'asc' }, take });
      return page(rows, (g) => [g.id, g.personId, g.student.admissionNumber, full(g.student.person), g.person.firstName, g.person.otherNames, g.person.lastName, g.person.email, g.person.phone, g.person.altPhone, g.person.occupation, g.relationshipType, g.relationshipLabel, yes(g.isPrimaryContact), yes(g.isEmergencyContact), yes(g.hasFinancialResponsibility), yes(g.canCollectStudent), yes(g.hasEducationalResponsibility), iso(g.startedOn), iso(g.endedOn)]);
    },
  },
  {
    key: 'staff', label: 'Staff', permissions: [F.STAFF_READ, F.REPORTS_READ], filters: ['status'],
    columns: ['Staff ID', 'Staff number', 'First name', 'Other names', 'Last name', 'Gender', 'Date of birth', 'Email', 'Phone', 'Address', 'Town', 'Region', 'Nationality', 'Emergency contact name', 'Emergency contact phone', 'Staff type', 'Designation', 'Departments', 'Date joined', 'Status', 'Date left', 'Additional fields'],
    async page(tx, schoolId, f, after, take) {
      const rows = await tx.staff.findMany({ where: { schoolId, ...cursor(after), ...(f.status && { status: f.status as 'ACTIVE' }) }, include: { departments: true }, orderBy: { id: 'asc' }, take });
      const designations = await tx.staffDesignation.findMany({ where: { schoolId } });
      const departments = await tx.staffDepartment.findMany({ where: { schoolId } });
      const named = new Map([...designations, ...departments].map((d) => [d.id, d.name]));
      return page(rows, (s) => [s.id, s.staffNumber, s.firstName, s.otherNames, s.lastName, s.gender, iso(s.dateOfBirth), s.email, s.phone, s.addressLine, s.town, s.region, s.nationality, s.emergencyContactName, s.emergencyContactPhone, s.staffType, s.designationId && named.get(s.designationId), s.departments.map((d) => named.get(d.departmentId)).join('; '), iso(s.dateJoined), s.status, iso(s.dateLeft), extraText(s.extra)]);
    },
  },
  {
    key: 'enrollments', label: 'Academic enrolment', permissions: [S.ENROLLMENTS_READ, S.REPORTS_READ], filters: ['academicYearId', 'unitId', 'status'],
    columns: ['Enrolment ID', 'Admission number', 'Student name', 'Academic year', 'Class', 'Status', 'Enrolled on', 'Ended on', 'Roll number'],
    async page(tx, schoolId, f, after, take) {
      const rows = await tx.enrollment.findMany({ where: { schoolId, ...cursor(after), academicYearId: f.academicYearId, unitId: f.unitId, ...(f.status && { status: f.status as 'ACTIVE' }) }, include: { student: studentRef, year: true, unit: true }, orderBy: { id: 'asc' }, take });
      return page(rows, (e) => [e.id, e.student.admissionNumber, full(e.student.person), e.year.name, e.unit.name, e.status, iso(e.enrolledOn), iso(e.endedOn), e.rollNumber]);
    },
  },
  {
    key: 'fee_assignments', label: 'Fees charged', permissions: [P.EXPORT, P.ASSIGNMENTS_READ], filters: ['academicYearId', 'unitId'],
    columns: ['Assignment ID', 'Admission number', 'Student name', 'Academic year', 'Class', 'Fee name', 'Amount', 'Currency', 'Date charged', 'Superseded at'],
    async page(tx, schoolId, f, after, take) {
      const rows = await tx.feeAssignment.findMany({ where: { schoolId, ...cursor(after), academicYearId: f.academicYearId, unitId: f.unitId }, orderBy: { id: 'asc' }, take });
      const students = new Map((await tx.student.findMany({ where: { schoolId, id: { in: rows.map((r) => r.studentId) } }, ...studentRef })).map((s) => [s.id, s]));
      return page(rows, (a) => [a.id, students.get(a.studentId)?.admissionNumber, full(students.get(a.studentId)!.person), a.academicYearName, a.unitName, a.description, money(a.amount), a.currency, iso(a.assignedOn), stamp(a.supersededAt)]);
    },
  },
  {
    key: 'fee_payments', label: 'Payment history', permissions: [P.EXPORT, P.PAYMENTS_READ], filters: ['academicYearId', 'unitId', 'from', 'to'],
    columns: ['Payment ID', 'Assignment ID', 'Admission number', 'Student name', 'Academic year', 'Class', 'Fee name', 'Amount', 'Currency', 'Payment date', 'Payment method', 'Payment reference', 'Paid by', 'Receipt number', 'Reversed at', 'Reversal reason', 'Recorded at', 'Replaces payment ID'],
    async page(tx, schoolId, f, after, take) {
      const rows = await tx.feePayment.findMany({
        where: { schoolId, ...cursor(after), paidOn: range(f), ...((f.academicYearId || f.unitId) && { assignment: { academicYearId: f.academicYearId, unitId: f.unitId } }) },
        include: { receipt: true, reversal: true, assignment: { include: { student: studentRef } } }, orderBy: { id: 'asc' }, take,
      });
      return page(rows, (p) => [p.id, p.assignmentId, p.assignment.student.admissionNumber, full(p.assignment.student.person), p.assignment.academicYearName, p.assignment.unitName, p.assignment.description, money(p.amount), p.currency, iso(p.paidOn), p.methodName, p.reference, p.payerName, p.receipt?.number, stamp(p.reversal?.reversedAt), p.reversal?.reason, stamp(p.recordedAt), p.replacesPaymentId]);
    },
  },
  {
    key: 'attendance', label: 'Attendance', permissions: [A.EXPORT, A.SCOPE_ALL], filters: ['academicYearId', 'unitId', 'from', 'to'],
    columns: ['Entry ID', 'Admission number', 'Student name', 'Academic year', 'Class', 'Date', 'Session', 'Attendance status', 'Counts as', 'Remark', 'Register state'],
    async page(tx, schoolId, f, after, take) {
      const rows = await tx.attendanceEntry.findMany({
        where: { schoolId, ...cursor(after), academicYearId: f.academicYearId, unitId: f.unitId, ...((f.from || f.to) && { register: { date: range(f) } }) },
        include: { register: { include: { academicYear: true, unit: true } }, enrollment: { include: { student: studentRef } } }, orderBy: { id: 'asc' }, take,
      });
      // An unmarked student stays unmarked: blank, never absent or present.
      return page(rows, (e) => [e.id, e.enrollment.student.admissionNumber, full(e.enrollment.student.person), e.register.academicYear.name, e.register.unit.name, iso(e.register.date), e.register.sessionName, e.statusName, e.countsAs, e.remark, e.register.status]);
    },
  },
  {
    key: 'exam_scores', label: 'Examination scores', permissions: [E.EXPORT, E.SCOPE_ALL], filters: ['academicYearId', 'unitId'],
    columns: ['Score ID', 'Admission number', 'Student name', 'Academic year', 'Examination', 'Subject', 'Component', 'Score', 'Absent or exempt', 'Maximum score', 'Weight'],
    async page(tx, schoolId, f, after, take) {
      const rows = await tx.examScore.findMany({
        where: { schoolId, ...cursor(after), academicYearId: f.academicYearId, unitId: f.unitId },
        include: { component: true, examination: true, enrollment: { include: { student: studentRef, year: true } } }, orderBy: { id: 'asc' }, take,
      });
      const subjects = new Map((await tx.subject.findMany({ where: { schoolId } })).map((s) => [s.id, s.name]));
      return page(rows, (r) => [r.id, r.enrollment.student.admissionNumber, full(r.enrollment.student.person), r.enrollment.year.name, r.examination.name, subjects.get(r.subjectId), r.component.name, r.score?.toFixed(2), r.state === 'ENTERED' ? null : r.state, r.component.maxScore.toFixed(2), r.component.weight.toFixed(2)]);
    },
  },
  {
    key: 'exam_results', label: 'Result history', permissions: [E.EXPORT, E.SCOPE_ALL], filters: ['academicYearId', 'unitId', 'status'],
    columns: ['Result ID', 'Admission number', 'Student name', 'Academic year', 'Examination', 'Subject', 'Total', 'Grade', 'Grade points', 'Grading system version', 'Status', 'Approved at', 'Finalized at', 'Corrections'],
    async page(tx, schoolId, f, after, take) {
      const rows = await tx.examResult.findMany({
        where: { schoolId, ...cursor(after), academicYearId: f.academicYearId, unitId: f.unitId, ...(f.status && { status: f.status as 'FINALIZED' }) },
        include: { examination: true, gradingVersion: true, enrollment: { include: { student: studentRef, year: true } } }, orderBy: { id: 'asc' }, take,
      });
      const subjects = new Map((await tx.subject.findMany({ where: { schoolId } })).map((s) => [s.id, s.name]));
      return page(rows, (r) => [r.id, r.enrollment.student.admissionNumber, full(r.enrollment.student.person), r.enrollment.year.name, r.examination.name, subjects.get(r.subjectId), r.total?.toFixed(2), r.gradeLabel, r.gradePoints?.toFixed(2), r.gradingVersion?.version, r.status, stamp(r.approvedAt), stamp(r.finalizedAt), r.correctionCount]);
    },
  },
];

export const datasetOf = (key: string) => DATASETS.find((d) => d.key === key);
