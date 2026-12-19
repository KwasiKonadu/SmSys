import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../audit/audit.service.js';
import { AuthorizationService } from '../../access/authorization.service.js';
import type { SchoolContext } from '../../access/school-context.js';
import type { Env } from '../../config/env.validation.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { ImportRowResult, ImportRowStatus } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { DocumentStorage } from '../../storage/document-storage.js';
import { messageOf, type Adapter, type Context, type Mode, type Plan } from './adapter.js';
import { localDate, schoolTimeZone } from '../../school-config/business-date.js';
import { normalize } from './fields.js';
import { cellsOf, FINISHED, lockJob, mappingOf, move, optionsOf, type Job } from './import.service.js';
import { ImportRegistry } from './registry.js';

export const BATCH_SIZE = 100;
const MAX_ATTEMPTS = 5;

type Tx = Prisma.TransactionClient;
type Row = Prisma.ImportRowGetPayload<object>;
type Message = { text: string; candidates?: { id: string; label: string }[] };
interface Judged {
  status: ImportRowStatus;
  action: 'CREATE' | 'UPDATE' | 'SKIP' | null;
  messages: Message[];
  plan?: Plan;
}

/**
 * Validation and processing. Both ask the adapter the same question about each row (`plan`), so what is previewed
 * is what happens. A batch is one transaction that locks the import and the school: it is written whole or not at
 * all, a crash loses nothing and repeats nothing, and two workers cannot take the same rows.
 */
@Injectable()
export class ImportProcessor {
  private readonly logger = new Logger('Imports');

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ImportRegistry,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly storage: DocumentStorage,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** One step of one waiting import: a whole validation, or one batch. False when nothing is waiting. */
  async next(): Promise<boolean> {
    const waiting = await this.prisma.importJob.findMany({
      where: { status: { in: ['VALIDATING', 'APPROVED', 'PROCESSING'] } },
      orderBy: { updatedAt: 'asc' }, select: { id: true, schoolId: true, status: true }, take: 10,
    });
    for (const job of waiting) {
      try {
        const worked = job.status === 'VALIDATING' ? await this.validate(job.schoolId, job.id) : await this.processBatch(job.schoolId, job.id);
        if (worked) return true;
      } catch (error) {
        await this.fault(job.schoolId, job.id, error as Error);
        return true;
      }
    }
    return false;
  }

  /** A fault that is nobody's row: try again a few times, then stop and say so. */
  private async fault(schoolId: string, id: string, error: Error) {
    this.logger.error(`Import ${id} could not be advanced (${error.name}: ${error.message.slice(0, 500)})`);
    await this.prisma.$transaction(async (tx) => {
      const job = await lockJob(tx, schoolId, id);
      if (FINISHED.includes(job.status) || job.status === 'FAILED') return;
      if (job.attempts + 1 < MAX_ATTEMPTS) await tx.importJob.update({ where: { id }, data: { attempts: { increment: 1 } } });
      else await move(tx, job, 'FAILED', null, 'Gave up after repeated faults', { errorSummary: 'The import could not be processed. It can be retried.', attempts: MAX_ATTEMPTS });
    });
  }

  private async claim(tx: Tx, schoolId: string, id: string, statuses: Job['status'][]) {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM import_jobs WHERE id = ${id}::uuid FOR UPDATE SKIP LOCKED`;
    if (!locked) return null;
    const job = await tx.importJob.findFirst({ where: { id, schoolId } });
    return job && statuses.includes(job.status) ? job : null;
  }

  /** The person acting, if they may still do this now: membership, permissions and the school's standing. */
  private async actor(userId: string, schoolId: string, needed: string[]): Promise<{ school: SchoolContext } | { refusal: string }> {
    const school = await this.authorization.resolveSchoolContext(userId, schoolId);
    if (!school) return { refusal: 'The person who started this is no longer a member of the school' };
    if (school.schoolStatus === 'SUSPENDED') return { refusal: 'The school is suspended' };
    const held = (await this.authorization.getSchoolPermissions(school)) as Set<string>;
    if (needed.some((p) => !held.has(p))) return { refusal: 'The person who started this no longer has the permissions it needs' };
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { status: true } });
    return user?.status === 'ACTIVE' ? { school } : { refusal: 'The account of the person who started this is not active' };
  }

  private async context(tx: Tx, school: SchoolContext, job: Job, currency: string, preview: boolean) {
    const today = localDate(await schoolTimeZone(tx, school.schoolId), new Date());
    return { today, tx, school, mode: job.mode as Mode, options: optionsOf(job), currency, preview, pending: new Map<string, unknown>() };
  }

  private async currency(tx: Tx, schoolId: string) {
    return (await tx.schoolProfile.findUnique({ where: { schoolId }, select: { currencyCode: true } }))?.currencyCode ?? 'GHS';
  }

  private async judge(adapter: Adapter, job: Job, row: Row, context: Omit<Context, 'line' | 'decision'>): Promise<Judged> {
    const decision = (row.decision ?? undefined) as Context['decision'];
    if (decision?.action === 'SKIP') return { status: 'VALID', action: 'SKIP', messages: [{ text: 'Left out by choice' }] };
    const { values, problems } = normalize(adapter.fields, job.headers as string[], cellsOf(job.headers as string[], row), mappingOf(job), optionsOf(job), context.currency);
    if (problems.length) return { status: 'INVALID', action: null, messages: problems.map((text) => ({ text })) };
    let plan: Plan;
    try {
      plan = await adapter.plan({ ...context, line: row.number, decision }, values);
    } catch (error) {
      const text = messageOf(error);
      if (text === null) throw error;
      return { status: 'INVALID', action: null, messages: [{ text }] };
    }
    switch (plan.outcome) {
      case 'INVALID': return { status: 'INVALID', action: null, messages: plan.messages.map((text) => ({ text })), plan };
      case 'CONFLICT': return { status: 'CONFLICT', action: null, messages: [{ text: plan.message }], plan };
      case 'REVIEW': return { status: 'REVIEW', action: null, messages: [{ text: plan.message, candidates: plan.candidates }], plan };
      case 'SKIP': return { status: 'DUPLICATE', action: 'SKIP', messages: [{ text: plan.message }], plan };
      default: return { status: 'VALID', action: plan.outcome, messages: plan.note ? [{ text: plan.note }] : [], plan };
    }
  }

  private validate(schoolId: string, id: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const job = await this.claim(tx, schoolId, id, ['VALIDATING']);
        if (!job) return false;
        const adapter = this.registry.get(job.type);
        const acting = await this.actor(job.uploadedByUserId, schoolId, this.registry.required(adapter, optionsOf(job)));
        if ('refusal' in acting) {
          await move(tx, job, 'FAILED', null, acting.refusal, { errorSummary: acting.refusal });
          return true;
        }
        const context = await this.context(tx, acting.school, job, await this.currency(tx, schoolId), true);
        /** Records named so far in this file: the first line, and what it said. */
        const seen = new Map<string, { line: number; cells: string }>();
        const summary = { total: 0, valid: 0, invalid: 0, duplicate: 0, conflict: 0, review: 0, create: 0, update: 0, skip: 0 };
        let after = 0;
        for (;;) {
          const rows = await tx.importRow.findMany({ where: { importId: id, number: { gt: after } }, orderBy: { number: 'asc' }, take: 500 });
          for (const row of rows) {
            let judged = await this.judge(adapter, job, row, context);
            const keys = judged.plan && 'keys' in judged.plan ? (judged.plan.keys ?? []) : [];
            const cells = JSON.stringify(cellsOf(job.headers as string[], row));
            const earlier = keys.map((k) => seen.get(k)).find(Boolean);
            if (earlier && judged.action !== 'SKIP') {
              judged = earlier.cells === cells
                ? { status: 'DUPLICATE', action: 'SKIP', messages: [{ text: `The same as line ${earlier.line}` }] }
                : { status: 'CONFLICT', action: null, messages: [{ text: `Line ${earlier.line} is about the same record with different values` }] };
            } else if (judged.action === 'CREATE' || judged.action === 'UPDATE') {
              for (const k of keys) seen.set(k, { line: row.number, cells });
            }
            summary.total++;
            summary[judged.status.toLowerCase() as 'valid']++;
            if (judged.action) summary[judged.action.toLowerCase() as 'create']++;
            await tx.importRow.update({ where: { importId_number: { importId: id, number: row.number } }, data: { status: judged.status, action: judged.action, messages: judged.messages } });
          }
          if (rows.length < 500) break;
          after = rows[rows.length - 1].number;
        }
        const ready = summary.create + summary.update > 0;
        await move(tx, job, ready ? 'READY_FOR_REVIEW' : 'VALIDATION_FAILED', null, ready ? undefined : 'No row would create or change anything', { summary, attempts: 0 });
        await this.audit.record({ type: 'IMPORT_VALIDATED', schoolId, actorUserId: job.uploadedByUserId, metadata: { importId: id, revision: job.revision, summary } }, tx);
        return true;
      },
      { timeout: 600_000 },
    );
  }

  private processBatch(schoolId: string, id: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const job = await this.claim(tx, schoolId, id, ['APPROVED', 'PROCESSING']);
        if (!job) return false;
        const adapter = this.registry.get(job.type);
        const acting = await this.actor(job.approvedByUserId!, schoolId, this.registry.required(adapter, optionsOf(job)));
        if ('refusal' in acting) {
          await move(tx, job, 'FAILED', null, acting.refusal, { errorSummary: acting.refusal });
          return true;
        }
        if (job.status === 'APPROVED') await move(tx, job, 'PROCESSING', null);
        // The lock every other change to the school's records takes.
        await tx.$queryRaw`SELECT 1 FROM school_profiles WHERE school_id = ${schoolId}::uuid FOR UPDATE`;
        const context = await this.context(tx, acting.school, job, await this.currency(tx, schoolId), false);
        const rows = await tx.importRow.findMany({ where: { importId: id, result: null }, orderBy: { number: 'asc' }, take: BATCH_SIZE });
        const counts = { createdCount: 0, updatedCount: 0, skippedCount: 0, failedCount: 0 };
        for (const row of rows) {
          const outcome = await this.apply(tx, adapter, job, row, context);
          counts[({ CREATED: 'createdCount', UPDATED: 'updatedCount', SKIPPED: 'skippedCount', FAILED: 'failedCount' } as const)[outcome.result]]++;
          await tx.importRow.update({
            where: { importId_number: { importId: id, number: row.number } },
            data: { result: outcome.result, entityId: outcome.entityId ?? null, ...(outcome.message && { messages: [{ text: outcome.message }] }) },
          });
        }
        const remaining = await tx.importRow.count({ where: { importId: id, result: null } });
        const progress = {
          processedRows: job.processedRows + rows.length, attempts: 0,
          createdCount: job.createdCount + counts.createdCount, updatedCount: job.updatedCount + counts.updatedCount,
          skippedCount: job.skippedCount + counts.skippedCount, failedCount: job.failedCount + counts.failedCount,
        };
        if (remaining > 0) {
          await tx.importJob.update({ where: { id }, data: progress });
          return true;
        }
        let note: string | undefined;
        if (adapter.finish) {
          const written = await tx.importRow.findMany({ where: { importId: id, entityId: { not: null } }, select: { entityId: true } });
          note = await adapter.finish({ tx, school: acting.school, mode: job.mode as Mode, options: optionsOf(job), currency: context.currency, today: context.today, preview: false }, written.map((w) => w.entityId!));
        }
        await move(tx, job, progress.failedCount ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED', null, note, { ...progress, completedAt: new Date() });
        await this.audit.record({
          type: 'IMPORT_PROCESSED', schoolId, actorUserId: job.approvedByUserId,
          metadata: { importId: id, importType: job.type, created: progress.createdCount, updated: progress.updatedCount, skipped: progress.skippedCount, failed: progress.failedCount },
        }, tx);
        return true;
      },
      { timeout: 300_000 },
    );
  }

  private async apply(tx: Tx, adapter: Adapter, job: Job, row: Row, context: Omit<Context, 'line' | 'decision'>): Promise<{ result: ImportRowResult; entityId?: string; message?: string }> {
    if (row.status === 'DUPLICATE' || (row.status === 'VALID' && row.action === 'SKIP')) return { result: 'SKIPPED' };
    // A row that was not accepted at preview is never written, whatever the records look like now.
    if (row.status !== 'VALID') return { result: 'FAILED' };
    await tx.$executeRawUnsafe('SAVEPOINT import_row');
    try {
      const judged = await this.judge(adapter, job, row, context);
      if (judged.action === 'SKIP') return { result: 'SKIPPED', message: judged.messages[0]?.text };
      if (!judged.plan || !('apply' in judged.plan) || judged.action !== row.action) {
        const why = judged.messages.map((m) => m.text).join('; ');
        return { result: 'FAILED', message: `The records changed after the preview${why ? `: ${why}` : ''}` };
      }
      const entityId = await judged.plan.apply();
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT import_row');
      return { result: judged.action === 'UPDATE' ? 'UPDATED' : 'CREATED', entityId };
    } catch (error) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT import_row');
      const message = messageOf(error);
      if (message === null) this.logger.warn(`Line ${row.number} of import ${job.id} could not be saved: ${(error as Error).message.slice(0, 500)}`);
      return { result: 'FAILED', message: message ?? 'This row could not be saved' };
    }
  }

  /** Removes source files and row contents past their retention. Who, when, what and the counts stay. */
  async purge(now = new Date()) {
    const days = this.config.get('IMPORT_RETENTION_DAYS', { infer: true });
    const old = await this.prisma.importJob.findMany({
      where: { purgedAt: null, uploadedAt: { lt: new Date(now.getTime() - days * 86_400_000) }, status: { notIn: ['VALIDATING', 'APPROVED', 'PROCESSING'] } },
      take: 100,
    });
    for (const job of old) {
      await this.storage.delete(job.storageKey);
      await this.prisma.$transaction(async (tx) => {
        const current = await lockJob(tx, job.schoolId, job.id);
        if (!FINISHED.includes(current.status)) await move(tx, current, 'CANCELLED', null, 'Expired without being finished', { completedAt: now });
        await tx.importRow.updateMany({ where: { importId: job.id }, data: { cells: [], corrections: {}, messages: [] } });
        await tx.importJob.update({ where: { id: job.id }, data: { purgedAt: now } });
      });
    }
    return old.length;
  }
}
