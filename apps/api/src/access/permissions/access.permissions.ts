import { definePermissions } from '../permission-catalog.js';

export const AccessPermissions = definePermissions({
  PLATFORM_ROLES_READ: {
    key: 'platform.roles.read',
    description: 'View platform roles and their permissions',
  },
  SCHOOL_ROLES_READ: {
    key: 'school.roles.read',
    description: "View a school's roles and their permissions",
  },
  SCHOOL_MEMBERS_READ: {
    key: 'school.members.read',
    description: "View a school's members and their roles",
  },
  SCHOOL_MEMBERS_MANAGE: {
    key: 'school.members.manage',
    description: "Invite people to a school, set their roles and remove their access",
  },
});
