import type { z } from 'zod';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentAuth, RequirePlatformPermission } from '../access/access.decorators.js';
import { PlatformAdminPermissions as P } from '../access/permissions/index.js';
import type { AuthContext } from '../common/request.types.js';
import { RegistrationDocumentsService } from '../registrations/registration-documents.service.js';
import { RegistrationReviewService } from '../registrations/registration-review.service.js';
import { downloadOf } from '../registrations/registrations.controller.js';
import {
  approveSchema,
  documentParams,
  documentUploadQuery,
  identifierParams,
  idParams,
  onboardSchoolSchema,
  type OnboardSchool,
  schoolIdParams,
  schoolListQuery,
  slugSchema,
  platformListQuery,
  type PlatformListQuery,
  type RegistrationDetails,
  registrationDetailsSchema,
  rejectSchema,
  returnSchema,
  reviewDocumentSchema,
  startRegistrationSchema,
  verifyIdentifierSchema,
  type PrimaryAdministratorChoice,
} from '../registrations/registration-schemas.js';
import { SchoolOnboardingService } from '../registrations/school-onboarding.service.js';
import { RegistrationsService } from '../registrations/registrations.service.js';
import { PlatformQueries } from './platform-queries.service.js';

type Id = { id: string };

/**
 * Platform administration of registrations. Every route names the platform
 * permission it needs; the guards enforce it before any handler runs.
 */
@Controller('platform')
export class PlatformController {
  constructor(
    private readonly queries: PlatformQueries,
    private readonly registrations: RegistrationsService,
    private readonly documents: RegistrationDocumentsService,
    private readonly review: RegistrationReviewService,
    private readonly onboarding: SchoolOnboardingService,
  ) {}

  private actor = (auth: AuthContext) => ({ userId: auth.user.id, scope: 'platform' as const });

  @RequirePlatformPermission(P.DASHBOARD_READ)
  @Get('dashboard')
  dashboard() {
    return this.queries.dashboard();
  }

  @RequirePlatformPermission(P.REGISTRATIONS_READ)
  @Get('schools')
  schools(@Query({ schema: schoolListQuery }) query: z.infer<typeof schoolListQuery>) {
    return this.queries.schools(query);
  }

  /** Adds a school and invites its administrator in one step. It creates and approves, so it needs the right to approve. */
  @RequirePlatformPermission(P.REGISTRATIONS_APPROVE)
  @Post('schools')
  onboard(@CurrentAuth() auth: AuthContext, @Body({ schema: onboardSchoolSchema }) body: OnboardSchool) {
    return this.onboarding.onboard(auth.user.id, body);
  }

  @RequirePlatformPermission(P.SCHOOLS_MANAGE)
  @Patch('schools/:schoolId/slug')
  rename(@CurrentAuth() auth: AuthContext, @Param({ schema: schoolIdParams }) params: { schoolId: string }, @Body({ schema: slugSchema }) body: { slug: string }) {
    return this.queries.renameSchool(params.schoolId, body.slug, auth.user.id);
  }

  // --- Reading ---------------------------------------------------------------

  @RequirePlatformPermission(P.REGISTRATIONS_READ)
  @Get('registrations')
  list(@Query({ schema: platformListQuery }) query: PlatformListQuery) {
    return this.queries.list(query);
  }

  @RequirePlatformPermission(P.REGISTRATIONS_READ)
  @Get('registrations/:id')
  detail(@CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    return this.queries.detail(id, auth.user.id);
  }

  @RequirePlatformPermission(P.REGISTRATIONS_READ)
  @Get('registrations/:id/history')
  history(@CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    return this.queries.history(id, auth.user.id);
  }

  @RequirePlatformPermission(P.REGISTRATIONS_READ)
  @Get('registrations/:id/documents/:documentId/content')
  async download(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: documentParams }) { id, documentId }: { id: string; documentId: string },
    @Res({ passthrough: true }) _response: Response,
  ) {
    return downloadOf(await this.documents.content(id, documentId, this.actor(auth)));
  }

  // --- Creating and editing on a school's behalf -------------------------------

  @RequirePlatformPermission(P.REGISTRATIONS_MANAGE)
  @Post('registrations')
  async create(@CurrentAuth() auth: AuthContext, @Body({ schema: startRegistrationSchema }) body: RegistrationDetails) {
    const created = await this.registrations.create(this.actor(auth), body);
    return this.queries.detail(created.id, auth.user.id);
  }

  @RequirePlatformPermission(P.REGISTRATIONS_MANAGE)
  @Patch('registrations/:id')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: idParams }) { id }: Id,
    @Body({ schema: registrationDetailsSchema }) body: RegistrationDetails,
  ) {
    await this.registrations.update(id, this.actor(auth), body);
    return this.queries.detail(id, auth.user.id);
  }

  @RequirePlatformPermission(P.REGISTRATIONS_MANAGE)
  @Post('registrations/:id/submit')
  @HttpCode(200)
  async submit(@CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    await this.registrations.submit(id, this.actor(auth));
    return this.queries.detail(id, auth.user.id);
  }

  @RequirePlatformPermission(P.REGISTRATIONS_MANAGE)
  @Post('registrations/:id/documents')
  upload(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: idParams }) { id }: Id,
    @Query({ schema: documentUploadQuery }) query: { type: keyof typeof import('../registrations/registration-catalogue.js').DOCUMENT_TYPES; fileName: string },
    @Req() request: Request,
  ) {
    return this.documents.upload(id, this.actor(auth), {
      type: query.type,
      fileName: query.fileName,
      contentType: request.headers['content-type']?.split(';')[0].trim().toLowerCase(),
      bytes: request.body,
    });
  }

  @RequirePlatformPermission(P.REGISTRATIONS_MANAGE)
  @Delete('registrations/:id/documents/:documentId')
  @HttpCode(204)
  async removeDocument(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: documentParams }) { id, documentId }: { id: string; documentId: string },
  ) {
    await this.documents.remove(id, documentId, this.actor(auth));
  }

  // --- Review -------------------------------------------------------------------

  @RequirePlatformPermission(P.REGISTRATIONS_REVIEW)
  @Post('registrations/:id/start-review')
  @HttpCode(200)
  async startReview(@CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    await this.review.startReview(id, auth.user.id);
    return this.queries.detail(id, auth.user.id);
  }

  @RequirePlatformPermission(P.REGISTRATIONS_REVIEW)
  @Post('registrations/:id/identifiers/:identifierId/verify')
  @HttpCode(200)
  async verifyIdentifier(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: identifierParams }) { id, identifierId }: { id: string; identifierId: string },
    @Body({ schema: verifyIdentifierSchema }) body: { status: 'VERIFIED' | 'REJECTED' | 'UNVERIFIED'; note?: string },
  ) {
    await this.review.verifyIdentifier(id, identifierId, auth.user.id, body);
    return this.queries.detail(id, auth.user.id);
  }

  @RequirePlatformPermission(P.REGISTRATIONS_REVIEW)
  @Post('registrations/:id/documents/:documentId/review')
  @HttpCode(200)
  async reviewDocument(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: documentParams }) { id, documentId }: { id: string; documentId: string },
    @Body({ schema: reviewDocumentSchema }) body: { status: 'ACCEPTED' | 'REJECTED'; note?: string },
  ) {
    await this.documents.review(id, documentId, auth.user.id, body);
    return this.queries.detail(id, auth.user.id);
  }

  @RequirePlatformPermission(P.REGISTRATIONS_REVIEW)
  @Post('registrations/:id/return')
  @HttpCode(200)
  async returnForCorrection(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: idParams }) { id }: Id,
    @Body({ schema: returnSchema }) body: { reason: string },
  ) {
    await this.review.returnForCorrection(id, auth.user.id, body.reason);
    return this.queries.detail(id, auth.user.id);
  }

  @RequirePlatformPermission(P.REGISTRATIONS_REVIEW)
  @Post('registrations/:id/reject')
  @HttpCode(200)
  async reject(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: idParams }) { id }: Id,
    @Body({ schema: rejectSchema }) body: { reason: string },
  ) {
    await this.review.reject(id, auth.user.id, body.reason);
    return this.queries.detail(id, auth.user.id);
  }

  /**
   * The response carries the administrator's invitation token, once, for the
   * platform administrator to hand over. Only its hash is stored.
   */
  @RequirePlatformPermission(P.REGISTRATIONS_APPROVE)
  @Post('registrations/:id/approve')
  @HttpCode(200)
  async approve(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: idParams }) { id }: Id,
    @Body({ schema: approveSchema }) body: { primaryAdministrator: PrimaryAdministratorChoice; note?: string },
  ) {
    const result = await this.review.approve(id, auth.user.id, body.primaryAdministrator, body.note);
    return { ...result, registration: await this.queries.detail(id, auth.user.id) };
  }
}
