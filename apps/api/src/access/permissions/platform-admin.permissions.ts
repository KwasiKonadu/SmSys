import { definePermissions } from '../permission-catalog.js';

export const PlatformAdminPermissions = definePermissions({
  DASHBOARD_READ: {
    key: 'platform.dashboard.read',
    description: 'View platform statistics and operational summaries',
  },
  REGISTRATIONS_READ: {
    key: 'platform.registrations.read',
    description: 'View school registrations, their documents and history',
  },
  REGISTRATIONS_MANAGE: {
    key: 'platform.registrations.manage',
    description: 'Create and edit registrations and upload documents on behalf of a school',
  },
  REGISTRATIONS_REVIEW: {
    key: 'platform.registrations.review',
    description: 'Review registrations: verify identifiers and documents, return or reject',
  },
  REGISTRATIONS_APPROVE: {
    key: 'platform.registrations.approve',
    description: 'Approve registrations and appoint the primary school administrator',
  },
  SCHOOLS_MANAGE: {
    key: 'platform.schools.manage',
    description: 'Move approved schools through setup and operation, suspend and reactivate them',
  },
});
