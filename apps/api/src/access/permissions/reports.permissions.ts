import { definePermissions } from '../permission-catalog.js';

/**
 * Reading a report needs the permission of the records it shows (`school.students.reports.read` and so on).
 * These two add what no module had: taking a report away as a file, and the school's operational reports.
 */
export const ReportPermissions = definePermissions({
  EXPORT: { key: 'school.reports.export', description: 'Export reports one may read' },
  OPERATIONAL_READ: { key: 'school.reports.operational.read', description: 'View school setup and academic-year reports' },
});
