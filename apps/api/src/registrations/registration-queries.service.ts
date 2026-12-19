import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { registrationView } from './registration-view.js';
import { type Actor, RegistrationsService } from './registrations.service.js';

/** Read models for registrations. */
@Injectable()
export class RegistrationQueries {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registrations: RegistrationsService,
  ) {}

  /** The registration as the registrant sees it, or as a platform editor sees it. */
  async registrantView(id: string, actor: Actor) {
    const registration = await this.registrations.get(id, actor);
    const submissions = await this.prisma.registrationSubmission.findMany({
      where: { registrationId: id },
      orderBy: { number: 'asc' },
      select: { number: true, submittedAt: true, outcome: true, decidedAt: true, decisionReason: true },
    });
    return registrationView(registration, {
      submissions,
      requirements: this.registrations.requirements(registration),
      missing: this.registrations.missingForSubmission(registration),
      editable: actor.scope === 'registrant'
        ? ['DRAFT', 'RETURNED'].includes(registration.status)
        : ['DRAFT', 'RETURNED', 'SUBMITTED', 'IN_REVIEW'].includes(registration.status),
      showRemovedDocuments: actor.scope === 'platform',
    });
  }
}
