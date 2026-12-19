import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentAuth, RequirePlatformPermission } from '../access/access.decorators.js';
import { PlatformAdminPermissions as P } from '../access/permissions/index.js';
import type { AuthContext } from '../common/request.types.js';
import { InvitationsService } from '../registrations/invitations.service.js';
import {
  operationalSchema,
  primaryAdministratorSchema,
  reactivateSchema,
  suspendSchema,
  type PrimaryAdministratorChoice,
} from '../registrations/registration-schemas.js';
import { SchoolLifecycleService } from '../schools/school-lifecycle.service.js';
import { z } from 'zod';

const schoolParams = z.object({ schoolId: z.uuid() });
type SchoolParams = { schoolId: string };

/** Lifecycle of approved schools, from the platform's side. */
@Controller('platform/schools/:schoolId')
export class PlatformSchoolsController {
  constructor(
    private readonly lifecycle: SchoolLifecycleService,
    private readonly invitations: InvitationsService,
  ) {}

  @RequirePlatformPermission(P.SCHOOLS_MANAGE)
  @Post('start-setup')
  @HttpCode(200)
  startSetup(@CurrentAuth() auth: AuthContext, @Param({ schema: schoolParams }) { schoolId }: SchoolParams) {
    return this.lifecycle.startSetup(schoolId, auth.user.id);
  }

  /** Refused with 409 until the setup checklist is complete. */
  @RequirePlatformPermission(P.SCHOOLS_MANAGE)
  @Post('operational')
  @HttpCode(200)
  operational(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: schoolParams }) { schoolId }: SchoolParams,
    @Body({ schema: operationalSchema }) body: { note?: string },
  ) {
    return this.lifecycle.markOperational(schoolId, auth.user.id, body.note);
  }

  @RequirePlatformPermission(P.SCHOOLS_MANAGE)
  @Post('suspend')
  @HttpCode(200)
  suspend(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: schoolParams }) { schoolId }: SchoolParams,
    @Body({ schema: suspendSchema }) body: { reason: string },
  ) {
    return this.lifecycle.suspend(schoolId, auth.user.id, body.reason);
  }

  @RequirePlatformPermission(P.SCHOOLS_MANAGE)
  @Post('reactivate')
  @HttpCode(200)
  reactivate(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: schoolParams }) { schoolId }: SchoolParams,
    @Body({ schema: reactivateSchema }) body: { reason?: string },
  ) {
    return this.lifecycle.reactivate(schoolId, auth.user.id, body.reason);
  }

  /** Appoints, or replaces a pending invitation for, the primary administrator. */
  @RequirePlatformPermission(P.REGISTRATIONS_APPROVE)
  @Post('primary-administrator')
  appoint(
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: schoolParams }) { schoolId }: SchoolParams,
    @Body({ schema: primaryAdministratorSchema }) body: PrimaryAdministratorChoice,
  ) {
    return this.invitations.appointForSchool(schoolId, body, auth.user.id);
  }
}
