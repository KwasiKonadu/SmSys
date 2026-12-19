import { definePermissions } from '../permission-catalog.js';

/** Moving data in and out. None of these grants access to any kind of record: that stays with the module's own permission. */
export const DataPermissions = definePermissions({
  IMPORTS_READ: { key: 'school.imports.read', description: 'View the history and progress of imports' },
  IMPORTS_MANAGE: { key: 'school.imports.manage', description: 'Upload, map, validate and cancel imports' },
  IMPORTS_REVIEW: { key: 'school.imports.review', description: 'See the rows of an import and its error report' },
  IMPORTS_APPROVE: { key: 'school.imports.approve', description: 'Approve an import, which writes its records' },
  TEMPLATES_MANAGE: { key: 'school.imports.templates.manage', description: 'Save and remove column mapping templates' },
  EXPORTS_MANAGE: { key: 'school.exports.manage', description: 'Create exports and view export history' },
  EXPORTS_FULL: { key: 'school.exports.full', description: "Export all of the school's data as one package" },
  EXPORTS_DOWNLOAD: { key: 'school.exports.download', description: 'Download generated export files' },
});
