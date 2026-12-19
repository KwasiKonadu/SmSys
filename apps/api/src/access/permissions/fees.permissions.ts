import { definePermissions } from '../permission-catalog.js';

export const FeePermissions = definePermissions({
  CONFIGURATIONS_READ: { key: 'school.fees.configurations.read', description: 'View fee configurations and payment methods' },
  CONFIGURATIONS_MANAGE: { key: 'school.fees.configurations.manage', description: 'Create and change fee configurations and payment methods' },
  ASSIGNMENTS_READ: { key: 'school.fees.assignments.read', description: "View the fees assigned to students' enrolments" },
  ASSIGNMENTS_MANAGE: { key: 'school.fees.assignments.manage', description: 'Assign fees to enrolments, in bulk, and correct assignment errors' },
  PAYMENTS_READ: { key: 'school.fees.payments.read', description: 'View payments and balances' },
  PAYMENTS_RECORD: { key: 'school.fees.payments.record', description: 'Record payments against assigned fees' },
  PAYMENTS_REVERSE: { key: 'school.fees.payments.reverse', description: 'Reverse recorded payments' },
  RECEIPTS_READ: { key: 'school.fees.receipts.read', description: 'View and print receipts' },
  REPORTS_READ: { key: 'school.fees.reports.read', description: 'View fee reports and statements' },
  EXPORT: { key: 'school.fees.export', description: 'Export financial information' },
  HISTORY_READ: { key: 'school.fees.history.read', description: 'View the history of fee and payment changes' },
});
