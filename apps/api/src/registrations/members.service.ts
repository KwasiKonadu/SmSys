import { holdAccessGrant } from '../access/access-grant-lock.js';
import { randomBytes } from 'node:crypto';
import { ConflictException, Injectable } from '@nestjs/common';
import type { SchoolContext } from '../access/school-context.js';
import { AuditService } from '../audit/audit.service.js';
import { normalizeEmail } from '../auth/email.js';
import { notFound } from '../school-config/config-support.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SchoolRolesService } from '../schools/school-roles.service.js';
import type { AssignableRoleKey } from '../schools/standard-roles.js';
import { hashToken, INVITATION_DAYS } from './invitations.service.js';

const conflict = (code: string, message: string) => new ConflictException({ statusCode: 409, code, message });

/**
 * A school's own people: inviting them, setting their roles and ending their access. The primary
 * administrator and your own membership cannot be changed, so a school is never left with nobody in charge.
 */
@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly roles: SchoolRolesService,
    private readonly audit: AuditService,
  ) {}

  pending(school: SchoolContext) {
    return this.prisma.schoolInvitation
      .findMany({
        where: { schoolId: school.schoolId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
        select: { id: true, fullName: true, email: true, expiresAt: true, schoolRoleId: true },
      })
      .then(async (items) => {
        const names = new Map((await this.prisma.schoolRole.findMany({ where: { schoolId: school.schoolId }, select: { id: true, key: true, name: true } })).map((r) => [r.id, r]));
        return { items: items.map(({ schoolRoleId, ...i }) => ({ ...i, role: { key: names.get(schoolRoleId)!.key, name: names.get(schoolRoleId)!.name } })) };
      });
  }

  /** The token is returned once, to be handed to the person; only its hash is kept. */
  async invite(school: SchoolContext, actorUserId: string, input: { fullName: string; email: string; role: AssignableRoleKey }) {
    const email = normalizeEmail(input.email);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + INVITATION_DAYS * 86_400_000);
    const { schoolId } = school;
    await this.prisma.$transaction(async (tx) => {
      const member = await tx.schoolMembership.findFirst({ where: { schoolId, user: { email } }, select: { id: true } });
      if (member) throw conflict('ALREADY_MEMBER', 'This person already belongs to the school. Change their roles or restore their access instead.');
      const role = await this.roles.ensureRole(tx, schoolId, input.role);
      // One live invitation per address.
      await tx.schoolInvitation.updateMany({ where: { schoolId, email, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      const invitation = await tx.schoolInvitation.create({
        data: { schoolId, email, fullName: input.fullName, schoolRoleId: role.id, tokenHash: hashToken(token), expiresAt, invitedByUserId: actorUserId },
        select: { id: true },
      });
      await this.audit.record({ type: 'SCHOOL_MEMBERSHIP_CHANGED', actorUserId, schoolId, metadata: { action: 'invited', invitationId: invitation.id, role: input.role } }, tx);
    });
    return { email, fullName: input.fullName, invitationToken: token, invitationExpiresAt: expiresAt };
  }

  async revoke(school: SchoolContext, actorUserId: string, id: string) {
    const { schoolId } = school;
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.schoolInvitation.updateMany({ where: { id, schoolId, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      if (!count) throw notFound('Invitation');
      await this.audit.record({ type: 'SCHOOL_MEMBERSHIP_CHANGED', actorUserId, schoolId, metadata: { action: 'invitation_revoked', invitationId: id } }, tx);
    });
  }

  private async changeable(school: SchoolContext, actorUserId: string, membershipId: string) {
    const member = await this.prisma.schoolMembership.findFirst({
      where: { id: membershipId, schoolId: school.schoolId },
      select: { id: true, userId: true, status: true, school: { select: { primaryAdministratorUserId: true } }, roleAssignments: { select: { schoolRole: { select: { key: true } } } } },
    });
    if (!member) throw notFound('Member');
    if (member.userId === actorUserId) throw conflict('OWN_ACCESS', 'You cannot change your own access. Ask another administrator.');
    if (member.userId === member.school.primaryAdministratorUserId) throw conflict('PRIMARY_ADMINISTRATOR', 'The primary administrator’s access cannot be changed here.');
    return member;
  }

  async setRoles(school: SchoolContext, actorUserId: string, membershipId: string, keys: AssignableRoleKey[]) {
    const member = await this.changeable(school, actorUserId, membershipId);
    const { schoolId } = school;
    const wanted = [...new Set(keys)].sort();
    await this.prisma.$transaction(async (tx) => {
      const ids: string[] = [];
      for (const key of wanted) ids.push((await this.roles.ensureRole(tx, schoolId, key)).id);
      await tx.schoolRoleAssignment.deleteMany({ where: { membershipId, schoolId, schoolRoleId: { notIn: ids } } });
      await tx.schoolRoleAssignment.createMany({ data: ids.map((schoolRoleId) => ({ schoolId, membershipId, schoolRoleId })), skipDuplicates: true });
      await this.audit.record(
        { type: 'SCHOOL_MEMBERSHIP_CHANGED', userId: member.userId, actorUserId, schoolId, metadata: { action: 'roles_changed', membershipId, from: member.roleAssignments.map((a) => a.schoolRole.key).sort(), to: wanted } },
        tx,
      );
    });
  }

  /** Takes effect on the person's next request: every school route checks the membership. */
  async setStatus(school: SchoolContext, actorUserId: string, membershipId: string, status: 'ACTIVE' | 'SUSPENDED' | 'ENDED') {
    const member = await this.changeable(school, actorUserId, membershipId);
    if (member.status === status) return;
    await this.prisma.$transaction(async (tx) => {
      await holdAccessGrant(tx, school.schoolId);
      await tx.schoolMembership.update({ where: { id: membershipId }, data: { status } });
      await this.audit.record(
        { type: 'SCHOOL_MEMBERSHIP_CHANGED', userId: member.userId, actorUserId, schoolId: school.schoolId, metadata: { action: 'status_changed', membershipId, from: member.status, to: status } },
        tx,
      );
    });
  }
}
