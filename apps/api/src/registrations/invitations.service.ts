import { holdAccessGrant } from '../access/access-grant-lock.js';
import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountService } from '../auth/account.service.js';
import { AuditService } from '../audit/audit.service.js';
import { checkPasswordPolicy, PasswordService } from '../auth/password.service.js';
import { normalizeEmail } from '../auth/email.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SchoolLifecycleService } from '../schools/school-lifecycle.service.js';
import { SCHOOL_ADMIN_ROLE_KEY, SchoolRolesService } from '../schools/school-roles.service.js';
import type { PrimaryAdministratorChoice } from './registration-schemas.js';

export const INVITATION_DAYS = 14;
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const NOT_VALID = 'This invitation is not valid or has expired';

export interface Appointment {
  /** `active` when the person already holds the school; `invited` when they must accept. */
  state: 'active' | 'invited';
  userId?: string;
  email: string;
  fullName: string;
  /** Shown once to the platform administrator, to pass to the invitee. */
  invitationToken?: string;
  invitationExpiresAt?: Date;
}

/**
 * Appoints a school's primary administrator using the existing users,
 * memberships and school roles. Someone who is already signed in as the
 * registrant is appointed directly. Anyone else receives a one-time token: it
 * binds the role to the person the platform meant, so registering an account
 * with someone else's email address does not gain their role.
 */
@Injectable()
export class InvitationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly roles: SchoolRolesService,
    private readonly lifecycle: SchoolLifecycleService,
    private readonly passwords: PasswordService,
    private readonly accounts: AccountService,
  ) {}

  /** Appoints within the caller's transaction, so approval and appointment succeed or fail together. */
  async appoint(
    tx: Prisma.TransactionClient,
    params: {
      schoolId: string;
      registrationId: string | null;
      registrantUserId: string | null;
      choice: PrimaryAdministratorChoice;
      actorUserId: string;
    },
  ): Promise<Appointment> {
    const { schoolId, choice, actorUserId } = params;
    const role = await this.roles.ensureAdministratorRole(tx, schoolId);

    let person: { fullName: string; email: string; userId: string | null };
    if (choice.kind === 'registrant') {
      if (!params.registrantUserId) {
        throw new BadRequestException({
          statusCode: 400,
          code: 'NO_REGISTRANT_ACCOUNT',
          message: 'This registration was created by the platform and has no registrant account; name the administrator',
        });
      }
      const user = await tx.user.findUniqueOrThrow({
        where: { id: params.registrantUserId },
        select: { id: true, fullName: true, email: true },
      });
      person = { fullName: user.fullName, email: user.email, userId: user.id };
    } else {
      const email = normalizeEmail(choice.email);
      // The registrant naming themselves again is still the registrant.
      const registrant = params.registrantUserId
        ? await tx.user.findUnique({ where: { id: params.registrantUserId }, select: { id: true, email: true, fullName: true } })
        : null;
      person =
        registrant && registrant.email === email
          ? { fullName: registrant.fullName, email, userId: registrant.id }
          : { fullName: choice.fullName, email, userId: null };
    }

    // A new appointment replaces any invitation still waiting.
    await tx.schoolInvitation.updateMany({
      where: { schoolId, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    if (person.userId) {
      await this.assignSchool(tx, person.userId, schoolId);
      await this.grant(tx, schoolId, person.userId, role.id);
      await this.audit.record(
        {
          type: 'PRIMARY_ADMIN_APPOINTED',
          userId: person.userId,
          actorUserId,
          schoolId,
          registrationId: params.registrationId,
          metadata: { method: 'registrant', status: 'active' },
        },
        tx,
      );
      return { state: 'active', email: person.email, fullName: person.fullName, userId: person.userId };
    }

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60_000);
    const invitation = await tx.schoolInvitation.create({
      data: {
        schoolId,
        email: person.email,
        fullName: person.fullName,
        schoolRoleId: role.id,
        tokenHash: hashToken(token),
        expiresAt,
        invitedByUserId: actorUserId,
      },
      select: { id: true },
    });
    await this.audit.record(
      {
        type: 'PRIMARY_ADMIN_APPOINTED',
        actorUserId,
        schoolId,
        registrationId: params.registrationId,
        metadata: { method: 'invitation', status: 'invited', invitationId: invitation.id, expiresAt: expiresAt.toISOString() },
      },
      tx,
    );
    return {
      state: 'invited',
      email: person.email,
      fullName: person.fullName,
      invitationToken: token,
      invitationExpiresAt: expiresAt,
    };
  }

  /** Appoints (or re-appoints) after approval, while nobody has yet taken up the school. */
  async appointForSchool(schoolId: string, choice: PrimaryAdministratorChoice, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      const school = await tx.school.findUnique({
        where: { id: schoolId },
        select: { primaryAdministratorUserId: true, registration: { select: { id: true, registrantUserId: true } } },
      });
      if (!school) throw new NotFoundException('School not found');
      if (school.primaryAdministratorUserId) {
        throw new ConflictException({
          statusCode: 409,
          code: 'ADMINISTRATOR_ALREADY_APPOINTED',
          message: 'This school already has a primary administrator',
        });
      }
      return this.appoint(tx, {
        schoolId,
        registrationId: school.registration?.id ?? null,
        registrantUserId: school.registration?.registrantUserId ?? null,
        choice,
        actorUserId,
      });
    });
  }

  /**
   * The platform's way into a school whose administrators are all unavailable: an ordinary invitation to the
   * administrator role. It gives nothing until taken up by a verified account, and does not move the primary
   * designation; that is still a transfer the recipient accepts.
   */
  async inviteRecoveryAdministrator(schoolId: string, actorUserId: string, input: { fullName: string; email: string }) {
    const email = normalizeEmail(input.email);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60_000);
    await this.prisma.$transaction(async (tx) => {
      const school = await tx.school.findUnique({ where: { id: schoolId }, select: { primaryAdministratorUserId: true } });
      if (!school) throw new NotFoundException('School not found');
      if (!school.primaryAdministratorUserId) {
        throw new ConflictException({ statusCode: 409, code: 'NO_ADMINISTRATOR', message: 'This school has no primary administrator yet. Appoint one instead.' });
      }
      if (await tx.schoolMembership.findFirst({ where: { schoolId, user: { email } }, select: { id: true } })) {
        throw new ConflictException({ statusCode: 409, code: 'ALREADY_MEMBER', message: 'This person already belongs to the school. Transfer administration to them.' });
      }
      const role = await this.roles.ensureAdministratorRole(tx, schoolId);
      await tx.schoolInvitation.updateMany({ where: { schoolId, email, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      const invitation = await tx.schoolInvitation.create({
        data: { schoolId, email, fullName: input.fullName, schoolRoleId: role.id, tokenHash: hashToken(token), expiresAt, invitedByUserId: actorUserId },
        select: { id: true },
      });
      await this.audit.record({ type: 'SCHOOL_MEMBERSHIP_CHANGED', actorUserId, schoolId, metadata: { action: 'recovery_administrator_invited', invitationId: invitation.id } }, tx);
    });
    return { email, fullName: input.fullName, invitationToken: token, invitationExpiresAt: expiresAt };
  }

  /** What a token holder is being invited to. Gives nothing away for a bad token. */
  async inspect(token: string) {
    const invitation = await this.findUsable(this.prisma, token);
    const existing = await this.prisma.user.findFirst({ where: { email: invitation.email, schoolId: invitation.schoolId }, select: { id: true } });
    return {
      schoolName: invitation.school.name,
      schoolSlug: invitation.school.slug,
      fullName: invitation.fullName,
      email: invitation.email,
      accountExists: existing !== null,
      /** False for someone joining a school that already has its primary administrator. */
      appointsAdministrator: await this.appointsPrimary(this.prisma, invitation),
      role: (await this.prisma.schoolRole.findUniqueOrThrow({ where: { id: invitation.schoolRoleId }, select: { name: true } })).name,
      expiresAt: invitation.expiresAt,
    };
  }

  /** The invitee has no account yet: they set a password and take up the school. */
  async activate(token: string, password: string) {
    const problem = checkPasswordPolicy(password);
    if (problem) throw new BadRequestException(problem);
    const passwordHash = await this.passwords.hash(password);

    const created = await this.prisma.$transaction(async (tx) => {
      const invitation = await this.findUsable(tx, token);
      if (await tx.user.findFirst({ where: { email: invitation.email, schoolId: invitation.schoolId }, select: { id: true } })) {
        throw new ConflictException({
          statusCode: 409,
          code: 'ACCOUNT_EXISTS',
          message: 'An account already exists for this email address. Sign in, then accept the invitation.',
        });
      }
      // Invitation tokens are handed over by a person, so holding one proves nothing about the address: the
      // account is unverified until its holder follows a link sent there.
      const user = await tx.user.create({
        data: { fullName: invitation.fullName, email: invitation.email, passwordHash, schoolId: invitation.schoolId },
        select: { id: true },
      });
      await this.audit.record(
        { type: 'ACCOUNT_CREATED', userId: user.id, schoolId: invitation.schoolId, metadata: { via: 'invitation' } },
        tx,
      );
      await this.takeUp(tx, invitation, user.id);
      return { schoolId: invitation.schoolId, userId: user.id };
    });
    this.accounts.welcome(created.userId);
    const { slug } = await this.prisma.school.findUniqueOrThrow({ where: { id: created.schoolId }, select: { slug: true } });
    return { schoolId: created.schoolId, slug };
  }

  /** The invitee already has an account at this school, which must be the one the invitation names. */
  async accept(token: string, user: { id: string; email: string }) {
    return this.prisma.$transaction(async (tx) => {
      const invitation = await this.findUsable(tx, token);
      // Not the invited person, or their account at another school: indistinguishable from a bad token.
      const account = await tx.user.findUnique({ where: { id: user.id }, select: { schoolId: true } });
      if (invitation.email !== user.email || account?.schoolId !== invitation.schoolId) throw new NotFoundException(NOT_VALID);
      await this.takeUp(tx, invitation, user.id);
      return { schoolId: invitation.schoolId };
    });
  }

  // --- Internals -------------------------------------------------------------

  private async findUsable(client: Prisma.TransactionClient | PrismaService, token: string) {
    const invitation = await client.schoolInvitation.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { school: { select: { name: true, slug: true } } },
    });
    if (!invitation || invitation.acceptedAt || invitation.revokedAt || invitation.expiresAt <= new Date()) {
      throw new NotFoundException(NOT_VALID);
    }
    return invitation;
  }

  /** Whether taking this up makes someone the school's primary administrator: the first to administer it. */
  private async appointsPrimary(tx: Prisma.TransactionClient, invitation: { schoolId: string; schoolRoleId: string }) {
    const school = await tx.school.findUniqueOrThrow({ where: { id: invitation.schoolId }, select: { primaryAdministratorUserId: true } });
    if (school.primaryAdministratorUserId !== null) return false;
    const role = await tx.schoolRole.findUniqueOrThrow({ where: { id: invitation.schoolRoleId }, select: { key: true } });
    return role.key === SCHOOL_ADMIN_ROLE_KEY;
  }

  private async takeUp(
    tx: Prisma.TransactionClient,
    invitation: { id: string; schoolId: string; schoolRoleId: string },
    userId: string,
  ) {
    await holdAccessGrant(tx, invitation.schoolId);
    // The first of two concurrent acceptances wins.
    const { count } = await tx.schoolInvitation.updateMany({
      where: { id: invitation.id, acceptedAt: null, revokedAt: null },
      data: { acceptedAt: new Date(), acceptedByUserId: userId },
    });
    if (count !== 1) throw new NotFoundException(NOT_VALID);
    await this.join(tx, invitation, userId);
    // Without an email service nobody could ever verify, so access does not wait for it. With one, it does.
    if (!this.accounts.canVerifyEmail) {
      await tx.schoolMembership.update({ where: { userId_schoolId: { userId, schoolId: invitation.schoolId } }, data: { requiresVerifiedEmail: false } });
    }
  }

  private async join(tx: Prisma.TransactionClient, invitation: { id: string; schoolId: string; schoolRoleId: string }, userId: string) {
    if (await this.appointsPrimary(tx, invitation)) {
      await this.grant(tx, invitation.schoolId, userId, invitation.schoolRoleId);
      await this.audit.record({ type: 'PRIMARY_ADMIN_ACCEPTED', userId, schoolId: invitation.schoolId, metadata: { invitationId: invitation.id } }, tx);
      return;
    }
    const { id: membershipId } = await tx.schoolMembership.upsert({
      where: { userId_schoolId: { userId, schoolId: invitation.schoolId } },
      create: { userId, schoolId: invitation.schoolId, status: 'ACTIVE' },
      update: { status: 'ACTIVE' },
      select: { id: true },
    });
    await tx.schoolRoleAssignment.upsert({
      where: { membershipId_schoolRoleId: { membershipId, schoolRoleId: invitation.schoolRoleId } },
      create: { schoolId: invitation.schoolId, membershipId, schoolRoleId: invitation.schoolRoleId },
      update: {},
    });
    await this.audit.record({ type: 'SCHOOL_MEMBERSHIP_CHANGED', userId, schoolId: invitation.schoolId, metadata: { action: 'joined', membershipId, invitationId: invitation.id } }, tx);
  }

  /**
   * An applicant's account becomes the school's account when the school becomes theirs. An account that already
   * belongs elsewhere stays there: that person needs a separate one, so they are not the registrant here.
   */
  private async assignSchool(tx: Prisma.TransactionClient, userId: string, schoolId: string) {
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { schoolId: true, email: true, platformRoleAssignments: { select: { id: true } } } });
    if (user.schoolId === schoolId) return;
    const taken =
      user.schoolId !== null ||
      user.platformRoleAssignments.length > 0 ||
      (await tx.user.findFirst({ where: { email: user.email, schoolId }, select: { id: true } })) !== null;
    if (taken) {
      throw new ConflictException({
        statusCode: 409,
        code: 'REGISTRANT_UNAVAILABLE',
        message: 'The registrant\'s account cannot administer this school. Name the administrator instead.',
      });
    }
    await tx.user.update({ where: { id: userId }, data: { schoolId } });
  }

  /** An ACTIVE membership with the administrator role, and the school starts its setup. */
  private async grant(tx: Prisma.TransactionClient, schoolId: string, userId: string, schoolRoleId: string) {
    const membership = await tx.schoolMembership.upsert({
      where: { userId_schoolId: { userId, schoolId } },
      create: { userId, schoolId, status: 'ACTIVE' },
      update: { status: 'ACTIVE' },
      select: { id: true },
    });
    await tx.schoolRoleAssignment.upsert({
      where: { membershipId_schoolRoleId: { membershipId: membership.id, schoolRoleId } },
      create: { schoolId, membershipId: membership.id, schoolRoleId },
      update: {},
    });
    await this.lifecycle.onAdministratorActive(tx, schoolId, userId);
  }
}
