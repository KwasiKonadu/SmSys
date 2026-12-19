import { DataPermissions as D } from '../../access/permissions/data.permissions.js';
import { NotificationPermissions as N } from '../../access/permissions/notifications.permissions.js';
import { ReportPermissions as R } from '../../access/permissions/reports.permissions.js';
import { between, eqId, sql, localDay } from '../sql.js';
import { col, type ReportDefinition } from '../types.js';

/** Setup status comes from the school module's checklist, so the engine registers it where that service is. */
export const OPERATION_REPORTS: ReportDefinition[] = [
  {
    key: 'academic-year-overview', name: 'Academic year overview', category: 'Operations', description: 'What each academic year holds: periods, enrolments, classes, registers and examinations.',
    permissions: [R.OPERATIONAL_READ], filters: ['academicYearId'], dateContext: 'By academic year.',
    columns: [col('academicYear', 'Academic year'), col('state', 'State', 'code'), col('startDate', 'Starts', 'date'), col('endDate', 'Ends', 'date'), col('periods', 'Periods', 'int'), col('enrollments', 'Enrolments', 'int'), col('classes', 'Classes with students', 'int'), col('registers', 'Attendance registers', 'int'), col('examinations', 'Examinations', 'int')],
    sort: { column: 'startDate', direction: 'desc' },
    query: (ctx, f) => sql`SELECT y.id AS _id, y.name AS "academicYear", y.status::text AS "state", y.start_date AS "startDate", y.end_date AS "endDate",
      (SELECT COUNT(*) FROM academic_periods p WHERE p.school_id = y.school_id AND p.academic_year_id = y.id)::int AS "periods",
      (SELECT COUNT(*) FROM enrollments e WHERE e.school_id = y.school_id AND e.academic_year_id = y.id)::int AS "enrollments",
      (SELECT COUNT(DISTINCT e.unit_id) FROM enrollments e WHERE e.school_id = y.school_id AND e.academic_year_id = y.id)::int AS "classes",
      (SELECT COUNT(*) FROM attendance_registers r WHERE r.school_id = y.school_id AND r.academic_year_id = y.id)::int AS "registers",
      (SELECT COUNT(*) FROM examinations x WHERE x.school_id = y.school_id AND x.academic_year_id = y.id)::int AS "examinations"
      FROM academic_years y WHERE y.school_id = ${ctx.schoolId}::uuid AND ${eqId(sql`y.id`, f.academicYearId)}`,
  },
  {
    key: 'import-history', name: 'Import history', category: 'Operations', description: 'Imports and what each one did.',
    permissions: [D.IMPORTS_READ], filters: ['from', 'to'], dateContext: 'From and to refer to the upload date.',
    columns: [col('uploadedAt', 'Uploaded', 'datetime'), col('type', 'Records', 'code'), col('fileName', 'File'), col('status', 'Status', 'code'), col('rows', 'Rows', 'int'), col('created', 'Created', 'int'), col('updated', 'Updated', 'int'), col('skipped', 'Skipped', 'int'), col('failed', 'Failed', 'int'), col('by', 'By')],
    sort: { column: 'uploadedAt', direction: 'desc' },
    query: (ctx, f) => sql`SELECT j.id AS _id, j.uploaded_at AS "uploadedAt", j.type::text AS "type", j.file_name AS "fileName", j.status::text AS "status", j.total_rows AS "rows", j.created_count AS "created", j.updated_count AS "updated", j.skipped_count AS "skipped", j.failed_count AS "failed", u.full_name AS "by"
      FROM import_jobs j JOIN users u ON u.id = j.uploaded_by_user_id WHERE j.school_id = ${ctx.schoolId}::uuid AND ${between(localDay(sql`j.uploaded_at`, ctx.timeZone), f.from, f.to)}`,
  },
  {
    key: 'export-history', name: 'Export history', category: 'Operations', description: 'Files that were generated, and whether they can still be downloaded.',
    permissions: [D.EXPORTS_MANAGE], filters: ['from', 'to'], dateContext: 'From and to refer to the request date.',
    columns: [col('requestedAt', 'Requested', 'datetime'), col('kind', 'Contents'), col('format', 'Format'), col('status', 'Status', 'code'), col('records', 'Records', 'int'), col('expiresAt', 'Expires', 'datetime'), col('downloads', 'Downloads', 'int'), col('by', 'By')],
    sort: { column: 'requestedAt', direction: 'desc' },
    query: (ctx, f) => sql`SELECT j.id AS _id, j.requested_at AS "requestedAt", j.kind AS "kind", j.format AS "format", CASE WHEN j.status = 'READY' AND j.expires_at < now() THEN 'EXPIRED' ELSE j.status::text END AS "status", j.record_count AS "records", j.expires_at AS "expiresAt", j.download_count AS "downloads", u.full_name AS "by"
      FROM export_jobs j JOIN users u ON u.id = j.requested_by_user_id WHERE j.school_id = ${ctx.schoolId}::uuid AND ${between(localDay(sql`j.requested_at`, ctx.timeZone), f.from, f.to)}`,
  },
  {
    key: 'notification-deliveries', name: 'Notification delivery summary', category: 'Operations', description: 'Messages by channel and delivery state. No contents or addresses.',
    permissions: [N.HISTORY_READ], filters: ['from', 'to'], dateContext: 'From and to refer to the day the message was made.',
    columns: [col('channel', 'Channel', 'code'), col('status', 'State', 'code'), col('deliveries', 'Messages', 'int')], sort: { column: 'channel', direction: 'asc' },
    query: (ctx, f) => sql`SELECT d.channel::text || d.status::text AS _id, d.channel::text AS "channel", d.status::text AS "status", COUNT(*)::int AS "deliveries" FROM notification_deliveries d
      WHERE d.school_id = ${ctx.schoolId}::uuid AND ${between(localDay(sql`d.created_at`, ctx.timeZone), f.from, f.to)} GROUP BY d.channel, d.status`,
  },
];
