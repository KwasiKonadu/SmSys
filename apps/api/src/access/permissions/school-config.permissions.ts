import { definePermissions } from '../permission-catalog.js';

export const SchoolConfigPermissions = definePermissions({
  SETTINGS_READ: {
    key: 'school.settings.read',
    description: "View the school's settings, branding and contact details",
  },
  SETTINGS_MANAGE: {
    key: 'school.settings.manage',
    description: "Change the school's settings, branding and contact details",
  },
  ACADEMIC_READ: {
    key: 'school.academic.read',
    description: 'View academic years, periods, the academic structure and subjects',
  },
  CALENDAR_MANAGE: {
    key: 'school.calendar.manage',
    description: 'Create and manage academic years and their periods',
  },
  STRUCTURE_MANAGE: {
    key: 'school.structure.manage',
    description: 'Define and change levels, grades, classes and other groupings',
  },
  SUBJECTS_MANAGE: {
    key: 'school.subjects.manage',
    description: 'Create and manage subjects, categories and where subjects are offered',
  },
  SETUP_COMPLETE: {
    key: 'school.setup.complete',
    description: 'Declare setup finished and make the school operational',
  },
  HISTORY_READ: {
    key: 'school.history.read',
    description: 'View who changed the school configuration, and when',
  },
});
