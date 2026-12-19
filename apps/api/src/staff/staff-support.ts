import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { AuditEventType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SchoolConfigService, conflict } from '../school-config/config-support.js';
import { DocumentStorage } from '../storage/document-storage.js';

export const STAFF_EVENT_TYPES = [
  'STAFF_CHANGED',
  'STAFF_DEPARTMENT_CHANGED',
  'STAFF_DOCUMENT_CHANGED',
  'TEACHING_ASSIGNMENT_CHANGED',
] as const satisfies readonly AuditEventType[];

/** Personal details whose values are never copied into the audit log: only that they changed. */
export const SENSITIVE_STAFF_FIELDS = new Set([
  'gender', 'dateOfBirth', 'email', 'phone', 'addressLine', 'town', 'region', 'nationality',
  'emergencyContactName', 'emergencyContactPhone', 'extra',
]);

export const fullName = (s: { firstName: string; otherNames?: string | null; lastName: string }) =>
  [s.firstName, s.otherNames, s.lastName].filter(Boolean).join(' ');

/** Maps a unique-constraint failure that slipped past the checks (they run under a lock, so this is a backstop). */
export function uniqueViolation(error: unknown, code: string, message: string) {
  if ((error as { code?: string })?.code === 'P2002') return conflict(code, message);
  return error;
}

export const storageUnavailable = () =>
  new ServiceUnavailableException({
    statusCode: 503,
    code: 'STORAGE_UNAVAILABLE',
    message: 'File storage is unavailable. Try again shortly.',
  });

/** Staff-side writes: the school's configuration lock (so teaching, departments and staff serialise together) plus audit helpers. */
@Injectable()
export class StaffSupport {
  readonly logger = new Logger('Staff');

  constructor(
    readonly prisma: PrismaService,
    readonly config: SchoolConfigService,
    readonly storage: DocumentStorage,
  ) {}

  write<T>(schoolId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.config.write(schoolId, work);
  }

  record(
    tx: Prisma.TransactionClient,
    type: (typeof STAFF_EVENT_TYPES)[number],
    schoolId: string,
    actorUserId: string,
    metadata: Record<string, Prisma.InputJsonValue | null>,
  ) {
    return this.config.record(tx, type, schoolId, actorUserId, metadata);
  }

  /** Best effort: an object no row refers to is unreachable. */
  async discard(key: string) {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn(`Could not remove an unused object: ${(error as Error).message}`);
    }
  }
}

export { csvCell } from '../data/csv.js';
