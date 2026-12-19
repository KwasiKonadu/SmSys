import { chooseSlug } from '../schools/slug.js';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { RegistrationStatus, SubmissionOutcome } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { InvitationsService } from './invitations.service.js';
import type { PrimaryAdministratorChoice } from './registration-schemas.js';
import { RegistrationsService } from './registrations.service.js';
import { announce } from '../notifications/announce.js';

/**
 * The platform's side of the lifecycle: taking a registration for review,
 * verifying identifiers, and deciding. Every change of status is conditional
 * on the status it was read in, inside one transaction with its audit event,
 * so concurrent reviewers cannot both decide.
 */
@Injectable()
export class RegistrationReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly registrations: RegistrationsService,
    private readonly invitations: InvitationsService,
  ) {}

  /** A reviewer takes a submitted registration. */
  startReview(id: string, reviewerUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, id, ['SUBMITTED'], 'IN_REVIEW', { reviewerUserId });
      await this.audit.record({ type: 'REGISTRATION_REVIEW_STARTED', actorUserId: reviewerUserId, registrationId: id }, tx);
    });
  }

  /** Records the outcome of checking one identifier against its issuer. */
  verifyIdentifier(
    registrationId: string,
    identifierId: string,
    reviewerUserId: string,
    result: { status: 'VERIFIED' | 'REJECTED' | 'UNVERIFIED'; note?: string },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const registration = await tx.schoolRegistration.findUnique({ where: { id: registrationId }, select: { status: true } });
      if (!registration) throw new NotFoundException('Registration not found');
      if (registration.status !== 'IN_REVIEW') {
        throw new ConflictException({ statusCode: 409, code: 'NOT_IN_REVIEW', message: 'Start the review before verifying identifiers' });
      }
      const { count } = await tx.registrationIdentifier.updateMany({
        where: { id: identifierId, registrationId },
        data: {
          status: result.status,
          note: result.note ?? null,
          verifiedByUserId: result.status === 'UNVERIFIED' ? null : reviewerUserId,
          verifiedAt: result.status === 'UNVERIFIED' ? null : new Date(),
        },
      });
      if (count !== 1) throw new NotFoundException('Identifier not found');
      await this.audit.record(
        {
          type: 'REGISTRATION_IDENTIFIER_VERIFIED',
          actorUserId: reviewerUserId,
          registrationId,
          metadata: { identifierId, status: result.status, ...(result.note ? { note: result.note } : {}) },
        },
        tx,
      );
    });
  }

  /** Sends the registration back to the registrant to correct, with the reason. */
  returnForCorrection(id: string, reviewerUserId: string, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, id, ['SUBMITTED', 'IN_REVIEW'], 'RETURNED', { reviewerUserId, decisionReason: reason, decidedAt: new Date() });
      await this.closeSubmission(tx, id, 'RETURNED', reviewerUserId, reason);
      await this.audit.record(
        { type: 'REGISTRATION_RETURNED', actorUserId: reviewerUserId, registrationId: id, metadata: { reason } },
        tx,
      );
    });
  }

  /** A final refusal. The identifiers and name are released so a new registration can be made. */
  reject(id: string, reviewerUserId: string, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, id, ['SUBMITTED', 'IN_REVIEW'], 'REJECTED', {
        reviewerUserId,
        decisionReason: reason,
        decidedAt: new Date(),
        liveKey: null,
      });
      await tx.registrationIdentifier.updateMany({
        where: { registrationId: id },
        data: { liveKey: null, releasedAt: new Date() },
      });
      await this.closeSubmission(tx, id, 'REJECTED', reviewerUserId, reason);
      await this.audit.record(
        { type: 'REGISTRATION_REJECTED', actorUserId: reviewerUserId, registrationId: id, metadata: { reason } },
        tx,
      );
    });
  }

  /**
   * What stands between a registration and approval. Reviewers see this before
   * deciding, and `approve` refuses while it is not empty.
   */
  blockers(registration: Awaited<ReturnType<RegistrationsService['load']>>) {
    const blockers: string[] = [];
    if (registration.status !== 'IN_REVIEW') blockers.push('status');
    for (const type of this.registrations.unacceptedRequiredDocuments(registration)) {
      blockers.push(`documents.${type}`);
    }
    if (registration.identifiers.some((i) => i.status === 'REJECTED')) blockers.push('identifiers.rejected');
    return blockers;
  }

  /**
   * Approves, creates the school with its administrator role, and appoints the
   * primary administrator, all in one transaction: if any step fails nothing
   * is approved.
   */
  approve(id: string, reviewerUserId: string, choice: PrimaryAdministratorChoice, note?: string) {
    return this.prisma.$transaction(async (tx) => {
      const registration = await this.registrations.load(id, { userId: reviewerUserId, scope: 'platform' }, tx);
      const blockers = this.blockers(registration);
      if (blockers.length > 0) {
        throw new ConflictException({
          statusCode: 409,
          code: 'APPROVAL_BLOCKED',
          message: 'The registration cannot be approved yet',
          blockers,
        });
      }

      const school = await tx.school.create({ data: { name: registration.name!, slug: await chooseSlug(tx, registration.name!) }, select: { id: true } });
      await this.move(tx, id, ['IN_REVIEW'], 'APPROVED', {
        reviewerUserId,
        decisionReason: note ?? null,
        decidedAt: new Date(),
        schoolId: school.id,
      });
      await this.closeSubmission(tx, id, 'APPROVED', reviewerUserId, note);
      await this.audit.record(
        {
          type: 'REGISTRATION_APPROVED',
          actorUserId: reviewerUserId,
          registrationId: id,
          schoolId: school.id,
          metadata: note ? { note } : undefined,
        },
        tx,
      );

      await announce(tx, [{ schoolId: school.id, type: 'school.registration_approved', dedupeKey: `school.approved:${id}`, actorUserId: reviewerUserId, userId: registration.registrantUserId ?? undefined }]);

      const appointment = await this.invitations.appoint(tx, {
        schoolId: school.id,
        registrationId: id,
        registrantUserId: registration.registrantUserId,
        choice,
        actorUserId: reviewerUserId,
      });
      return { schoolId: school.id, primaryAdministrator: appointment };
    });
  }

  // --- Internals -------------------------------------------------------------

  /** Changes status only if it is still one of `from`; otherwise someone else got there first. */
  private async move(
    tx: Prisma.TransactionClient,
    id: string,
    from: RegistrationStatus[],
    to: RegistrationStatus,
    extra: Prisma.SchoolRegistrationUncheckedUpdateManyInput,
  ) {
    const current = await tx.schoolRegistration.findUnique({ where: { id }, select: { status: true } });
    if (!current) throw new NotFoundException('Registration not found');
    if (!from.includes(current.status)) {
      throw new ConflictException({
        statusCode: 409,
        code: 'INVALID_TRANSITION',
        message: `A registration that is ${current.status.toLowerCase().replace('_', ' ')} cannot become ${to.toLowerCase().replace('_', ' ')}`,
        from: current.status,
        to,
      });
    }
    const { count } = await tx.schoolRegistration.updateMany({
      where: { id, status: current.status },
      data: { ...extra, status: to },
    });
    if (count !== 1) {
      throw new ConflictException({ statusCode: 409, code: 'CONCURRENT_CHANGE', message: 'Someone else changed this registration; reload and retry' });
    }
  }

  private async closeSubmission(
    tx: Prisma.TransactionClient,
    registrationId: string,
    outcome: Exclude<SubmissionOutcome, 'PENDING'>,
    decidedByUserId: string,
    reason?: string,
  ) {
    const latest = await tx.registrationSubmission.findFirst({
      where: { registrationId, outcome: 'PENDING' },
      orderBy: { number: 'desc' },
      select: { id: true },
    });
    if (latest) {
      await tx.registrationSubmission.update({
        where: { id: latest.id },
        data: { outcome, decidedByUserId, decidedAt: new Date(), decisionReason: reason ?? null },
      });
    }
  }
}
