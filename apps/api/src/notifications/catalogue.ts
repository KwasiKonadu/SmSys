/** The messages the application sends. Who gets each, on what, and in what words is fixed here: there are no settings. */

export const CHANNELS = ['IN_APP', 'EMAIL', 'SMS', 'PUSH'] as const;
export type Channel = (typeof CHANNELS)[number];
export const CATEGORIES = ['students', 'fees', 'examinations', 'administration'] as const;
export type Category = (typeof CATEGORIES)[number];
/**
 * Who a message goes to. ENROLMENT_EMAIL is the address given for the student, else the primary guardian's.
 * SUBJECT_USER and ADMINISTRATORS belong to the notices every school gets. PROCUREMENT_APPROVERS is whoever may
 * approve or reject a procurement request, other than the person who raised it. PROCUREMENT_INVOLVED is those who
 * were asked about a request or decided on it.
 */
export const AUDIENCE_TYPES = ['PRIMARY_GUARDIAN', 'STUDENT', 'ENROLMENT_EMAIL', 'SUBJECT_USER', 'ADMINISTRATORS', 'PROCUREMENT_APPROVERS', 'PROCUREMENT_INVOLVED'] as const;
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
  /** Said instead of the body where it may be seen on a locked screen: SMS and push. */
  brief?: string;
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
  'procurement.awaiting_approval': define({
    label: 'Procurement request awaiting approval', category: 'administration', audiences: ['PROCUREMENT_APPROVERS'], variables: ['reference', 'level_name', 'level', 'requester', 'items'],
    subject: '{{reference}} is waiting for approval', body: '{{requester}} has asked for {{items}}. Procurement request {{reference}} at {{school_name}} is waiting for approval at level {{level}}: {{level_name}}.',
    brief: 'Procurement request {{reference}} at {{school_name}} is waiting for approval.',
  }),
  'procurement.level_approved': define({
    label: 'Procurement request approved at a level', category: 'administration', audiences: ['SUBJECT_USER'], variables: ['reference', 'level_name', 'level', 'actor', 'items'],
    subject: '{{reference}} passed {{level_name}}', body: 'Your procurement request {{reference}} at {{school_name}} ({{items}}) was approved by {{actor}} at level {{level}}: {{level_name}}. It is waiting for the next approval.',
    brief: 'Your procurement request {{reference}} at {{school_name}} passed an approval level.',
  }),
  'procurement.approved': define({
    label: 'Procurement request approved', category: 'administration', audiences: ['SUBJECT_USER'], variables: ['reference', 'actor', 'items'],
    subject: '{{reference}} has been approved', body: 'Your procurement request {{reference}} at {{school_name}} ({{items}}) has been approved at every level. The last approval was by {{actor}}.',
    brief: 'Your procurement request {{reference}} at {{school_name}} has been approved.',
  }),
  'procurement.rejected': define({
    label: 'Procurement request rejected', category: 'administration', audiences: ['SUBJECT_USER'], variables: ['reference', 'level_name', 'actor', 'items', 'reason'],
    subject: '{{reference}} was rejected', body: 'Your procurement request {{reference}} at {{school_name}} ({{items}}) was rejected by {{actor}} at {{level_name}}. {{reason}}',
    brief: 'Your procurement request {{reference}} at {{school_name}} was rejected. Open the request to see why.',
  }),
  'procurement.cancelled': define({
    label: 'Procurement request cancelled', category: 'administration', audiences: ['PROCUREMENT_INVOLVED'], variables: ['reference', 'level_name', 'requester', 'items', 'reason'],
    subject: '{{reference}} was cancelled', body: '{{requester}} cancelled procurement request {{reference}} at {{school_name}} ({{items}}), which was waiting at {{level_name}}. {{reason}}',
    brief: 'Procurement request {{reference}} at {{school_name}} was cancelled.',
  }),
} as const satisfies Record<string, EventDefinition>;

export type EventType = keyof typeof EVENTS;
export const EVENT_TYPES = Object.keys(EVENTS) as EventType[];
export const definitionOf = (type: string): EventDefinition | undefined => (EVENTS as Record<string, EventDefinition>)[type];
