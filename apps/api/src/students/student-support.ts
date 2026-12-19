import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { AuditEventType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SchoolConfigService } from '../school-config/config-support.js';
import { DocumentStorage } from '../storage/document-storage.js';

export const STUDENT_EVENT_TYPES = [
  'STUDENT_CHANGED',
  'STUDENT_GUARDIAN_CHANGED',
  'STUDENT_DOCUMENT_CHANGED',
  'STUDENT_ENROLLMENT_CHANGED',
  'STUDENT_PROGRESSION',
] as const satisfies readonly AuditEventType[];

/** Personal details whose values are never copied into the audit log: only that they changed. */
export const SENSITIVE_PERSON_FIELDS = new Set([
  'displayName', 'gender', 'dateOfBirth', 'nationality', 'email', 'phone', 'altPhone', 'addressLine', 'town', 'region',
  'postalAddress', 'occupation', 'previousSchool', 'previousSchoolNotes', 'transferInfo', 'extra', 'note',
]);

export const nameOf = (p: { firstName: string; otherNames?: string | null; lastName: string }) =>
  [p.firstName, p.otherNames, p.lastName].filter(Boolean).join(' ');

/** Writes use the school's configuration lock, so a school's enrolments, years and structure take turns. */
@Injectable()
export class StudentSupport {
  readonly logger = new Logger('Students');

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
    type: (typeof STUDENT_EVENT_TYPES)[number],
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
