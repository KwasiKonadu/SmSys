import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, readdir, rm, stat, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { strToU8 } from 'fflate';
import type { SchoolPermissionKey } from '../../access/permission-catalog.js';
import { AuthorizationService } from '../../access/authorization.service.js';
import { DataPermissions as D } from '../../access/permissions/data.permissions.js';
import { NotificationPermissions as N } from '../../access/permissions/notifications.permissions.js';
import { SchoolConfigPermissions as C } from '../../access/permissions/school-config.permissions.js';
import { StaffPermissions as F } from '../../access/permissions/staff.permissions.js';
import { StudentPermissions as S } from '../../access/permissions/student.permissions.js';
import type { SchoolContext } from '../../access/school-context.js';
import { AuditService } from '../../audit/audit.service.js';
import type { Env } from '../../config/env.validation.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AuditEventType } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { conflict, invalid, notFound } from '../../school-config/config-support.js';
import { storageUnavailable } from '../../staff/staff-support.js';
import { DocumentStorage } from '../../storage/document-storage.js';
import { csvLine } from '../csv.js';
import { writeXlsxFile } from '../xlsx.js';
import { DATASETS, datasetOf, type Dataset, type ExportFilters } from './datasets.js';
import { PackageLimitError, PackageWriter, type PackageDocument, type PackageFile } from './package.js';

export const FULL_SCHOOL = 'FULL_SCHOOL';
const MAX_ATTEMPTS = 3;
const CONTENT_TYPES = { CSV: 'text/csv; charset=utf-8', XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ZIP: 'application/zip' } as const;

/** Every table of the full export, by module. Sessions, tokens, devices and delivery logs are not school records. */
const MODULES: Record<string, string[]> = {
  school: ['schools', 'school_profiles', 'school_roles', 'school_role_permissions', 'school_memberships', 'school_role_assignments', 'school_invitations', 'primary_admin_transfers', 'users'],
  academic: ['academic_years', 'academic_periods', 'structure_kinds', 'structure_units', 'structure_unit_links', 'subject_categories', 'subjects', 'subject_offerings'],
  staff: ['staff_designations', 'staff', 'staff_departments', 'staff_department_members', 'staff_documents', 'teaching_assignments'],
  students: ['people', 'students', 'student_guardians', 'student_suspensions', 'student_documents', 'enrollments', 'enrollment_electives', 'progression_batches', 'enrollment_transitions'],
  fees: ['fee_configurations', 'fee_configuration_units', 'fee_payment_methods', 'fee_assignments', 'fee_assignment_corrections', 'fee_payments', 'fee_payment_reversals', 'fee_receipts', 'fee_receipt_counters'],
  attendance: ['attendance_settings', 'attendance_statuses', 'attendance_sessions', 'attendance_closures', 'attendance_registers', 'attendance_entries', 'attendance_corrections', 'attendance_reopenings'],
  exams: ['assessment_categories', 'grading_systems', 'grading_versions', 'grade_bands', 'exam_types', 'exam_type_components', 'examinations', 'examination_units', 'examination_subjects', 'exam_components', 'exam_component_subjects', 'exam_scores', 'exam_results', 'exam_overall_results', 'exam_result_corrections'],
  communication: ['notification_contact_preferences', 'notification_contact_preference_changes', 'notification_events', 'notifications', 'notification_deliveries', 'notification_delivery_attempts'],
  procurement: ['procurement_categories', 'procurement_items', 'procurement_request_counters', 'procurement_workflow_versions', 'procurement_workflow_levels', 'procurement_requests', 'procurement_request_lines', 'procurement_decisions'],
  data: ['import_jobs', 'import_rows', 'import_events', 'import_mapping_templates', 'export_jobs'],
  audit: ['audit_events'],
};
/** Columns that point into private storage, are credentials, or are of no use outside this installation. */
const HIDDEN = ['storage_key', 'photo_storage_key', 'logo_storage_key', 'image_storage_key', 'token_hash', 'claim_token', 'lease_expires_at'];
/**
 * Columns left out of particular tables: what the platform wrote about the school, and source-file contents of
 * imports, which are removed after their retention period and must not live on in an export.
 */
const HIDDEN_IN: Record<string, string[]> = {
  schools: ['status_reason'],
  import_rows: ['cells', 'corrections', 'decision', 'messages'],
  audit_events: ['registration_id'],
};
/**
 * Which audit events are part of a school's own history. Only events naming the school are read at all; of those,
 * the platform's registration review and account security stay with the platform. A new event type must be placed
 * here before the code compiles.
 */
export const SCHOOL_AUDIT: Record<AuditEventType, boolean> = {
  LOGIN_SUCCEEDED: false, LOGIN_FAILED: false, LOGIN_ATTEMPTS_SUPPRESSED: false, LOGOUT: false, SESSIONS_REVOKED: false, ACCOUNT_STATUS_CHANGED: false,
  PASSWORD_RESET_REQUESTED: false, PASSWORD_RESET_COMPLETED: false, EMAIL_VERIFICATION_REQUESTED: false, EMAIL_VERIFIED: false, EMAIL_CHANGED: false, PLATFORM_ADMIN_BOOTSTRAPPED: false,
  ADMIN_TRANSFER_INITIATED: true, ADMIN_TRANSFER_ACCEPTED: true, ADMIN_TRANSFER_DECLINED: true, ADMIN_TRANSFER_CANCELLED: true, ADMIN_TRANSFER_EXPIRED: true, DOCUMENT_DOWNLOADED: true,
  REGISTRATION_CREATED: false, REGISTRATION_UPDATED: false, REGISTRATION_SUBMITTED: false, REGISTRATION_REVIEW_STARTED: false,
  REGISTRATION_IDENTIFIER_VERIFIED: false, REGISTRATION_RETURNED: false, REGISTRATION_APPROVED: false, REGISTRATION_REJECTED: false,
  DOCUMENT_UPLOADED: false, DOCUMENT_REVIEWED: false, DOCUMENT_REMOVED: false,
  ACCOUNT_CREATED: true, PRIMARY_ADMIN_APPOINTED: true, PRIMARY_ADMIN_ACCEPTED: true, SCHOOL_MEMBERSHIP_CHANGED: true, SCHOOL_STATUS_CHANGED: true, SCHOOL_PROFILE_UPDATED: true,
  ACADEMIC_YEAR_CHANGED: true, ACADEMIC_PERIOD_CHANGED: true, STRUCTURE_CHANGED: true, SUBJECT_CHANGED: true, STAFF_CHANGED: true,
  STAFF_DEPARTMENT_CHANGED: true, STAFF_DOCUMENT_CHANGED: true, TEACHING_ASSIGNMENT_CHANGED: true, STUDENT_CHANGED: true,
  STUDENT_GUARDIAN_CHANGED: true, STUDENT_DOCUMENT_CHANGED: true, STUDENT_ENROLLMENT_CHANGED: true, STUDENT_PROGRESSION: true,
  FEE_CONFIGURATION_CHANGED: true, FEE_ASSIGNMENT_CHANGED: true, FEE_PAYMENT_RECORDED: true, FEE_RECEIPT_ISSUED: true, FEE_PAYMENT_REVERSED: true, FEE_EXPORTED: true,
  ATTENDANCE_CONFIGURATION_CHANGED: true, ATTENDANCE_REGISTER_CREATED: true, ATTENDANCE_MARKED: true, ATTENDANCE_REGISTER_SUBMITTED: true,
  ATTENDANCE_CORRECTED: true, ATTENDANCE_REGISTER_REOPENED: true, ATTENDANCE_EXPORTED: true,
  EXAM_CONFIGURATION_CHANGED: true, GRADING_CONFIGURATION_CHANGED: true, EXAM_SCORES_ENTERED: true, EXAM_RESULTS_CALCULATED: true,
  EXAM_RESULTS_REVIEWED: true, EXAM_RESULTS_APPROVED: true, EXAM_RESULTS_FINALIZED: true, EXAM_RESULT_CORRECTED: true, EXAM_EXPORTED: true,
  NOTIFICATION_CONFIGURATION_CHANGED: true, NOTIFICATION_TEMPLATE_CHANGED: true, NOTIFICATION_RULE_CHANGED: true,
  NOTIFICATION_PREFERENCE_CHANGED: true, NOTIFICATION_DELIVERY_RETRIED: true, PUSH_SUBSCRIPTION_CHANGED: true,
  IMPORT_UPLOADED: true, IMPORT_MAPPING_CHANGED: true, IMPORT_VALIDATED: true, IMPORT_APPROVED: true, IMPORT_PROCESSED: true,
  IMPORT_CANCELLED: true, IMPORT_FILE_DOWNLOADED: true, IMPORT_TEMPLATE_CHANGED: true,
  PROCUREMENT_CATALOGUE_CHANGED: true, PROCUREMENT_WORKFLOW_CHANGED: true, PROCUREMENT_REQUEST_CHANGED: true,
  PROCUREMENT_REQUEST_SUBMITTED: true, PROCUREMENT_REQUEST_DECIDED: true,
  EXPORT_REQUESTED: true, EXPORT_GENERATED: true, EXPORT_DOWNLOADED: true, REPORT_VIEWED: true,
};
const NOT_INCLUDED = [
  'Passwords, sessions, invitation and unsubscribe tokens',
  'Push subscriptions (device credentials) and unsubscribe links',
  'Platform-owned records: registration applications, their documents and review history, platform roles, and audit events that are not the school’s own',
  'Source files of imports and their row contents',
  'Export files themselves',
];
/** The documents and photographs of the school: where their bytes are and what they belong to. */
const DOCUMENT_SOURCES = [
  { table: 'student_documents', kind: 'document', key: 'storage_key', sha: 'sha256', type: 'content_type', where: 'removed_at IS NULL' },
  { table: 'staff_documents', kind: 'document', key: 'storage_key', sha: 'sha256', type: 'content_type', where: 'removed_at IS NULL' },
  { table: 'students', kind: 'photo', key: 'photo_storage_key', sha: 'photo_sha256', type: 'photo_content_type', where: 'photo_storage_key IS NOT NULL' },
  { table: 'staff', kind: 'photo', key: 'photo_storage_key', sha: 'photo_sha256', type: 'photo_content_type', where: 'photo_storage_key IS NOT NULL' },
  { table: 'procurement_items', kind: 'photo', key: 'image_storage_key', sha: 'image_sha256', type: 'image_content_type', where: 'image_storage_key IS NOT NULL' },
  { table: 'school_profiles', kind: 'logo', key: 'logo_storage_key', sha: 'logo_sha256', type: 'logo_content_type', where: 'logo_storage_key IS NOT NULL' },
];

const TEMP_PREFIX = 'smsys-export-';
function* csvChunks(rows: unknown[][]) {
  // The leading mark lets spreadsheets read the file as UTF-8.
  yield '\uFEFF';
  for (let at = 0; at < rows.length; at += 1000) yield rows.slice(at, at + 1000).map(csvLine).join('');
}
const STALE_MS = 6 * 3_600_000;
const PAGE = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const keyOf = (job: { id: string; schoolId: string }) => `schools/${job.schoolId}/exports/${job.id}`;
async function hashFile(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

class Refused extends Error {}
type Tx = Prisma.TransactionClient;
type Job = Prisma.ExportJobGetPayload<object>;

/** Another module's files, made and served by this service: it says who may and what the rows are. */
export interface ExportSource {
  label(kind: string): string;
  /** The permissions the person lacks. */
  missing(school: SchoolContext, kind: string): Promise<SchoolPermissionKey[]>;
  /** Whether what was stored with the request is still within the person's reach. */
  mayRead(school: SchoolContext, kind: string, stored: unknown): Promise<boolean>;
  /** The filters to show in the history. */
  filtersOf(stored: unknown): unknown;
  /** Words for the file's name when it holds less than everything that matched. */
  fileNote?(tx: Prisma.TransactionClient, school: SchoolContext, kind: string, stored: unknown): Promise<string | null>;
  /** A header row, then the rows: at most `max` + 1 of them. */
  rows(tx: Prisma.TransactionClient, school: SchoolContext, kind: string, stored: unknown, max: number): Promise<unknown[][]>;
}

@Injectable()
export class ExportService {
  private readonly sources = new Map<string, ExportSource>();

  registerSource(prefix: string, source: ExportSource) {
    this.sources.set(prefix, source);
  }

  private sourceOf(kind: string) {
    return [...this.sources].find(([prefix]) => kind.startsWith(prefix))?.[1];
  }

  /** Queues a file of another module's source; that module has checked the request. */
  async queue(school: SchoolContext, kind: string, format: 'CSV' | 'XLSX', stored: Prisma.InputJsonObject, audited: Prisma.InputJsonObject) {
    const job = await this.prisma.$transaction(async (tx) => {
      const row = await tx.exportJob.create({ data: { schoolId: school.schoolId, kind, format, filters: stored, requestedByUserId: school.userId } });
      await this.audit.record({ type: 'EXPORT_REQUESTED', schoolId: school.schoolId, actorUserId: school.userId, metadata: { exportId: row.id, kind, format, ...audited } }, tx);
      return row;
    });
    return this.get(school.schoolId, job.id);
  }

  private readonly logger = new Logger('Exports');

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: DocumentStorage,
    private readonly audit: AuditService,
    private readonly authorization: AuthorizationService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private permissionsFor(kind: string): SchoolPermissionKey[] {
    if (kind !== FULL_SCHOOL) return datasetOf(kind)!.permissions;
    // Everything in it, one module at a time, and the documents.
    return [...new Set([D.EXPORTS_FULL, S.DOCUMENTS_READ, F.DOCUMENTS_READ, C.HISTORY_READ, N.HISTORY_READ, D.IMPORTS_READ, ...DATASETS.flatMap((d) => d.permissions)])];
  }

  private async missing(school: SchoolContext, kind: string) {
    const source = this.sourceOf(kind);
    if (source) return source.missing(school, kind);
    const held = (await this.authorization.getSchoolPermissions(school)) as Set<string>;
    return this.permissionsFor(kind).filter((p) => !held.has(p));
  }

  private async assertAllowed(school: SchoolContext, kind: string) {
    const missing = await this.missing(school, kind);
    if (missing.length) throw new ForbiddenException(`This export also needs the permission(s): ${missing.join(', ')}`);
  }

  async kinds(school: SchoolContext) {
    const items = await Promise.all(
      DATASETS.map(async (d) => ({ key: d.key, label: d.label, filters: d.filters, allowed: (await this.missing(school, d.key)).length === 0 })),
    );
    return { items, full: { allowed: (await this.missing(school, FULL_SCHOOL)).length === 0 } };
  }

  /** A filtered export of one kind of record, or (`full`) everything as a migration package. */
  async request(school: SchoolContext, input: { kind: string; format: 'CSV' | 'XLSX' | 'ZIP'; filters: ExportFilters }) {
    const full = input.kind === FULL_SCHOOL;
    const dataset = datasetOf(input.kind);
    if (!full && !dataset) throw invalid('kind', 'Unknown export');
    if (full !== (input.format === 'ZIP')) throw invalid('format', full ? 'The full export is a ZIP package' : 'Choose CSV or XLSX');
    const unsupported = Object.keys(input.filters).filter((k) => full || !dataset!.filters.includes(k as keyof ExportFilters));
    if (unsupported.length) throw invalid('filters', `This export cannot be filtered by ${unsupported.join(', ')}`);
    await this.assertAllowed(school, input.kind);
    const job = await this.prisma.$transaction(async (tx) => {
      const row = await tx.exportJob.create({ data: { schoolId: school.schoolId, kind: input.kind, format: input.format, filters: input.filters, requestedByUserId: school.userId } });
      await this.audit.record({ type: 'EXPORT_REQUESTED', schoolId: school.schoolId, actorUserId: school.userId, metadata: { exportId: row.id, kind: row.kind, format: row.format, filters: input.filters, full } }, tx);
      return row;
    });
    return this.get(school.schoolId, job.id);
  }

  async list(schoolId: string, q: { page: number; pageSize: number }, only: Prisma.ExportJobWhereInput = {}) {
    const [rows, total] = await Promise.all([
      this.prisma.exportJob.findMany({ where: { ...only, schoolId }, orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.exportJob.count({ where: { ...only, schoolId } }),
    ]);
    const users = new Map((await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.requestedByUserId) } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
    return { items: rows.map((r) => this.present(r, users.get(r.requestedByUserId) ?? null)), total, page: q.page, pageSize: q.pageSize };
  }

  async get(schoolId: string, id: string) {
    const job = await this.prisma.exportJob.findFirst({ where: { id, schoolId } });
    if (!job) throw notFound('Export');
    const user = await this.prisma.user.findUnique({ where: { id: job.requestedByUserId }, select: { fullName: true } });
    return this.present(job, user?.fullName ?? null);
  }

  private present(job: Job, requestedBy: string | null) {
    const expired = job.status === 'READY' && job.expiresAt! < new Date();
    return {
      id: job.id, kind: job.kind, label: job.kind === FULL_SCHOOL ? 'Full school export' : (this.sourceOf(job.kind)?.label(job.kind) ?? datasetOf(job.kind)?.label ?? job.kind), format: job.format,
      filters: this.sourceOf(job.kind)?.filtersOf(job.filters) ?? job.filters, status: expired ? 'EXPIRED' : job.status, fileName: job.fileName, sizeBytes: job.sizeBytes, sha256: job.sha256, records: job.recordCount,
      error: job.error, requestedBy, requestedAt: job.requestedAt.toISOString(), completedAt: job.completedAt?.toISOString() ?? null,
      expiresAt: job.expiresAt?.toISOString() ?? null, downloads: job.downloadCount,
    };
  }

  /**
   * The file itself, after checking again that this person may see what is in it. It is brought to a local file
   * and checked there, then streamed, so it is never whole in memory.
   */
  async download(school: SchoolContext, id: string) {
    const job = await this.prisma.exportJob.findFirst({ where: { id, schoolId: school.schoolId } });
    if (!job) throw notFound('Export');
    await this.assertAllowed(school, job.kind);
    if (this.sourceOf(job.kind) && !(await this.sourceOf(job.kind)!.mayRead(school, job.kind, job.filters))) {
      throw new ForbiddenException('What you may see has changed since this file was made. Create it again.');
    }
    if (job.status !== 'READY' || job.expiresAt! < new Date()) throw conflict('EXPORT_NOT_AVAILABLE', 'This file is not available: it is not ready, or it has expired');
    const dir = await mkdtemp(join(tmpdir(), TEMP_PREFIX));
    let handle: FileHandle | undefined;
    try {
      const path = join(dir, 'download');
      try {
        await this.storage.getToFile(job.storageKey!, path);
      } catch (error) {
        this.logger.error(`Reading an export failed: ${(error as Error).message}`);
        throw storageUnavailable();
      }
      if ((await hashFile(path)) !== job.sha256) throw conflict('EXPORT_CORRUPT', 'The stored file failed an integrity check and was not served.');
      await this.prisma.$transaction(async (tx) => {
        await tx.exportJob.update({ where: { id }, data: { downloadCount: { increment: 1 } } });
        await this.audit.record({ type: 'EXPORT_DOWNLOADED', schoolId: school.schoolId, actorUserId: school.userId, metadata: { exportId: id, kind: job.kind } }, tx);
      });
      handle = await open(path);
      return { handle, size: job.sizeBytes!, fileName: job.fileName!, contentType: CONTENT_TYPES[job.format as keyof typeof CONTENT_TYPES] };
    } finally {
      // The open handle keeps the bytes readable; nothing is left on disk whatever happens next.
      await rm(dir, { recursive: true, force: true });
    }
  }

  // --- Generating ---

  /** Builds one waiting export. False when none is waiting. */
  async next(): Promise<boolean> {
    const waiting = await this.prisma.exportJob.findFirst({ where: { status: 'QUEUED' }, orderBy: { requestedAt: 'asc' }, select: { id: true } });
    if (!waiting) return false;
    try {
      await this.generate(waiting.id);
    } catch (error) {
      const refused = error instanceof Refused;
      if (!refused) this.logger.error(`Export ${waiting.id} failed (${(error as Error).name}: ${(error as Error).message.slice(0, 500)})`);
      const [after] = await this.prisma.$queryRaw<{ id: string; schoolId: string; status: string }[]>`
        UPDATE export_jobs SET attempts = attempts + 1,
          status = CASE WHEN ${refused} OR attempts + 1 >= ${MAX_ATTEMPTS} THEN 'FAILED'::export_status ELSE status END,
          error = ${refused ? (error as Error).message : 'The export could not be generated'}
        WHERE id = ${waiting.id}::uuid AND status = 'QUEUED'
        RETURNING id, school_id AS "schoolId", status::text AS status`;
      if (after?.status === 'FAILED') await this.discard(after);
    }
    return true;
  }

  private async generate(id: string) {
    const dir = await mkdtemp(join(tmpdir(), TEMP_PREFIX));
    try {
      // One transaction with one view of the data, so related files agree with each other.
      await this.prisma.$transaction(
        async (tx) => {
          const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM export_jobs WHERE id = ${id}::uuid AND status = 'QUEUED' FOR UPDATE SKIP LOCKED`;
          if (!locked) return;
          const job = await tx.exportJob.findUniqueOrThrow({ where: { id } });
          const school = await this.authorization.resolveSchoolContext(job.requestedByUserId, job.schoolId);
          if (!school || school.schoolStatus === 'SUSPENDED' || (await this.missing(school, job.kind)).length) {
            throw new Refused('The person who asked for this may no longer export it');
          }
          const full = job.kind === FULL_SCHOOL;
          const path = join(dir, 'export');
          const source = this.sourceOf(job.kind);
          if (source && !(await source.mayRead(school, job.kind, job.filters))) throw new Refused('What the person may see changed before the file was made');
          const records = full
            ? await this.fullPackage(tx, job, path)
            : await this.write(job, path, source ? await source.rows(tx, school, job.kind, job.filters, this.config.get('EXPORT_MAX_ROWS', { infer: true })) : await this.datasetRows(tx, job, datasetOf(job.kind)!));
          const note = (await source?.fileNote?.(tx, school, job.kind, job.filters)) ?? null;
          const size = (await stat(path)).size;
          const max = this.config.get('EXPORT_MAX_BYTES', { infer: true });
          if (size > max) throw new Refused(`The file would be larger than ${Math.round(max / 1024 / 1024)} MiB. Narrow the filters.`);
          const digest = await hashFile(path);
          await this.storage.putFile(keyOf(job), path, { contentType: CONTENT_TYPES[job.format as keyof typeof CONTENT_TYPES] });
          const now = new Date();
          const hours = this.config.get('EXPORT_RETENTION_HOURS', { infer: true });
          await tx.exportJob.update({
            where: { id },
            data: {
              status: 'READY', storageKey: keyOf(job), sizeBytes: size, sha256: digest, recordCount: records, completedAt: now,
              expiresAt: new Date(now.getTime() + hours * 3_600_000), error: null,
              fileName: `${full ? 'school-export' : job.kind.replace(':', '-')}${note ? `-${note}` : ''}-${now.toISOString().slice(0, 10)}.${job.format.toLowerCase()}`,
            },
          });
          await this.audit.record({ type: 'EXPORT_GENERATED', schoolId: job.schoolId, actorUserId: job.requestedByUserId, metadata: { exportId: id, kind: job.kind, records, full } }, tx);
        },
        { isolationLevel: 'RepeatableRead', timeout: 600_000 },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** A failed export is never retried, so whatever it managed to store goes. If it cannot, `purge` tries again. */
  private async discard(job: { id: string; schoolId: string }) {
    try {
      await this.storage.delete(keyOf(job));
    } catch {
      this.logger.warn(`Could not remove the file of failed export ${job.id}; it will be tried again`);
      await this.prisma.exportJob.update({ where: { id: job.id }, data: { storageKey: keyOf(job) } });
    }
  }

  private async datasetRows(tx: Tx, job: Job, dataset: Dataset) {
    const max = this.config.get('EXPORT_MAX_ROWS', { infer: true });
    const rows: unknown[][] = [dataset.columns];
    let after: string | undefined;
    for (;;) {
      const page = await dataset.page(tx, job.schoolId, job.filters as ExportFilters, after, 1000);
      for (const row of page.rows) rows.push(row);
      if (rows.length - 1 > max) throw new Refused(`There are more than ${max} rows. Narrow the filters.`);
      if (page.rows.length < 1000) break;
      after = page.last;
    }
    return rows;
  }

  private async write(job: Job, path: string, rows: unknown[][]) {
    const max = this.config.get('EXPORT_MAX_ROWS', { infer: true });
    if (rows.length - 1 > max) throw new Refused(`There are more than ${max} rows. Narrow the filters.`);
    if (job.format === 'XLSX') writeXlsxFile(path, rows);
    else await writeFile(path, csvChunks(rows), { flag: 'wx', mode: 0o600 });
    return rows.length - 1;
  }

  /**
   * The whole school, written to `path` as it is read: rows come from database cursors a page at a time and
   * documents from storage one at a time, so memory does not grow with the size of the school.
   */
  private async fullPackage(tx: Tx, job: Job, path: string) {
    const schoolId = job.schoolId;
    // Cursor declarations take no parameters, so the identifier is checked and written in.
    if (!UUID.test(schoolId)) throw new Error('Not a school identifier');
    const rowsPerTable = this.config.get('EXPORT_PACKAGE_MAX_ROWS', { infer: true });
    const writer = new PackageWriter(path, this.config.get('EXPORT_MAX_BYTES', { infer: true }));
    try {
      const files: PackageFile[] = [];
      const recordCounts: Record<string, number> = {};
      const moduleOf = new Map(Object.entries(MODULES).flatMap(([module, tables]) => tables.map((t) => [t, module])));
      const pathOf = (table: string) => `data/${moduleOf.get(table)!}/${table}.jsonl`;
      const links = await tx.$queryRaw<{ from: string; to: string }[]>`
        SELECT DISTINCT c.conrelid::regclass::text AS "from", c.confrelid::regclass::text AS "to" FROM pg_constraint c WHERE c.contype = 'f'`;
      const id = `'${schoolId}'::uuid`;
      for (const [table, module] of moduleOf) {
        // Table and column names come from the lists above, never from a request.
        const where =
          table === 'schools' ? `t.id = ${id}`
          : table === 'users' ? `t.id IN (SELECT user_id FROM school_memberships WHERE school_id = ${id})`
          : table === 'audit_events' ? `t.school_id = ${id} AND t.type::text IN (${Object.entries(SCHOOL_AUDIT).filter(([, own]) => own).map(([type]) => `'${type}'`).join(',')})`
          : `t.school_id = ${id}`;
        const hidden = `ARRAY[${[...HIDDEN, ...(HIDDEN_IN[table] ?? [])].map((c) => `'${c}'`).join(',')}]::text[]`;
        const columns =
          table === 'users' ? `jsonb_build_object('id', t.id, 'full_name', t.full_name)`
          // Actors keep their identifier; only the school's members have a name in users.jsonl. The platform's
          // reason for a status change is its own.
          : table === 'audit_events' ? `(to_jsonb(t) - ${hidden}) || jsonb_build_object('metadata', CASE WHEN t.type::text = 'SCHOOL_STATUS_CHANGED' THEN t.metadata - 'reason' ELSE t.metadata END, 'actor_is_member', EXISTS (SELECT 1 FROM school_memberships m WHERE m.school_id = t.school_id AND m.user_id = t.actor_user_id))`
          : `to_jsonb(t) - ${hidden}`;
        await tx.$executeRawUnsafe(`DECLARE package_rows NO SCROLL CURSOR FOR SELECT (${columns})::text AS line FROM "${table}" t WHERE ${where}`);
        const entryPath = pathOf(table);
        const entry = writer.entry(entryPath);
        let records = 0;
        for (;;) {
          const rows = await tx.$queryRawUnsafe<{ line: string }[]>(`FETCH FORWARD ${PAGE} FROM package_rows`);
          if (rows.length) entry.write(strToU8(rows.map((r) => r.line + '\n').join('')));
          records += rows.length;
          if (records > rowsPerTable) throw new Refused(`${table} has more than ${rowsPerTable} rows, the limit for one table`);
          if (rows.length < PAGE) break;
        }
        await tx.$executeRawUnsafe('CLOSE package_rows');
        recordCounts[table] = records;
        files.push({
          path: entryPath, module, records, ...entry.end(),
          dependsOn: [...new Set(links.filter((l) => l.from === table && l.to !== table && moduleOf.has(l.to)).map((l) => pathOf(l.to)))].sort(),
        });
      }

      const documents: PackageDocument[] = [];
      for (const source of DOCUMENT_SOURCES) {
        const idColumn = source.table === 'school_profiles' ? 'school_id' : 'id';
        const rows = await tx.$queryRawUnsafe<{ id: string; key: string; type: string | null; recorded: string | null }[]>(
          `SELECT ${idColumn} AS id, ${source.key} AS key, ${source.type} AS type, ${source.sha} AS recorded FROM ${source.table} WHERE school_id = ${id} AND ${source.where} ORDER BY 1`,
        );
        for (const row of rows) {
          const entryPath = `documents/${source.table}/${source.kind}-${row.id}`;
          const entry = writer.entry(entryPath, false);
          entry.write(await this.storage.get(row.key));
          const written = entry.end();
          if (row.recorded && written.sha256 !== row.recorded) throw new Refused(`A stored ${source.kind} (${source.table} ${row.id}) does not match its checksum, so the package was not made. Replace that file and try again.`);
          documents.push({ path: entryPath, owner: { table: source.table, id: row.id }, kind: source.kind, contentType: row.type, ...written });
        }
      }

      const { name } = await tx.school.findUniqueOrThrow({ where: { id: schoolId }, select: { name: true } });
      writer.finish({ school: { id: schoolId, name }, exportedAt: new Date().toISOString(), recordCounts, files, documents, notIncluded: NOT_INCLUDED });
      return Object.values(recordCounts).reduce((a, b) => a + b, 0);
    } catch (error) {
      if (error instanceof PackageLimitError) throw new Refused(error.message);
      throw error;
    } finally {
      writer.close();
    }
  }

  /** Removes the files of expired and failed exports, and working files a crash left behind. */
  async purge(now = new Date()) {
    const old = await this.prisma.exportJob.findMany({
      where: { storageKey: { not: null }, OR: [{ status: 'READY', expiresAt: { lt: now } }, { status: 'FAILED' }] },
      take: 100,
    });
    for (const job of old) {
      await this.storage.delete(job.storageKey!);
      await this.prisma.exportJob.update({ where: { id: job.id }, data: { ...(job.status === 'READY' && { status: 'EXPIRED' as const }), storageKey: null } });
    }
    await this.sweep(now);
    return old.length;
  }

  private async sweep(now: Date) {
    for (const name of await readdir(tmpdir())) {
      if (!name.startsWith(TEMP_PREFIX)) continue;
      const path = join(tmpdir(), name);
      // Well past the longest a generation can run.
      const found = await stat(path).catch(() => null);
      if (found && now.getTime() - found.mtimeMs > STALE_MS) await rm(path, { recursive: true, force: true });
    }
  }
}
