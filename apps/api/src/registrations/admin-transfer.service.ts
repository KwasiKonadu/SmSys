import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountMail } from '../auth/account-mail.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuditEventType } from '../generated/prisma/enums.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SchoolRolesService } from '../schools/school-roles.service.js';

export const TRANSFER_HOURS = 72;
const conflict = (code: string, message: string) => new ConflictException({ statusCode: 409, code, message });
const notFound = () => new NotFoundException('Transfer not found');

/** Who is acting: the school's primary administrator, or the platform on the school's behalf. */
export interface TransferActor { userId: string; byPlatform: boolean }

/**
 * Moving a school's primary administrator designation. Nothing changes until the recipient, signed in as
 * themselves, accepts; until then the current administrator keeps it. The designation is moved in one
 * transaction with the school row locked, so a school always has exactly one.
 */
@Injectable()
export class AdminTransferService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly roles: SchoolRolesService,
    private readonly mail: AccountMail,
  ) {}

  /** The pending transfer, and who could receive one. */
  async view(schoolId: string, userId: string) {
    await this.expire({ schoolId });
    const school = await this.prisma.school.findUnique({
      where: { id: schoolId },
      select: { name: true, primaryAdministratorUserId: true },
    });
    if (!school) throw new NotFoundException('School not found');
    const members = await this.prisma.schoolMembership.findMany({
      where: { schoolId },
      orderBy: { user: { fullName: 'asc' } },
      select: { id: true, userId: true, status: true, user: { select: { fullName: true, email: true, status: true, emailVerifiedAt: true } } },
    });
    const pending = await this.prisma.primaryAdminTransfer.findFirst({
      where: { schoolId, status: 'PENDING' },
      select: { id: true, toUserId: true, keepAdministratorRole: true, byPlatform: true, createdAt: true, expiresAt: true, toUser: { select: { fullName: true, email: true } } },
    });
    const current = members.find((m) => m.userId === school.primaryAdministratorUserId);
    return {
      primaryAdministrator: current ? { fullName: current.user.fullName, email: current.user.email } : null,
      youArePrimaryAdministrator: school.primaryAdministratorUserId === userId,
      pending: pending && { id: pending.id, to: pending.toUser, keepAdministratorRole: pending.keepAdministratorRole, byPlatform: pending.byPlatform, createdAt: pending.createdAt, expiresAt: pending.expiresAt },
      candidates: members
        .filter((m) => m.userId !== school.primaryAdministratorUserId && m.status === 'ACTIVE' && m.user.status === 'ACTIVE')
        .map((m) => ({ membershipId: m.id, fullName: m.user.fullName, email: m.user.email, emailVerified: !!m.user.emailVerifiedAt })),
    };
  }

  async initiate(schoolId: string, actor: TransferActor, input: { membershipId: string; keepAdministratorRole: boolean }) {
    await this.expire({ schoolId });
    const created = await this.prisma.$transaction(async (tx) => {
      const school = await this.lock(tx, schoolId);
      this.authorise(school, actor);
      const recipient = await this.eligible(tx, schoolId, input.membershipId, school.primaryAdministratorUserId!);
      if (recipient.userId === actor.userId && !actor.byPlatform) throw conflict('SELF_TRANSFER', 'Choose someone else.');
      if (await tx.primaryAdminTransfer.findFirst({ where: { schoolId, status: 'PENDING' }, select: { id: true } })) {
        throw conflict('TRANSFER_PENDING', 'A transfer is already waiting. Cancel it first.');
      }
      const transfer = await tx.primaryAdminTransfer.create({
        data: {
          schoolId,
          fromUserId: school.primaryAdministratorUserId!,
          toUserId: recipient.userId,
          toMembershipId: input.membershipId,
          initiatedByUserId: actor.userId,
          byPlatform: actor.byPlatform,
          keepAdministratorRole: input.keepAdministratorRole,
          expiresAt: new Date(Date.now() + TRANSFER_HOURS * 3_600_000),
        },
        select: { id: true, fromUserId: true, toUserId: true, expiresAt: true, keepAdministratorRole: true },
      });
      await this.record(tx, 'ADMIN_TRANSFER_INITIATED', schoolId, actor, transfer, { expiresAt: transfer.expiresAt.toISOString(), keepAdministratorRole: transfer.keepAdministratorRole });
      return { id: transfer.id, expiresAt: transfer.expiresAt, email: recipient.user.email, schoolName: school.name };
    });
    this.mail.later(() =>
      this.mail.send(created.email, `You have been asked to administer ${created.schoolName}`, `You have been asked to become the primary administrator of ${created.schoolName}. Nothing changes unless you accept. Sign in and open this page within ${TRANSFER_HOURS} hours:\n\n${this.mail.link('/account')}`),
    );
    return { id: created.id, expiresAt: created.expiresAt };
  }

  async cancel(schoolId: string, actor: TransferActor) {
    await this.expire({ schoolId });
    await this.prisma.$transaction(async (tx) => {
      const school = await this.lock(tx, schoolId);
      this.authorise(school, actor);
      const transfer = await tx.primaryAdminTransfer.findFirst({ where: { schoolId, status: 'PENDING' } });
      if (!transfer) throw notFound();
      await this.resolve(tx, transfer.id, 'CANCELLED', actor.userId);
      await this.record(tx, 'ADMIN_TRANSFER_CANCELLED', schoolId, actor, transfer);
    });
  }

  /** Transfers waiting for this person. */
  async mine(userId: string) {
    await this.expire({ toUserId: userId });
    const items = await this.prisma.primaryAdminTransfer.findMany({
      where: { toUserId: userId, status: 'PENDING' },
      select: { id: true, expiresAt: true, school: { select: { name: true } } },
    });
    return { items: items.map((t) => ({ id: t.id, schoolName: t.school.name, expiresAt: t.expiresAt })) };
  }

  async accept(id: string, userId: string) {
    const schoolId = await this.owned(id, userId);
    const done = await this.prisma.$transaction(async (tx) => {
      const school = await this.lock(tx, schoolId);
      const transfer = await tx.primaryAdminTransfer.findFirst({ where: { id, toUserId: userId, status: 'PENDING', expiresAt: { gt: new Date() } } });
      if (!transfer) throw notFound();
      if (school.status === 'SUSPENDED') throw new ForbiddenException({ statusCode: 403, code: 'SCHOOL_SUSPENDED', message: 'This school is suspended' });
      if (school.primaryAdministratorUserId !== transfer.fromUserId) throw conflict('TRANSFER_STALE', 'The administrator has changed since this transfer was made.');
      // Checked again now: they may have been suspended, or changed their address, since it was made.
      await this.eligible(tx, schoolId, transfer.toMembershipId, transfer.fromUserId);
      await this.resolve(tx, transfer.id, 'ACCEPTED', userId);

      const role = await this.roles.ensureAdministratorRole(tx, schoolId);
      await tx.schoolRoleAssignment.upsert({
        where: { membershipId_schoolRoleId: { membershipId: transfer.toMembershipId, schoolRoleId: role.id } },
        create: { schoolId, membershipId: transfer.toMembershipId, schoolRoleId: role.id },
        update: {},
      });
      await tx.school.update({ where: { id: schoolId }, data: { primaryAdministratorUserId: userId } });
      // The previous administrator stays a member; only their administrator role goes, and only if that was chosen.
      if (!transfer.keepAdministratorRole) {
        await tx.schoolRoleAssignment.deleteMany({ where: { schoolId, schoolRoleId: role.id, membership: { userId: transfer.fromUserId } } });
      }
      await this.record(tx, 'ADMIN_TRANSFER_ACCEPTED', schoolId, { userId, byPlatform: false }, transfer, { previousAdministratorKeptRole: transfer.keepAdministratorRole });
      const people = await tx.user.findMany({ where: { id: { in: [transfer.fromUserId, userId] } }, select: { email: true } });
      return { emails: people.map((p) => p.email), schoolName: school.name };
    });
    this.mail.later(async () => {
      for (const email of done.emails) {
        await this.mail.send(email, `${done.schoolName} has a new primary administrator`, `The primary administrator of ${done.schoolName} has changed. If you did not expect this, contact your platform administrator.`);
      }
    });
    return { schoolId };
  }

  async decline(id: string, userId: string) {
    const schoolId = await this.owned(id, userId);
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, schoolId);
      const transfer = await tx.primaryAdminTransfer.findFirst({ where: { id, toUserId: userId, status: 'PENDING' } });
      if (!transfer) throw notFound();
      await this.resolve(tx, id, 'DECLINED', userId);
      await this.record(tx, 'ADMIN_TRANSFER_DECLINED', schoolId, { userId, byPlatform: false }, transfer);
    });
  }

  // --- Internals -------------------------------------------------------------

  /** Another person's transfer looks exactly like one that does not exist. */
  private async owned(id: string, userId: string) {
    await this.expire({ toUserId: userId });
    const transfer = await this.prisma.primaryAdminTransfer.findFirst({ where: { id, toUserId: userId, status: 'PENDING' }, select: { schoolId: true } });
    if (!transfer) throw notFound();
    return transfer.schoolId;
  }

  private async lock(tx: Prisma.TransactionClient, schoolId: string) {
    await tx.$queryRaw`SELECT 1 FROM schools WHERE id = ${schoolId}::uuid FOR UPDATE`;
    const school = await tx.school.findUnique({ where: { id: schoolId }, select: { name: true, status: true, primaryAdministratorUserId: true } });
    if (!school) throw new NotFoundException('School not found');
    return school;
  }

  private authorise(school: { primaryAdministratorUserId: string | null }, actor: TransferActor) {
    if (!school.primaryAdministratorUserId) throw conflict('NO_ADMINISTRATOR', 'This school has no primary administrator yet. Appoint one instead.');
    if (!actor.byPlatform && school.primaryAdministratorUserId !== actor.userId) {
      throw new ForbiddenException({ statusCode: 403, code: 'NOT_PRIMARY_ADMINISTRATOR', message: 'Only the primary administrator can do this.' });
    }
  }

  private async eligible(tx: Prisma.TransactionClient, schoolId: string, membershipId: string, currentUserId: string) {
    const member = await tx.schoolMembership.findFirst({
      where: { id: membershipId, schoolId },
      select: { userId: true, status: true, user: { select: { email: true, status: true, emailVerifiedAt: true } } },
    });
    if (!member) throw new NotFoundException('Member not found');
    if (member.userId === currentUserId) throw conflict('SELF_TRANSFER', 'This person is already the primary administrator.');
    if (member.status !== 'ACTIVE' || member.user.status !== 'ACTIVE') throw conflict('MEMBER_NOT_ACTIVE', 'This person’s access is not active.');
    if (!member.user.emailVerifiedAt) throw conflict('EMAIL_NOT_VERIFIED', 'This person has not verified their email address.');
    return member;
  }

  private async resolve(tx: Prisma.TransactionClient, id: string, status: 'ACCEPTED' | 'DECLINED' | 'CANCELLED' | 'EXPIRED', userId: string | null) {
    const { count } = await tx.primaryAdminTransfer.updateMany({ where: { id, status: 'PENDING' }, data: { status, resolvedAt: new Date(), resolvedByUserId: userId } });
    if (count !== 1) throw notFound();
  }

  /** Expiry is enforced whenever a transfer is read or used, and recorded the first time that happens. */
  private async expire(where: { schoolId?: string; toUserId?: string }) {
    const due = await this.prisma.primaryAdminTransfer.findMany({ where: { ...where, status: 'PENDING', expiresAt: { lte: new Date() } } });
    for (const transfer of due) {
      await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.primaryAdminTransfer.updateMany({ where: { id: transfer.id, status: 'PENDING' }, data: { status: 'EXPIRED', resolvedAt: new Date() } });
        if (count) await this.record(tx, 'ADMIN_TRANSFER_EXPIRED', transfer.schoolId, null, transfer);
      });
    }
  }

  private record(
    tx: Prisma.TransactionClient,
    type: AuditEventType,
    schoolId: string,
    actor: TransferActor | null,
    transfer: { id: string; fromUserId: string; toUserId: string },
    extra: Prisma.InputJsonObject = {},
  ) {
    return this.audit.record(
      { type, schoolId, actorUserId: actor?.userId, userId: transfer.toUserId, metadata: { transferId: transfer.id, previousAdministratorUserId: transfer.fromUserId, newAdministratorUserId: transfer.toUserId, ...(actor?.byPlatform && { byPlatform: true }), ...extra } },
      tx,
    );
  }
}
