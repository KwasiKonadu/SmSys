import { definePermissions } from '../permission-catalog.js';

export const StaffPermissions = definePermissions({
  STAFF_READ: { key: 'school.staff.read', description: 'View the staff directory and staff profiles' },
  STAFF_MANAGE: { key: 'school.staff.manage', description: 'Create, edit, archive and change the status of staff records' },
  ACCOUNTS_MANAGE: {
    key: 'school.staff.accounts.manage',
    description: 'Link a staff record to, or unlink it from, a user account of the school',
  },
  DEPARTMENTS_MANAGE: {
    key: 'school.staff.departments.manage',
    description: 'Create and manage departments and designations, and who belongs to them',
  },
  DOCUMENTS_READ: { key: 'school.staff.documents.read', description: "View and download staff members' documents" },
  DOCUMENTS_MANAGE: { key: 'school.staff.documents.manage', description: "Upload, change and remove staff members' documents" },
  REPORTS_READ: { key: 'school.staff.reports.read', description: 'View staff reports and history, and export staff lists' },
  TEACHING_READ: { key: 'school.teaching.read', description: 'View who teaches which classes and subjects' },
  TEACHING_MANAGE: { key: 'school.teaching.manage', description: 'Assign teachers to classes and subject offerings, change and end assignments' },
});
