import { definePermissions } from '../permission-catalog.js';

export const ProcurementPermissions = definePermissions({
  REQUESTS_CREATE: { key: 'school.procurement.requests.create', description: 'Raise procurement requests' },
  REQUESTS_READ_OWN: { key: 'school.procurement.requests.read_own', description: 'View your own procurement requests' },
  REQUESTS_READ: { key: 'school.procurement.requests.read', description: "View all of the school's procurement requests" },
  REQUESTS_REVIEW: { key: 'school.procurement.requests.review', description: 'View the procurement requests waiting for your decision' },
  REQUESTS_APPROVE: { key: 'school.procurement.requests.approve', description: 'View all procurement requests, and approve them at any approval level, other than your own' },
  REQUESTS_REJECT: { key: 'school.procurement.requests.reject', description: 'View all procurement requests, and reject them at any approval level, other than your own' },
  CATALOGUE_READ: { key: 'school.procurement.catalogue.read', description: 'View the procurement catalogue' },
  CATALOGUE_MANAGE: { key: 'school.procurement.catalogue.manage', description: 'Manage catalogue items and categories' },
  WORKFLOWS_MANAGE: { key: 'school.procurement.workflows.manage', description: 'Set up procurement approval levels' },
});
