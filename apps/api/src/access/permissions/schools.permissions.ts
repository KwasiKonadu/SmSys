import { definePermissions } from '../permission-catalog.js';

export const SchoolPermissions = definePermissions({
  PROFILE_READ: {
    key: 'school.profile.read',
    description: "View the school's status and setup progress",
  },
});
