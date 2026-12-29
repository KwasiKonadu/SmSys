/**
 * The roles a school can give the people it invites. They are fixed: each is the least that job needs, and
 * the administrator role (every school permission) is kept apart, by SchoolRolesService.
 */
export const STANDARD_ROLES = {
  teacher: {
    name: 'Teacher',
    description: 'Takes attendance and enters scores for the classes and subjects assigned to them.',
    permissions: [
      'school.profile.read', 'school.academic.read',
      'school.attendance.read', 'school.attendance.registers.create', 'school.attendance.mark', 'school.attendance.submit',
      'school.exams.read', 'school.exams.scores.enter',
      'school.procurement.requests.create', 'school.procurement.requests.read_own', 'school.procurement.catalogue.read',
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
      'school.procurement.requests.create', 'school.procurement.requests.read_own', 'school.procurement.catalogue.read',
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
      'school.procurement.requests.create', 'school.procurement.requests.read_own', 'school.procurement.catalogue.read',
      'school.procurement.requests.read', 'school.procurement.catalogue.manage',
    ],
  },
  staff: {
    name: 'Staff',
    description: 'Raises procurement requests and follows their own.',
    permissions: [
      'school.profile.read',
      'school.procurement.requests.create', 'school.procurement.requests.read_own', 'school.procurement.catalogue.read',
    ],
  },
  approver: {
    name: 'Procurement approver',
    description: 'Reviews, approves and rejects procurement requests raised by others.',
    permissions: [
      'school.profile.read', 'school.procurement.catalogue.read',
      'school.procurement.requests.review', 'school.procurement.requests.approve', 'school.procurement.requests.reject',
    ],
  },
} as const;

export type StandardRoleKey = keyof typeof STANDARD_ROLES;
export const ASSIGNABLE_ROLE_KEYS = ['school_admin', 'teacher', 'registrar', 'bursar', 'staff', 'approver'] as const;
export type AssignableRoleKey = (typeof ASSIGNABLE_ROLE_KEYS)[number];
