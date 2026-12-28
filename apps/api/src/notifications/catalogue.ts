/** The messages the application sends. Who gets each, on what, and in what words is fixed here: there are no settings. */

export const CHANNELS = ['IN_APP', 'EMAIL', 'SMS', 'PUSH'] as const;
export type Channel = (typeof CHANNELS)[number];
export const CATEGORIES = ['students', 'fees', 'examinations', 'administration'] as const;
export type Category = (typeof CATEGORIES)[number];
/**
 * Who a message goes to. ENROLMENT_EMAIL is the address given for the student, else the primary guardian's.
 * SUBJECT_USER and ADMINISTRATORS belong to the notices every school gets.
 */
export const AUDIENCE_TYPES = ['PRIMARY_GUARDIAN', 'STUDENT', 'ENROLMENT_EMAIL', 'SUBJECT_USER', 'ADMINISTRATORS'] as const;
export type AudienceType = (typeof AUDIENCE_TYPES)[number];

export interface EventDefinition {
  label: string;
  category: Category;
  /** Who is told. */
  audiences: readonly AudienceType[];
  variables: readonly string[];
  /** Sent whatever a contact has chosen about school messages (account and school notices). */
  mandatory?: boolean;
  subject: string;
  body: string;
}

const COMMON = ['school_name', 'recipient_name'] as const;

const define = (d: EventDefinition): EventDefinition => ({ ...d, variables: [...COMMON, ...d.variables] });

export const EVENTS = {
  'student.enrolled': define({
    label: 'Student enrolled', category: 'students', audiences: ['ENROLMENT_EMAIL'], variables: ['student_name', 'class_name', 'academic_year'],
    subject: 'Enrolment at {{school_name}}', body: '{{student_name}} has been enrolled in {{class_name}} for {{academic_year}}.',
  }),
  'fee.payment_received': define({
    label: 'Fee payment received', category: 'fees', audiences: ['PRIMARY_GUARDIAN'], variables: ['student_name', 'amount', 'currency', 'receipt_number'],
    subject: 'Payment received by {{school_name}}', body: '{{school_name}} received {{currency}} {{amount}} for {{student_name}}. Receipt {{receipt_number}}.',
  }),
  'exam.results_finalized': define({
    label: 'Examination results finalized', category: 'examinations', audiences: ['PRIMARY_GUARDIAN', 'STUDENT'], variables: ['student_name', 'examination_name'],
    subject: 'Results from {{school_name}}', body: 'The results of {{student_name}} in {{examination_name}} are final. Contact the school to see them.',
  }),
  'student.suspended': define({
    label: 'Student suspended', category: 'students', audiences: ['PRIMARY_GUARDIAN', 'STUDENT'], variables: ['student_name', 'from_date', 'until', 'reason'],
    subject: 'Suspension from {{school_name}}', body: '{{student_name}} has been suspended from {{school_name}} from {{from_date}} {{until}}. Reason: {{reason}}. Contact the school for details.',
  }),
  'staff.account_linked': define({
    label: 'Staff record linked to an account', category: 'administration', audiences: ['SUBJECT_USER'], variables: [], mandatory: true,
    subject: 'Your account was linked at {{school_name}}', body: 'Your account has been linked to a staff record at {{school_name}}. If you did not expect this, contact the school.',
  }),
  'school.registration_approved': define({
    label: 'School registration approved', category: 'administration', audiences: ['SUBJECT_USER'], variables: [], mandatory: true,
    subject: '{{school_name}} has been approved', body: 'The registration of {{school_name}} has been approved.',
  }),
  'school.status_changed': define({
    label: 'School suspended or reactivated', category: 'administration', audiences: ['ADMINISTRATORS'], variables: ['school_status'], mandatory: true,
    subject: '{{school_name}}: status changed', body: 'The status of {{school_name}} is now {{school_status}}.',
  }),
} as const satisfies Record<string, EventDefinition>;

export type EventType = keyof typeof EVENTS;
export const EVENT_TYPES = Object.keys(EVENTS) as EventType[];
export const definitionOf = (type: string): EventDefinition | undefined => (EVENTS as Record<string, EventDefinition>)[type];
