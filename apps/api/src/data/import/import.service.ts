import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, Logger, PayloadTooLargeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../audit/audit.service.js';
import type { SchoolContext } from '../../access/school-context.js';
import type { Env } from '../../config/env.validation.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { ImportRowStatus, ImportStatus, ImportType } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { nameKeyOf } from '../../registrations/registration-catalogue.js';
import { safeFileName } from '../../registrations/registration-documents.service.js';
import { conflict, invalid, notFound } from '../../school-config/config-support.js';
import { storageUnavailable } from '../../staff/staff-support.js';
import { DocumentStorage } from '../../storage/document-storage.js';
import { csvLine } from '../csv.js';
import { FileError, readTable } from '../table-reader.js';
import type { Adapter, Mode } from './adapter.js';
import { mappingProblems, suggestMapping, type ImportOptions, type Mapping } from './fields.js';
import { ImportRegistry } from './registry.js';

export const FINISHED: ImportStatus[] = ['COMPLETED', 'COMPLETED_WITH_ERRORS', 'CANCELLED'];
const EDITABLE: ImportStatus[] = ['MAPPING_REQUIRED', 'READY_FOR_REVIEW', 'VALIDATION_FAILED'];

export type Job = Prisma.ImportJobGetPayload<object>;
type Tx = Prisma.TransactionClient;

/** The source values of a row with a person's corrections applied, in header order. */
export function cellsOf(headers: string[], row: { cells: Prisma.JsonValue; corrections: Prisma.JsonValue }) {
  const cells = row.cells as string[];
  const fixed = (row.corrections ?? {}) as Record<string, string>;
  return headers.map((h, i) => fixed[h] ?? cells[i] ?? '');
}

export const optionsOf = (job: Job) => job.options as ImportOptions;
export const mappingOf = (job: Job) => job.mapping as unknown as Mapping;

/** The one way an import changes state: the change and its history are written together. */
export async function move(tx: Tx, job: { id: string; schoolId: string; status: ImportStatus }, to: ImportStatus, actorUserId: string | null, note?: string, data: Prisma.ImportJobUncheckedUpdateInput = {}) {
  await tx.importJob.update({ where: { id: job.id }, data: { ...data, status: to } });
  if (job.status !== to) await tx.importEvent.create({ data: { schoolId: job.schoolId, importId: job.id, fromStatus: job.status, toStatus: to, actorUserId, note } });
  job.status = to;
}

/** Locks the import until the transaction ends, so nothing else changes or processes it meanwhile. */
export async function lockJob(tx: Tx, schoolId: string, id: string) {
  await tx.$queryRaw`SELECT 1 FROM import_jobs WHERE id = ${id}::uuid AND school_id = ${schoolId}::uuid FOR UPDATE`;
  const job = await tx.importJob.findFirst({ where: { id, schoolId } });
  if (!job) throw notFound('Import');
  return job;
}

@Injectable()
export class ImportService {
  private readonly logger = new Logger('Imports');

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: DocumentStorage,
    private readonly audit: AuditService,
    private readonly registry: ImportRegistry,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private record(tx: Tx, type: Parameters<AuditService['record']>[0]['type'], school: SchoolContext, metadata: Prisma.InputJsonObject) {
    return this.audit.record({ type, schoolId: school.schoolId, actorUserId: school.userId, metadata }, tx);
  }

  /** What a file may be, so it can be checked before it is sent. */
  limits() {
    return { maxBytes: this.config.get('IMPORT_MAX_BYTES', { infer: true }), maxRows: this.config.get('IMPORT_MAX_ROWS', { infer: true }) };
  }

  /** What can be imported, and whether this person may. */
  async types(school: SchoolContext) {
    return Promise.all(
      this.registry.all().map(async (a) => ({
        type: a.type, label: a.label, modes: a.modes, extraFields: a.extra ?? false, schemaVersion: a.schemaVersion,
        allowed: (await this.registry.missing(school, a.permissions)).length === 0,
        fields: a.fields.map(({ key, label, type, required, values, mappable }) => ({ key, label, type, required: required ?? false, values, mappable: mappable ?? false })),
      })),
    );
  }

  async upload(school: SchoolContext, input: { type: ImportType; fileName: string; bytes: unknown }) {
    const adapter = this.registry.get(input.type);
    await this.registry.assertAllowed(school, adapter, {});
    const { bytes } = input;
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new BadRequestException('The file is empty');
    const maxBytes = this.config.get('IMPORT_MAX_BYTES', { infer: true });
    if (bytes.length > maxBytes) throw new PayloadTooLargeException(`Files may be at most ${maxBytes / 1024 / 1024} MiB`);
    let table: ReturnType<typeof readTable>;
    try {
      table = readTable(bytes, this.config.get('IMPORT_MAX_ROWS', { infer: true }), this.config.get('IMPORT_MAX_EXPANDED_BYTES', { infer: true }));
    } catch (error) {
      if (error instanceof FileError) throw new BadRequestException({ statusCode: 400, code: 'UNREADABLE_FILE', message: error.message });
      throw error;
    }

    const id = randomUUID();
    const key = `schools/${school.schoolId}/imports/${id}`;
    try {
      await this.storage.put(key, bytes, { contentType: 'application/octet-stream' });
    } catch (error) {
      this.logger.error(`Storing an import file failed: ${(error as Error).message}`);
      throw storageUnavailable();
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    try {
      await this.prisma.$transaction(
        async (tx) => {
          const job = await tx.importJob.create({
            data: {
              id, schoolId: school.schoolId, type: adapter.type, fileName: safeFileName(input.fileName), format: table.format, encoding: table.encoding,
              sizeBytes: bytes.length, sha256, storageKey: key, headers: table.headers, mapping: suggestMapping(adapter.fields, table.headers) as unknown as Prisma.InputJsonObject,
              mode: adapter.modes[0], schemaVersion: adapter.schemaVersion, totalRows: table.rows.length, uploadedByUserId: school.userId,
            },
          });
          await tx.importEvent.create({ data: { schoolId: school.schoolId, importId: id, toStatus: 'UPLOADED', actorUserId: school.userId } });
          for (let at = 0; at < table.rows.length; at += 1000) {
            await tx.importRow.createMany({ data: table.rows.slice(at, at + 1000).map((r) => ({ schoolId: school.schoolId, importId: id, number: r.line, cells: r.cells })) });
          }
          await move(tx, job, 'MAPPING_REQUIRED', school.userId);
          await this.record(tx, 'IMPORT_UPLOADED', school, { importId: id, importType: adapter.type, format: table.format, sizeBytes: bytes.length, sha256, rows: table.rows.length });
        },
        { timeout: 120_000 },
      );
    } catch (error) {
      await this.storage.delete(key).catch(() => this.logger.warn('Could not remove an unused import file'));
      throw error;
    }
    return this.get(school.schoolId, id);
  }

  async list(schoolId: string, q: { page: number; pageSize: number }) {
    const [rows, total] = await Promise.all([
      this.prisma.importJob.findMany({ where: { schoolId }, orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.importJob.count({ where: { schoolId } }),
    ]);
    const names = await this.names(rows.flatMap((r) => [r.uploadedByUserId, r.approvedByUserId]));
    return { items: rows.map((r) => this.present(r, names)), total, page: q.page, pageSize: q.pageSize };
  }

  async get(schoolId: string, id: string) {
    const job = await this.prisma.importJob.findFirst({ where: { id, schoolId }, include: { events: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] } } });
    if (!job) throw notFound('Import');
    const names = await this.names([job.uploadedByUserId, job.approvedByUserId, ...job.events.map((e) => e.actorUserId)]);
    return {
      ...this.present(job, names),
      history: job.events.map((e) => ({ from: e.fromStatus, to: e.toStatus, by: e.actorUserId ? (names.get(e.actorUserId) ?? null) : null, note: e.note, at: e.occurredAt.toISOString() })),
    };
  }

  private async names(ids: (string | null)[]) {
    const users = await this.prisma.user.findMany({ where: { id: { in: ids.filter((i): i is string => i !== null) } }, select: { id: true, fullName: true } });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  private present(job: Job, names: Map<string, string>) {
    const adapter = this.registry.get(job.type);
    return {
      id: job.id, type: job.type, label: adapter.label, status: job.status, fileName: job.fileName, format: job.format, encoding: job.encoding,
      sizeBytes: job.sizeBytes, sha256: job.sha256, headers: job.headers as string[], mode: job.mode, options: optionsOf(job), mapping: mappingOf(job),
      mappingProblems: mappingProblems(adapter.fields, job.headers as string[], mappingOf(job), adapter.extra ?? false),
      revision: job.revision, summary: job.summary as Record<string, number>,
      totalRows: job.totalRows, processedRows: job.processedRows, created: job.createdCount, updated: job.updatedCount, skipped: job.skippedCount, failed: job.failedCount,
      error: job.errorSummary, uploadedBy: names.get(job.uploadedByUserId) ?? null, uploadedAt: job.uploadedAt.toISOString(),
      approvedBy: job.approvedByUserId ? (names.get(job.approvedByUserId) ?? null) : null, approvedAt: job.approvedAt?.toISOString() ?? null,
      completedAt: job.completedAt?.toISOString() ?? null, purged: job.purgedAt !== null,
    };
  }

  private async visible(school: SchoolContext, id: string) {
    const job = await this.prisma.importJob.findFirst({ where: { id, schoolId: school.schoolId } });
    if (!job) throw notFound('Import');
    await this.registry.assertAllowed(school, this.registry.get(job.type), optionsOf(job));
    return job;
  }

  async rows(school: SchoolContext, id: string, q: { show: 'all' | 'problems' | 'create' | 'update' | 'skip'; page: number; pageSize: number }) {
    const job = await this.visible(school, id);
    const headers = job.headers as string[];
    const problem: ImportRowStatus[] = ['INVALID', 'CONFLICT', 'REVIEW'];
    const where: Prisma.ImportRowWhereInput = {
      importId: id, schoolId: school.schoolId,
      ...(q.show === 'problems' && { OR: [{ status: { in: problem } }, { result: 'FAILED' }] }),
      ...(q.show === 'create' && { action: 'CREATE' }),
      ...(q.show === 'update' && { action: 'UPDATE' }),
      ...(q.show === 'skip' && { action: 'SKIP' }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.importRow.findMany({ where, orderBy: { number: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.importRow.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        number: r.number, status: r.status, action: r.action, result: r.result, decision: r.decision,
        messages: r.messages as { text: string; candidates?: { id: string; label: string }[] }[],
        values: job.purgedAt ? {} : Object.fromEntries(cellsOf(headers, r).map((v, i) => [headers[i], v])),
        corrected: Object.keys((r.corrections ?? {}) as object),
      })),
      total, page: q.page, pageSize: q.pageSize,
    };
  }

  /** Puts an edited import back in the queue for validation. */
  private async revalidate(tx: Tx, job: Job, actorUserId: string, note: string, data: Prisma.ImportJobUncheckedUpdateInput = {}) {
    await tx.importRow.updateMany({ where: { importId: job.id }, data: { status: 'PENDING', action: null, messages: [] } });
    await move(tx, job, 'VALIDATING', actorUserId, note, { ...data, revision: { increment: 1 }, summary: {}, errorSummary: null, attempts: 0 });
  }

  private assertEditable(job: Job) {
    if (!EDITABLE.includes(job.status)) throw conflict('IMPORT_NOT_EDITABLE', `This import is ${job.status.toLowerCase().replace(/_/g, ' ')} and can no longer be changed`);
    if (job.purgedAt) throw conflict('IMPORT_PURGED', 'The source file has been removed; upload it again');
  }

  async map(school: SchoolContext, id: string, input: { mapping: Mapping; mode: Mode; options: ImportOptions }) {
    const seen = await this.visible(school, id);
    const adapter = this.registry.get(seen.type);
    await this.registry.assertAllowed(school, adapter, input.options);
    if (!adapter.modes.includes(input.mode)) throw invalid('mode', 'That policy is not available for this import');
    const problems = mappingProblems(adapter.fields, seen.headers as string[], input.mapping, adapter.extra ?? false);
    if (problems.length) throw new BadRequestException({ statusCode: 400, code: 'INVALID_MAPPING', message: problems.join('. '), problems });
    await this.prisma.$transaction(async (tx) => {
      const job = await lockJob(tx, school.schoolId, id);
      this.assertEditable(job);
      await this.revalidate(tx, job, school.userId, 'Mapping confirmed', {
        mapping: input.mapping as unknown as Prisma.InputJsonObject, mode: input.mode, options: input.options as Prisma.InputJsonObject, schemaVersion: adapter.schemaVersion,
      });
      await this.record(tx, 'IMPORT_MAPPING_CHANGED', school, { importId: id, mode: input.mode, fields: Object.keys(input.mapping.fields), extraFields: input.mapping.extra?.length ?? 0 });
    });
    return this.get(school.schoolId, id);
  }

  async editRow(school: SchoolContext, id: string, number: number, input: { values?: Record<string, string>; decision?: { action: 'CREATE' | 'USE' | 'SKIP'; id?: string } | null }) {
    const seen = await this.visible(school, id);
    const headers = seen.headers as string[];
    const unknown = Object.keys(input.values ?? {}).filter((h) => !headers.includes(h));
    if (unknown.length) throw invalid('values', `The file has no column "${unknown[0]}"`);
    await this.prisma.$transaction(async (tx) => {
      const job = await lockJob(tx, school.schoolId, id);
      // Several rows can be corrected one after another: the lock keeps this apart from a validation in progress.
      if (job.status !== 'VALIDATING') this.assertEditable(job);
      if (job.status === 'MAPPING_REQUIRED') throw conflict('IMPORT_NOT_VALIDATED', 'Confirm the column mapping first');
      const row = await tx.importRow.findFirst({ where: { importId: id, number, schoolId: school.schoolId } });
      if (!row) throw notFound('Row');
      await tx.importRow.update({
        where: { importId_number: { importId: id, number } },
        data: {
          ...(input.values && { corrections: { ...((row.corrections ?? {}) as object), ...input.values } }),
          ...(input.decision !== undefined && { decision: input.decision ?? Prisma.DbNull }),
        },
      });
      await this.revalidate(tx, job, school.userId, `Line ${number} ${input.values ? 'corrected' : 'decided'}`);
      // Which fields were touched, not what was typed: that is personal data.
      await this.record(tx, 'IMPORT_MAPPING_CHANGED', school, { importId: id, line: number, corrected: Object.keys(input.values ?? {}), decision: input.decision?.action ?? null });
    });
    return this.get(school.schoolId, id);
  }

  async approve(school: SchoolContext, id: string, input: { revision: number }) {
    await this.visible(school, id);
    await this.prisma.$transaction(async (tx) => {
      const job = await lockJob(tx, school.schoolId, id);
      if (job.status !== 'READY_FOR_REVIEW') throw conflict('IMPORT_NOT_READY', 'Only a validated import that is ready for review can be approved');
      if (job.revision !== input.revision) throw conflict('IMPORT_CHANGED', 'The import has changed since you looked at it. Review it again.');
      await move(tx, job, 'APPROVED', school.userId, undefined, { approvedByUserId: school.userId, approvedAt: new Date() });
      await this.record(tx, 'IMPORT_APPROVED', school, { importId: id, importType: job.type, mode: job.mode, revision: job.revision, summary: job.summary as Prisma.InputJsonObject });
    });
    return this.get(school.schoolId, id);
  }

  /** Stops an import. Batches already written stay written; nothing further is. */
  async cancel(school: SchoolContext, id: string) {
    await this.visible(school, id);
    await this.prisma.$transaction(
      async (tx) => {
        const job = await lockJob(tx, school.schoolId, id);
        if (FINISHED.includes(job.status)) throw conflict('IMPORT_FINISHED', 'This import has already finished');
        const note = job.processedRows > 0 ? `${job.processedRows} row(s) had already been processed` : undefined;
        await move(tx, job, 'CANCELLED', school.userId, note, { completedAt: new Date() });
        await this.record(tx, 'IMPORT_CANCELLED', school, { importId: id, processedRows: job.processedRows, created: job.createdCount, updated: job.updatedCount });
      },
      { timeout: 120_000, maxWait: 30_000 },
    );
    return this.get(school.schoolId, id);
  }

  /** Continues a failed import from the first row not yet processed. */
  async retry(school: SchoolContext, id: string) {
    await this.visible(school, id);
    await this.prisma.$transaction(async (tx) => {
      const job = await lockJob(tx, school.schoolId, id);
      if (job.status !== 'FAILED') throw conflict('IMPORT_NOT_FAILED', 'Only a failed import can be retried');
      if (job.purgedAt) throw conflict('IMPORT_PURGED', 'The source rows have been removed; upload the file again');
      if (job.approvedAt) await move(tx, job, 'APPROVED', school.userId, 'Retried', { approvedByUserId: school.userId, errorSummary: null, attempts: 0 });
      else await this.revalidate(tx, job, school.userId, 'Retried');
      await this.record(tx, 'IMPORT_APPROVED', school, { importId: id, retry: true, processedRows: job.processedRows });
    });
    return this.get(school.schoolId, id);
  }

  /** Every row that did not, or will not, go in, with the reason and the source values. */
  async errorReport(school: SchoolContext, id: string) {
    const job = await this.visible(school, id);
    if (job.purgedAt) throw conflict('IMPORT_PURGED', 'The row details have been removed under the retention period');
    const headers = job.headers as string[];
    const lines = [csvLine(['Line', 'Outcome', 'Reason', ...headers])];
    let after = 0;
    for (;;) {
      const rows = await this.prisma.importRow.findMany({
        where: { importId: id, schoolId: school.schoolId, number: { gt: after }, OR: [{ status: { in: ['INVALID', 'CONFLICT', 'REVIEW', 'DUPLICATE'] } }, { result: { in: ['FAILED', 'SKIPPED'] } }] },
        orderBy: { number: 'asc' }, take: 1000,
      });
      for (const r of rows) {
        lines.push(csvLine([r.number, (r.result ?? r.status).toLowerCase(), (r.messages as { text: string }[]).map((m) => m.text).join('; '), ...cellsOf(headers, r)]));
      }
      if (rows.length < 1000) break;
      after = rows[rows.length - 1].number;
    }
    await this.prisma.$transaction((tx) => this.record(tx, 'IMPORT_FILE_DOWNLOADED', school, { importId: id, file: 'error report', rows: lines.length - 1 }));
    return { data: Buffer.from('\uFEFF' + lines.join(''), 'utf8'), fileName: `import-errors-${id}.csv` };
  }

  // --- Mapping templates ---

  async templates(schoolId: string, type?: ImportType) {
    const rows = await this.prisma.importMappingTemplate.findMany({ where: { schoolId, ...(type && { type }) }, orderBy: [{ type: 'asc' }, { name: 'asc' }] });
    return {
      items: rows.map((t) => {
        const adapter: Adapter = this.registry.get(t.type);
        const mapping = t.mapping as unknown as Mapping;
        const known = new Set(adapter.fields.map((f) => f.key));
        const stale = t.schemaVersion !== adapter.schemaVersion;
        // A template from an older set of fields keeps only what still means something, and says so.
        return { id: t.id, type: t.type, name: t.name, stale, mapping: { ...mapping, fields: Object.fromEntries(Object.entries(mapping.fields).filter(([k]) => known.has(k))) }, updatedAt: t.updatedAt.toISOString() };
      }),
    };
  }

  async saveTemplate(school: SchoolContext, input: { type: ImportType; name: string; mapping: Mapping }) {
    const adapter = this.registry.get(input.type);
    const known = new Set(adapter.fields.map((f) => f.key));
    const unknown = Object.keys(input.mapping.fields).find((k) => !known.has(k));
    if (unknown) throw invalid('mapping', `"${unknown}" is not a field of this import`);
    const nameKey = nameKeyOf(input.name);
    if (!nameKey) throw invalid('name', 'Give the template a name');
    await this.prisma.$transaction(async (tx) => {
      const data = { name: input.name, mapping: input.mapping as unknown as Prisma.InputJsonObject, schemaVersion: adapter.schemaVersion };
      const row = await tx.importMappingTemplate.upsert({
        where: { schoolId_type_nameKey: { schoolId: school.schoolId, type: input.type, nameKey } },
        create: { schoolId: school.schoolId, type: input.type, nameKey, ...data },
        update: data,
      });
      await this.record(tx, 'IMPORT_TEMPLATE_CHANGED', school, { templateId: row.id, importType: input.type, action: 'saved' });
    });
    return this.templates(school.schoolId, input.type);
  }

  async removeTemplate(school: SchoolContext, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.importMappingTemplate.deleteMany({ where: { id, schoolId: school.schoolId } });
      if (!count) throw notFound('Template');
      await this.record(tx, 'IMPORT_TEMPLATE_CHANGED', school, { templateId: id, action: 'removed' });
    });
    return { removed: true };
  }
}
