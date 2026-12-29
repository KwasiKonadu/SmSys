import { z } from 'zod';

const id = z.uuid().optional();
const date = z.iso.date().optional();
const oneOf = <T extends [string, ...string[]]>(...values: T) => z.enum(values).optional();

export const STUDENT_STATUSES = ['DRAFT', 'ACTIVE', 'INACTIVE', 'GRADUATED', 'WITHDRAWN', 'TRANSFERRED', 'ARCHIVED'] as const;
export const STAFF_STATUSES = ['ACTIVE', 'INACTIVE', 'LEFT', 'ARCHIVED'] as const;
export const ENROLLMENT_STATUSES = ['ACTIVE', 'PROMOTED', 'REPEATED', 'GRADUATED', 'WITHDRAWN', 'TRANSFERRED'] as const;
export const PAYMENT_STATUSES = ['UNPAID', 'PARTIALLY_PAID', 'PAID', 'REVERSED'] as const;
export const PAYMENT_STATES = ['all', 'valid', 'reversed'] as const;
export const RESULT_STATUSES = ['INCOMPLETE', 'CALCULATED', 'UNDER_REVIEW', 'APPROVED', 'FINALIZED'] as const;

export const REQUEST_STATUSES = ['DRAFT', 'SUBMITTED', 'BLOCKED', 'APPROVED', 'REJECTED', 'CANCELLED', 'EVER_SUBMITTED'] as const;
export const PRIORITIES = ['NORMAL', 'HIGH', 'URGENT'] as const;

export const reportFilters = z
  .object({
    academicYearId: id,
    academicPeriodId: id,
    unitId: id,
    subjectId: id,
    subjectCategoryId: id,
    departmentId: id,
    examinationId: id,
    sessionId: id,
    methodId: id,
    /** An identifier or an admission number. */
    student: z.string().trim().min(1).max(60).optional(),
    /** An identifier or a staff number. */
    staff: z.string().trim().min(1).max(60).optional(),
    studentStatus: oneOf(...STUDENT_STATUSES),
    staffStatus: oneOf(...STAFF_STATUSES),
    enrollmentStatus: oneOf(...ENROLLMENT_STATUSES),
    paymentStatus: oneOf(...PAYMENT_STATUSES),
    paymentState: oneOf(...PAYMENT_STATES),
    resultStatus: oneOf(...RESULT_STATUSES),
    /** The name of one of the school's attendance statuses. */
    attendanceStatus: z.string().trim().min(1).max(60).optional(),
    /** Part of a procurement reference, reason, item or requester's name. */
    search: z.string().trim().max(100).transform((v) => v || undefined).optional(),
    requestStatus: oneOf(...REQUEST_STATUSES),
    priority: oneOf(...PRIORITIES),
    procurementCategoryId: id,
    /** The staff record of whoever raised a request. */
    requesterId: id,
    approvalLevel: z.coerce.number().int().min(1).max(100).optional(),
    from: date,
    to: date,
    date,
    minAbsences: z.coerce.number().int().min(1).max(100).optional(),
    /** Which block of examinations to search, newest first. */
    examinationBatch: z.coerce.number().int().min(1).max(10_000).optional(),
  })
  .strict();
export type ReportFilters = z.infer<typeof reportFilters>;

export interface FilterInfo {
  key: keyof ReportFilters;
  label: string;
  type: 'choice' | 'date' | 'text' | 'number';
  options?: { value: string; label: string }[];
  required?: boolean;
}

export const FILTER_LABELS: Record<keyof ReportFilters, string> = {
  academicYearId: 'Academic year', academicPeriodId: 'Academic period', unitId: 'Class or unit', subjectId: 'Subject', subjectCategoryId: 'Subject category', departmentId: 'Department',
  examinationId: 'Examination', sessionId: 'Session', methodId: 'Payment method', student: 'Student (admission number)', staff: 'Staff (staff number)',
  studentStatus: 'Student status', staffStatus: 'Staff status', enrollmentStatus: 'Enrolment status', paymentStatus: 'Payment status', paymentState: 'Payments',
  resultStatus: 'Result status', attendanceStatus: 'Attendance status', from: 'From', to: 'To', date: 'Date', minAbsences: 'At least this many absences',
  examinationBatch: 'Examination batch (1 is the latest)',
  search: 'Search', requestStatus: 'Request status', priority: 'Priority', procurementCategoryId: 'Category', requesterId: 'Requester', approvalLevel: 'Level reached',
};

export const words = (v: string) => v.charAt(0).toUpperCase() + v.slice(1).toLowerCase().replace(/_/g, ' ');

export const ENUM_OPTIONS: Partial<Record<keyof ReportFilters, readonly string[]>> = {
  studentStatus: STUDENT_STATUSES, staffStatus: STAFF_STATUSES, enrollmentStatus: ENROLLMENT_STATUSES,
  paymentStatus: PAYMENT_STATUSES, paymentState: PAYMENT_STATES, resultStatus: RESULT_STATUSES, requestStatus: REQUEST_STATUSES, priority: PRIORITIES,
};

/** Where an option says more than its stored value does. */
export const OPTION_WORDS: Partial<Record<keyof ReportFilters, Record<string, string>>> = {
  requestStatus: { SUBMITTED: 'Awaiting approval', EVER_SUBMITTED: 'Submitted at any time' },
};
