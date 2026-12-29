import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { AuditEventType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { regionalDefaultsFor } from './regional.js';

/** A 400 in the shape the validation pipe uses, so the web app shows it against the field. */
export const invalid = (field: string, message: string) =>
  new BadRequestException({ statusCode: 400, error: 'Bad Request', message: [`${field}: ${message}`] });

export const conflict = (code: string, message: string, extra: Record<string, unknown> = {}) =>
  new ConflictException({ statusCode: 409, code, message, ...extra });

export const notFound = (what: string) => new NotFoundException(`${what} not found`);

/** Calendar dates travel as `YYYY-MM-DD` and are stored as dates, with no time zone. */
export const toDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
export const isoDate = (value: Date) => value.toISOString().slice(0, 10);

const plain = (value: unknown): Prisma.InputJsonValue | null =>
  value instanceof Date ? isoDate(value) : (value as Prisma.InputJsonValue | null | undefined) ?? null;

/** The fields of `after` that differ from `before`, with both values, for an audit event. */
export function changesOf<T extends Record<string, unknown>>(before: T, after: Partial<T>) {
  const changes: Record<string, { from: Prisma.InputJsonValue | null; to: Prisma.InputJsonValue | null }> = {};
  for (const key of Object.keys(after) as (keyof T & string)[]) {
    const [from, to] = [plain(before[key]), plain(after[key])];
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[key] = { from, to };
  }
  return changes;
}

/** Refuses an update made from a stale copy: someone saved after the form was loaded. */
export function assertFresh(current: Date, expected?: string) {
  if (expected && new Date(expected).getTime() !== current.getTime()) {
    throw conflict('STALE_UPDATE', 'This was changed by someone else since you opened it. Reload and try again.');
  }
}

/**
 * All writes to a school's configuration go through `write`, which holds a lock
 * on the school's settings row for the length of the transaction. Concurrent
 * changes to one school therefore take turns, and each one validates against
 * what the previous one left (no two overlapping years, no duplicate names).
 * Different schools never wait for each other.
 */
@Injectable()
export class SchoolConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Creates the settings row if the school has none, seeded from its registration. */
  async ensureProfile(client: Prisma.TransactionClient, schoolId: string) {
    if (await client.schoolProfile.findUnique({ where: { schoolId }, select: { schoolId: true } })) return;
    const registration = await client.schoolRegistration.findUnique({ where: { schoolId } });
    const countryCode = registration?.countryCode ?? 'GH';
    await client.schoolProfile.createMany({
      data: {
        schoolId,
        countryCode,
        ...regionalDefaultsFor(countryCode),
        officialEmail: registration?.schoolEmail,
        officialPhone: registration?.schoolPhone,
        website: registration?.website,
        region: registration?.region,
        district: registration?.district,
        town: registration?.town,
        addressLine: registration?.addressLine,
        digitalAddress: registration?.digitalAddress,
      },
      skipDuplicates: true,
    });
  }

  write<T>(schoolId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.prisma.$transaction(async (tx) => {
      await this.ensureProfile(tx, schoolId);
      await tx.$queryRaw`SELECT 1 FROM school_profiles WHERE school_id = ${schoolId}::uuid FOR UPDATE`;
      return work(tx);
    });
  }

  /** Records a configuration change in the audit log, in the same transaction as the change. */
  record(
    tx: Prisma.TransactionClient,
    type: AuditEventType,
    schoolId: string,
    actorUserId: string,
    metadata: Record<string, Prisma.InputJsonValue | null>,
  ) {
    return this.audit.record({ type, schoolId, actorUserId, metadata: metadata as Prisma.InputJsonObject }, tx);
  }
}

/** Audit event types that make up the configuration history. */
export const CONFIG_EVENT_TYPES = [
  'SCHOOL_PROFILE_UPDATED',
  'ACADEMIC_YEAR_CHANGED',
  'ACADEMIC_PERIOD_CHANGED',
  'STRUCTURE_CHANGED',
  'SUBJECT_CHANGED',
  'PROCUREMENT_CATALOGUE_CHANGED',
  'PROCUREMENT_WORKFLOW_CHANGED',
  'SCHOOL_STATUS_CHANGED',
  'SCHOOL_MEMBERSHIP_CHANGED',
  'ADMIN_TRANSFER_INITIATED',
  'ADMIN_TRANSFER_ACCEPTED',
  'ADMIN_TRANSFER_DECLINED',
  'ADMIN_TRANSFER_CANCELLED',
  'ADMIN_TRANSFER_EXPIRED',
] as const satisfies readonly AuditEventType[];

/** Years in these states are history: their dates, periods and structure no longer change. */
export const FROZEN_YEAR_STATUSES = ['COMPLETED', 'ARCHIVED'] as const;
