/** The events the application can announce. Nothing here decides whether an event happened: the owning module does. */

export const CHANNELS = ['IN_APP', 'EMAIL', 'SMS', 'PUSH'] as const;
export type Channel = (typeof CHANNELS)[number];
export const CATEGORIES = ['students', 'fees', 'attendance', 'examinations', 'administration'] as const;
export type Category = (typeof CATEGORIES)[number];
export const AUDIENCE_TYPES = ['GUARDIANS', 'STUDENT', 'CLASS_TEACHERS', 'ROLE', 'GROUP', 'USERS', 'SUBJECT_USER'] as const;
export type AudienceType = (typeof AUDIENCE_TYPES)[number];

export interface EventDefinition {
  label: string;
  category: Category;
  /** A member (not a guardian or student contact) must hold this to be told. */
  permission: string | null;
  audiences: readonly AudienceType[];
  variables: readonly string[];
  /** Always sent, regardless of school rules and personal preferences. */
  mandatory?: { channels: readonly Channel[]; audience: 'SUBJECT_USER' | 'ADMINISTRATORS' };
  subject: string;
  body: string;
}

const FAMILY = ['GUARDIANS', 'STUDENT'] as const;
const STAFF = ['CLASS_TEACHERS', 'ROLE', 'GROUP', 'USERS'] as const;
const COMMON = ['school_name', 'recipient_name'] as const;

const define = (d: EventDefinition): EventDefinition => ({ ...d, variables: [...COMMON, ...d.variables] });

export const EVENTS = {
  'student.enrolled': define({
    label: 'Student enrolled', category: 'students', permission: 'school.students.read', audiences: [...FAMILY, ...STAFF], variables: ['student_name', 'class_name', 'academic_year'],
    subject: 'Enrolment at {{school_name}}', body: '{{student_name}} has been enrolled in {{class_name}} for {{academic_year}}.',
  }),
  'student.progression_completed': define({
    label: 'Student progression completed', category: 'students', permission: 'school.students.read', audiences: FAMILY, variables: ['student_name', 'academic_year'],
    subject: 'Progression update from {{school_name}}', body: 'The progression of {{student_name}} from {{academic_year}} has been recorded. Contact the school for details.',
  }),
  'fee.assigned': define({
    label: 'Fee assigned', category: 'fees', permission: 'school.fees.assignments.read', audiences: [...FAMILY, 'ROLE', 'GROUP', 'USERS'], variables: ['student_name', 'fee_name', 'amount', 'currency'],
    subject: 'A fee from {{school_name}}', body: 'A fee of {{currency}} {{amount}} ({{fee_name}}) has been assigned to {{student_name}}.',
  }),
  'fee.payment_received': define({
    label: 'Fee payment received', category: 'fees', permission: 'school.fees.payments.read', audiences: [...FAMILY, 'ROLE', 'GROUP', 'USERS'], variables: ['student_name', 'amount', 'currency', 'receipt_number'],
    subject: 'Payment received by {{school_name}}', body: '{{school_name}} received {{currency}} {{amount}} for {{student_name}}. Receipt {{receipt_number}}.',
  }),
  'attendance.absent': define({
    label: 'Student marked absent', category: 'attendance', permission: 'school.attendance.read', audiences: [...FAMILY, ...STAFF], variables: ['student_name', 'class_name', 'date'],
    subject: 'Absence recorded', body: '{{student_name}} was recorded absent from {{class_name}} on {{date}}.',
  }),
  'attendance.corrected': define({
    label: 'Attendance corrected', category: 'attendance', permission: 'school.attendance.read', audiences: ['GUARDIANS', ...STAFF], variables: ['student_name', 'class_name', 'date'],
    subject: 'Attendance corrected', body: 'The attendance of {{student_name}} in {{class_name}} on {{date}} has been corrected.',
  }),
  'attendance.register_submitted': define({
    label: 'Attendance register submitted', category: 'attendance', permission: 'school.attendance.read', audiences: STAFF, variables: ['class_name', 'date'],
    subject: 'Register submitted', body: 'The attendance register of {{class_name}} for {{date}} has been submitted.',
  }),
  'exam.results_approved': define({
    label: 'Examination results approved', category: 'examinations', permission: 'school.exams.read', audiences: STAFF, variables: ['examination_name', 'subject_name', 'class_name'],
    subject: 'Results approved', body: '{{subject_name}} results for {{class_name}} in {{examination_name}} have been approved. They are not final yet.',
  }),
  'exam.results_finalized': define({
    label: 'Examination results finalized', category: 'examinations', permission: 'school.exams.read', audiences: FAMILY, variables: ['student_name', 'examination_name', 'subject_name'],
    subject: 'Results from {{school_name}}', body: 'The {{subject_name}} result of {{student_name}} in {{examination_name}} is final. Contact the school to see it.',
  }),
  'exam.result_corrected': define({
    label: 'Examination result corrected', category: 'examinations', permission: 'school.exams.read', audiences: [...FAMILY, ...STAFF], variables: ['student_name', 'examination_name', 'subject_name'],
    subject: 'A result has been corrected', body: 'The {{subject_name}} result of {{student_name}} in {{examination_name}} has been corrected. Contact the school for details.',
  }),
  'staff.account_linked': define({
    label: 'Staff record linked to an account', category: 'administration', permission: null, audiences: [], variables: [],
    mandatory: { channels: ['IN_APP', 'EMAIL'], audience: 'SUBJECT_USER' },
    subject: 'Your account was linked at {{school_name}}', body: 'Your account has been linked to a staff record at {{school_name}}. If you did not expect this, contact the school.',
  }),
  'school.registration_approved': define({
    label: 'School registration approved', category: 'administration', permission: null, audiences: [], variables: [],
    mandatory: { channels: ['IN_APP', 'EMAIL'], audience: 'SUBJECT_USER' },
    subject: '{{school_name}} has been approved', body: 'The registration of {{school_name}} has been approved.',
  }),
  'school.status_changed': define({
    label: 'School suspended or reactivated', category: 'administration', permission: null, audiences: [], variables: ['school_status'],
    mandatory: { channels: ['IN_APP', 'EMAIL'], audience: 'ADMINISTRATORS' },
    subject: '{{school_name}}: status changed', body: 'The status of {{school_name}} is now {{school_status}}.',
  }),
} as const satisfies Record<string, EventDefinition>;

export type EventType = keyof typeof EVENTS;
export const EVENT_TYPES = Object.keys(EVENTS) as EventType[];
export const definitionOf = (type: string): EventDefinition | undefined => (EVENTS as Record<string, EventDefinition>)[type];
