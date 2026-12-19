import { definePermissions } from '../permission-catalog.js';

export const AttendancePermissions = definePermissions({
  READ: { key: 'school.attendance.read', description: 'View attendance registers' },
  CONFIGURATION_MANAGE: { key: 'school.attendance.configuration.manage', description: 'Configure attendance modes, statuses, sessions and non-school days' },
  REGISTERS_CREATE: { key: 'school.attendance.registers.create', description: 'Open attendance registers' },
  MARK: { key: 'school.attendance.mark', description: 'Mark attendance in draft registers' },
  SUBMIT: { key: 'school.attendance.submit', description: 'Submit attendance registers' },
  CORRECT: { key: 'school.attendance.correct', description: 'Correct submitted attendance, with a reason' },
  REOPEN: { key: 'school.attendance.reopen', description: 'Reopen submitted registers, with a reason' },
  HISTORY_READ: { key: 'school.attendance.history.read', description: "View a student's attendance history" },
  REPORTS_READ: { key: 'school.attendance.reports.read', description: 'View attendance reports' },
  EXPORT: { key: 'school.attendance.export', description: 'Export attendance information' },
  SCOPE_ALL: { key: 'school.attendance.scope.all', description: 'Work with every class, not only the classes one teaches' },
});
