import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SchoolsModule } from '../schools/schools.module.js';
import { AccountsService } from './accounts.service.js';
import { AdminTransferController } from './admin-transfer.controller.js';
import { AdminTransferService } from './admin-transfer.service.js';
import { InvitationsService } from './invitations.service.js';
import { MembersController } from './members.controller.js';
import { MembersService } from './members.service.js';
import { OnboardingController } from './onboarding.controller.js';
import { RegistrationDocumentsService } from './registration-documents.service.js';
import { RegistrationQueries } from './registration-queries.service.js';
import { RegistrationReviewService } from './registration-review.service.js';
import { RegistrationsController } from './registrations.controller.js';
import { SchoolOnboardingService } from './school-onboarding.service.js';
import { RegistrationsService } from './registrations.service.js';

/** School registration: the registrant's side, documents, review, approval and invitations. */
@Module({
  imports: [PrismaModule, AuditModule, AuthModule, SchoolsModule],
  controllers: [RegistrationsController, OnboardingController, MembersController, AdminTransferController],
  providers: [
    RegistrationsService,
    RegistrationDocumentsService,
    RegistrationReviewService,
    RegistrationQueries,
    InvitationsService,
    AccountsService,
    MembersService,
    AdminTransferService,
    SchoolOnboardingService,
  ],
  exports: [
    SchoolOnboardingService,
    RegistrationsService,
    RegistrationDocumentsService,
    RegistrationReviewService,
    RegistrationQueries,
    InvitationsService,
  ],
})
export class RegistrationsModule {}
