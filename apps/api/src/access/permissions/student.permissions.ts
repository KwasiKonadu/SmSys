import { definePermissions } from '../permission-catalog.js';

export const StudentPermissions = definePermissions({
  STUDENTS_READ: { key: 'school.students.read', description: 'View the student directory and student profiles' },
  STUDENTS_MANAGE: { key: 'school.students.manage', description: 'Register, edit, archive and change the status of students' },
  GUARDIANS_READ: { key: 'school.students.guardians.read', description: "View students' guardians and their contact details" },
  GUARDIANS_MANAGE: { key: 'school.students.guardians.manage', description: "Add, change and end students' guardian relationships" },
  DOCUMENTS_READ: { key: 'school.students.documents.read', description: "View and download students' documents" },
  DOCUMENTS_MANAGE: { key: 'school.students.documents.manage', description: "Upload, change and remove students' documents" },
  REPORTS_READ: { key: 'school.students.reports.read', description: 'View student reports and history, and export student lists' },
  ENROLLMENTS_READ: { key: 'school.enrollments.read', description: 'View enrolments and their history' },
  ENROLLMENTS_MANAGE: { key: 'school.enrollments.manage', description: "Enrol students and change their class within an academic year" },
  PROGRESSION_MANAGE: { key: 'school.progression.manage', description: 'Promote, repeat, transfer, withdraw or graduate students in bulk' },
});
