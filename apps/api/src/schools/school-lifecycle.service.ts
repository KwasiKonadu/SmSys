import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { SchoolStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SCHOOL_ADMIN_ROLE_KEY, SchoolRolesService } from './school-roles.service.js';
import { configurationItems } from './setup-items.js';
import { announce } from '../notifications/announce.js';

/** The only moves between states. Anything else is refused. */
export const TRANSITIONS: Record<SchoolStatus, readonly SchoolStatus[]> = {
  APPROVED: ['SETUP_IN_PROGRESS', 'SUSPENDED'],
  SETUP_IN_PROGRESS: ['OPERATIONAL', 'SUSPENDED'],
  OPERATIONAL: ['SUSPENDED'],
  // Reactivation returns to the state before suspension, whatever it was.
  SUSPENDED: ['APPROVED', 'SETUP_IN_PROGRESS', 'OPERATIONAL'],
};

export interface SetupChecklist {
  complete: boolean;
  items: SetupItem[];
}

export interface SetupItem {
  key: string;
  label: string;
  complete: boolean;
  /** Required items must be complete before the school can become operational. */
  required: boolean;
  /** What is still needed, or a note on why the item is complete. */
  detail?: string;
}

/**
 * Moves approved schools between lifecycle states, in a transaction with its
 * audit event, and refuses invalid or concurrent changes. Callers must already
 * be authorised.
 */
@Injectable()
export class SchoolLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly roles: SchoolRolesService,
  ) {}

  /** What must be true before a school can become operational. */
  async checklist(schoolId: string, tx: Prisma.TransactionClient = this.prisma): Promise<SetupChecklist> {
    const school = await tx.school.findUnique({
      where: { id: schoolId },
      select: { primaryAdministratorUserId: true },
    });
    if (!school) throw new NotFoundException('School not found');

    const administrator = school.primaryAdministratorUserId
      ? await tx.schoolMembership.findFirst({
          where: {
            schoolId,
            userId: school.primaryAdministratorUserId,
            status: 'ACTIVE',
            roleAssignments: { some: { schoolRole: { key: SCHOOL_ADMIN_ROLE_KEY } } },
          },
          select: { id: true },
        })
      : null;

    const items = [
      {
        key: 'primary_administrator_active',
        label: 'The primary administrator has taken up the school',
        complete: administrator !== null,
        required: true,
      },
      {
        key: 'administrator_role_current',
        label: 'The administrator role holds every current school permission',
        complete: await this.roles.isCurrent(tx, schoolId),
        required: true,
      },
      ...(await configurationItems(tx, schoolId)),
    ];
    return { complete: items.every((i) => i.complete || !i.required), items };
  }

  /** The administrator's access begins: an approved school enters setup. */
  async onAdministratorActive(tx: Prisma.TransactionClient, schoolId: string, userId: string) {
    const school = await tx.school.findUniqueOrThrow({
      where: { id: schoolId },
      select: { status: true, statusBeforeSuspension: true },
    });
    await tx.school.update({ where: { id: schoolId }, data: { primaryAdministratorUserId: userId } });

    if (school.status === 'APPROVED') {
      await this.change(tx, schoolId, 'SETUP_IN_PROGRESS', userId, ['APPROVED'], 'Primary administrator took up the school');
      // A school the platform added itself is in use straight away: nothing was submitted for review, and
      // its administrator fills in settings and classes as they need them.
      const added = await tx.schoolRegistration.count({ where: { schoolId, createdByPlatform: true, submissions: { none: {} } } });
      if (added > 0) await this.change(tx, schoolId, 'OPERATIONAL', userId, ['SETUP_IN_PROGRESS'], 'Added by the platform');
    } else if (school.status === 'SUSPENDED' && school.statusBeforeSuspension === 'APPROVED') {
      await tx.school.update({ where: { id: schoolId }, data: { statusBeforeSuspension: 'SETUP_IN_PROGRESS' } });
    }
  }

  startSetup(schoolId: string, actorUserId: string) {
    return this.prisma.$transaction((tx) => this.change(tx, schoolId, 'SETUP_IN_PROGRESS', actorUserId, ['APPROVED']));
  }

  /** Setup is complete: the school becomes operational. */
  markOperational(schoolId: string, actorUserId: string, reason?: string) {
    return this.prisma.$transaction(async (tx) => {
      const checklist = await this.checklist(schoolId, tx);
      if (!checklist.complete) {
        throw new ConflictException({
          statusCode: 409,
          message: 'Setup is not complete',
          code: 'SETUP_INCOMPLETE',
          missing: checklist.items.filter((i) => i.required && !i.complete).map((i) => i.key),
        });
      }
      return this.change(tx, schoolId, 'OPERATIONAL', actorUserId, ['SETUP_IN_PROGRESS'], reason);
    });
  }

  suspend(schoolId: string, actorUserId: string, reason: string) {
    return this.prisma.$transaction((tx) =>
      this.change(tx, schoolId, 'SUSPENDED', actorUserId, ['APPROVED', 'SETUP_IN_PROGRESS', 'OPERATIONAL'], reason),
    );
  }

  /** Restores the school to the state it was suspended from. */
  reactivate(schoolId: string, actorUserId: string, reason?: string) {
    return this.prisma.$transaction(async (tx) => {
      const school = await tx.school.findUnique({
        where: { id: schoolId },
        select: { status: true, statusBeforeSuspension: true },
      });
      if (!school) throw new NotFoundException('School not found');
      if (school.status !== 'SUSPENDED') this.refuse(school.status, 'reactivated');
      return this.change(
        tx,
        schoolId,
        school.statusBeforeSuspension ?? 'SETUP_IN_PROGRESS',
        actorUserId,
        ['SUSPENDED'],
        reason,
      );
    });
  }

  private refuse(from: SchoolStatus, action: string): never {
    throw new ConflictException({
      statusCode: 409,
      message: `A school that is ${from.toLowerCase().replaceAll('_', ' ')} cannot be ${action}`,
      code: 'INVALID_TRANSITION',
      from,
    });
  }

  private async change(
    tx: Prisma.TransactionClient,
    schoolId: string,
    to: SchoolStatus,
    actorUserId: string,
    /** The states this particular action may start from, within what TRANSITIONS allows at all. */
    allowedFrom: readonly SchoolStatus[],
    reason?: string,
  ) {
    const school = await tx.school.findUnique({ where: { id: schoolId }, select: { status: true } });
    if (!school) throw new NotFoundException('School not found');
    const from = school.status;
    if (!allowedFrom.includes(from) || !TRANSITIONS[from].includes(to)) {
      throw new ConflictException({
        statusCode: 409,
        message: `A school cannot move from ${from} to ${to}`,
        code: 'INVALID_TRANSITION',
        from,
        to,
      });
    }

    // Only one of two concurrent changes from the same state can win.
    const { count } = await tx.school.updateMany({
      where: { id: schoolId, status: from },
      data: {
        status: to,
        statusReason: reason ?? null,
        statusChangedAt: new Date(),
        statusBeforeSuspension: to === 'SUSPENDED' ? from : null,
      },
    });
    if (count !== 1) {
      throw new ConflictException({
        statusCode: 409,
        message: 'The school was changed by someone else; reload and retry',
        code: 'CONCURRENT_CHANGE',
      });
    }

    await this.audit.record(
      {
        type: 'SCHOOL_STATUS_CHANGED',
        actorUserId,
        schoolId,
        metadata: { from, to, ...(reason ? { reason } : {}) },
      },
      tx,
    );
    if (to === 'SUSPENDED' || from === 'SUSPENDED') {
      await announce(tx, [{ schoolId, type: 'school.status_changed', dedupeKey: `school.status:${randomUUID()}`, actorUserId, vars: { school_status: to.toLowerCase().replaceAll('_', ' ') } }]);
    }
    return { status: to };
  }
}
