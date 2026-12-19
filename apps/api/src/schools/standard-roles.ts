/**
 * The roles a school can give the people it invites. They are fixed: each is the least that job needs, and
 * the administrator role (every school permission) is the fourth, kept by SchoolRolesService.
 */
export const STANDARD_ROLES = {
  teacher: {
    name: 'Teacher',
    description: 'Takes attendance and enters scores for the classes and subjects assigned to them.',
    permissions: [
      'school.profile.read', 'school.academic.read',
      'school.attendance.read', 'school.attendance.registers.create', 'school.attendance.mark', 'school.attendance.submit',
      'school.exams.read', 'school.exams.scores.enter',
    ],
  },
  registrar: {
    name: 'Registrar',
    description: 'Looks after student records, guardians, enrolment and progression.',
    permissions: [
      'school.profile.read', 'school.settings.read', 'school.academic.read',
      'school.students.read', 'school.students.manage', 'school.students.guardians.read', 'school.students.guardians.manage',
      'school.students.documents.read', 'school.students.documents.manage', 'school.students.reports.read',
      'school.enrollments.read', 'school.enrollments.manage', 'school.progression.manage', 'school.reports.export',
    ],
  },
  bursar: {
    name: 'Bursar',
    description: 'Sets fees, records and reverses payments, and reads fee reports.',
    permissions: [
      'school.profile.read', 'school.settings.read', 'school.academic.read', 'school.students.read', 'school.enrollments.read',
      'school.fees.configurations.read', 'school.fees.configurations.manage', 'school.fees.assignments.read', 'school.fees.assignments.manage',
      'school.fees.payments.read', 'school.fees.payments.record', 'school.fees.payments.reverse', 'school.fees.receipts.read',
      'school.fees.reports.read', 'school.fees.export', 'school.fees.history.read', 'school.reports.export',
    ],
  },
} as const;

export type StandardRoleKey = keyof typeof STANDARD_ROLES;
export const ASSIGNABLE_ROLE_KEYS = ['school_admin', 'teacher', 'registrar', 'bursar'] as const;
export type AssignableRoleKey = (typeof ASSIGNABLE_ROLE_KEYS)[number];
