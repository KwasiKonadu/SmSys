import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuthorizationService } from '../access/authorization.service.js';
import { AttendancePermissions as P } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import { Prisma } from '../generated/prisma/client.js';
import type { AuditEventType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { nameKeyOf } from '../registrations/registration-catalogue.js';
import { SchoolConfigService } from '../school-config/config-support.js';
import { announce } from '../notifications/announce.js';
import { schoolDate } from '../school-config/business-date.js';

export const ATTENDANCE_EVENT_TYPES = [
  'ATTENDANCE_CONFIGURATION_CHANGED', 'ATTENDANCE_REGISTER_CREATED', 'ATTENDANCE_MARKED', 'ATTENDANCE_REGISTER_SUBMITTED',
  'ATTENDANCE_CORRECTED', 'ATTENDANCE_REGISTER_REOPENED', 'ATTENDANCE_EXPORTED',
] as const satisfies readonly AuditEventType[];

/** Registers whose figures count: submitted ones, and reopened ones (their last submitted figures still stand). */
export const COUNTED = Prisma.sql`r.status IN ('SUBMITTED', 'REOPENED')`;

export const DEFAULT_STATUSES = [
  { name: 'Present', countsAs: 'PRESENT' },
  { name: 'Absent', countsAs: 'ABSENT' },
  { name: 'Late', countsAs: 'PRESENT' },
  { name: 'Excused', countsAs: 'EXCLUDED' },
] as const;

/** What happened in a register, announced in the same transaction as the change. */
export type AttendanceEvent =
  | { type: 'attendance.absent'; schoolId: string; registerId: string; studentId: string; enrollmentId: string; date: string; status: string; unitId: string }
  | { type: 'attendance.submitted'; schoolId: string; registerId: string; unitId: string; date: string; submittedByUserId: string }
  | { type: 'attendance.corrected'; schoolId: string; registerId: string; studentId: string; enrollmentId: string; previous: string | null; next: string; correctedByUserId: string; unitId: string; date: string };

export interface Scope {
  /** Every class of the school. */
  all: boolean;
  userId: string;
  permissions: Set<string>;
}

/** Attendance writes use the school's configuration lock, so a school's registers take turns. */
@Injectable()
export class AttendanceSupport {
  constructor(
    readonly prisma: PrismaService,
    readonly config: SchoolConfigService,
    readonly authorization: AuthorizationService,
  ) {}

  write<T>(schoolId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.config.write(schoolId, work);
  }

  record(tx: Prisma.TransactionClient, type: (typeof ATTENDANCE_EVENT_TYPES)[number], schoolId: string, actorUserId: string, metadata: Record<string, Prisma.InputJsonValue | null>) {
    return this.config.record(tx, type, schoolId, actorUserId, metadata);
  }

  async scopeOf(school: SchoolContext): Promise<Scope> {
    const permissions = (await this.authorization.getSchoolPermissions(school)) as Set<string>;
    return { all: permissions.has(P.SCOPE_ALL), userId: school.userId, permissions };
  }

  /**
   * The classes a person without the all-classes permission may work with: those their linked staff record
   * teaches. A staff designation alone grants nothing; only an existing teaching assignment does. With a date,
   * only assignments covering that date count.
   */
  async teachingScope(client: Prisma.TransactionClient | PrismaService, schoolId: string, userId: string, on?: Date) {
    const day = on ?? (await schoolDate(client, schoolId));
    const rows = await client.teachingAssignment.findMany({
      where: {
        schoolId, staff: { userId, status: 'ACTIVE' },
        startedOn: on ? { lte: day } : undefined,
        OR: [{ endedOn: null }, { endedOn: { gte: day } }],
      },
      select: { unitId: true, academicYearId: true },
    });
    return rows;
  }

  /** Whether the person may work with this class, in this year, on this date. */
  async canWorkWith(client: Prisma.TransactionClient | PrismaService, schoolId: string, scope: Scope, unitId: string, academicYearId: string, on: Date) {
    if (scope.all) return true;
    return (await this.teachingScope(client, schoolId, scope.userId, on)).some((a) => a.unitId === unitId && a.academicYearId === academicYearId);
  }

  /** The class ids a person is limited to for lists and reports, or null when they may see every class. */
  async limitedUnits(client: Prisma.TransactionClient | PrismaService, schoolId: string, scope: Scope) {
    if (scope.all) return null;
    return [...new Set((await this.teachingScope(client, schoolId, scope.userId)).map((a) => a.unitId))];
  }

  nameKey(name: string) {
    return nameKeyOf(name);
  }

  /** The school's attendance settings and standard statuses, created the first time they are needed. */
  async ensureDefaults(tx: Prisma.TransactionClient, schoolId: string) {
    await tx.attendanceSettings.createMany({ data: [{ schoolId }], skipDuplicates: true });
    if ((await tx.attendanceStatus.count({ where: { schoolId } })) === 0) {
      await tx.attendanceStatus.createMany({
        data: DEFAULT_STATUSES.map((s, i) => ({ schoolId, name: s.name, nameKey: nameKeyOf(s.name), countsAs: s.countsAs, sortOrder: i + 1 })),
        skipDuplicates: true,
      });
    }
  }
}

/** Stores the events for notification, with the change that caused them. */
export async function announceAttendance(tx: Prisma.TransactionClient, className: string, events: AttendanceEvent[]) {
  await announce(tx, events.map((e) => {
    const vars = { class_name: className, date: e.date };
    const refs = { registerId: e.registerId };
    if (e.type === 'attendance.submitted') return { schoolId: e.schoolId, type: 'attendance.register_submitted' as const, dedupeKey: `attendance.submitted:${e.registerId}:${randomUUID()}`, actorUserId: e.submittedByUserId, unitId: e.unitId, vars, refs };
    const shared = { schoolId: e.schoolId, studentId: e.studentId, unitId: e.unitId, vars, refs };
    // Marking the same student absent on the same register twice is one absence.
    return e.type === 'attendance.absent'
      ? { ...shared, type: e.type, dedupeKey: `attendance.absent:${e.registerId}:${e.studentId}` }
      : { ...shared, type: e.type, dedupeKey: `attendance.corrected:${e.registerId}:${e.studentId}:${randomUUID()}`, actorUserId: e.correctedByUserId };
  }));
}
