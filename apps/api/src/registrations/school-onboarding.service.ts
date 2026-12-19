import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { announce } from '../notifications/announce.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { chooseSlug } from '../schools/slug.js';
import { InvitationsService } from './invitations.service.js';
import { RegistrationsService } from './registrations.service.js';
import type { OnboardSchool } from './registration-schemas.js';

/**
 * A platform administrator adding a school in one step. The school gets the same records as a reviewed
 * registration (a registration, approved, and an invitation for its administrator) in one transaction.
 */
@Injectable()
export class SchoolOnboardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registrations: RegistrationsService,
    private readonly invitations: InvitationsService,
    private readonly audit: AuditService,
  ) {}

  async onboard(actorUserId: string, input: OnboardSchool) {
    const adminName = `${input.adminFirstName} ${input.adminLastName}`;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const registration = await this.registrations.createWithin(tx, { userId: actorUserId, scope: 'platform' }, {
          name: input.name,
          schoolType: input.schoolType,
          countryCode: input.countryCode,
          town: input.town,
          schoolPhone: input.schoolPhone,
          registrantName: adminName,
          registrantEmail: input.adminEmail,
          adminName,
          adminEmail: input.adminEmail,
          adminPhone: input.adminPhone,
        });
        const slug = await chooseSlug(tx, input.name, input.slug ?? undefined);
        const school = await tx.school.create({ data: { name: input.name, slug }, select: { id: true } });
        await tx.schoolRegistration.update({
          where: { id: registration.id },
          data: { status: 'APPROVED', schoolId: school.id, reviewerUserId: actorUserId, submittedAt: new Date(), decidedAt: new Date() },
        });
        await this.audit.record(
          { type: 'REGISTRATION_APPROVED', actorUserId, registrationId: registration.id, schoolId: school.id, metadata: { method: 'platform_onboarding' } },
          tx,
        );
        await announce(tx, [{ schoolId: school.id, type: 'school.registration_approved', dedupeKey: `school.approved:${registration.id}`, actorUserId }]);
        const primaryAdministrator = await this.invitations.appoint(tx, {
          schoolId: school.id,
          registrationId: registration.id,
          registrantUserId: null,
          choice: { kind: 'person', fullName: adminName, email: input.adminEmail },
          actorUserId,
        });
        return { schoolId: school.id, registrationId: registration.id, slug, primaryAdministrator };
      });
    } catch (error) {
      throw this.registrations.asConflict(error);
    }
  }
}
