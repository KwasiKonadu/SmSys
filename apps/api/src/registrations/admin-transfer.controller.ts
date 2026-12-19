import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { Authenticated, CurrentAuth, CurrentSchool, RequirePlatformPermission, RequireSchoolPermission } from '../access/access.decorators.js';
import { AccessPermissions, PlatformAdminPermissions } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import type { AuthContext } from '../common/request.types.js';
import { AdminTransferService } from './admin-transfer.service.js';
import { InvitationsService } from './invitations.service.js';

const schoolParams = z.object({ schoolId: z.uuid() });
const idParams = z.object({ id: z.uuid() });
const transferSchema = z.object({ membershipId: z.uuid(), keepAdministratorRole: z.boolean() });
const recoverySchema = z.object({ fullName: z.string().trim().min(1).max(200), email: z.string().trim().max(254).pipe(z.email('Enter a valid email address')) });

@Controller()
export class AdminTransferController {
  constructor(
    private readonly transfers: AdminTransferService,
    private readonly invitations: InvitationsService,
  ) {}

  // The school's primary administrator. The permission lets an administrator look; only the primary can act.

  @RequireSchoolPermission(AccessPermissions.SCHOOL_MEMBERS_MANAGE)
  @Get('schools/:schoolId/admin-transfer')
  view(@CurrentSchool() school: SchoolContext) {
    return this.transfers.view(school.schoolId, school.userId);
  }

  @RequireSchoolPermission(AccessPermissions.SCHOOL_MEMBERS_MANAGE)
  @Post('schools/:schoolId/admin-transfer')
  initiate(@CurrentSchool() school: SchoolContext, @Body({ schema: transferSchema }) body: z.infer<typeof transferSchema>) {
    return this.transfers.initiate(school.schoolId, { userId: school.userId, byPlatform: false }, body);
  }

  @RequireSchoolPermission(AccessPermissions.SCHOOL_MEMBERS_MANAGE)
  @Delete('schools/:schoolId/admin-transfer')
  @HttpCode(204)
  cancel(@CurrentSchool() school: SchoolContext) {
    return this.transfers.cancel(school.schoolId, { userId: school.userId, byPlatform: false });
  }

  // The platform's recovery path, for a primary administrator who is unavailable.

  @RequirePlatformPermission(PlatformAdminPermissions.SCHOOLS_MANAGE)
  @Get('platform/schools/:schoolId/admin-transfer')
  platformView(@Param({ schema: schoolParams }) { schoolId }: { schoolId: string }, @CurrentAuth() auth: AuthContext) {
    return this.transfers.view(schoolId, auth.user.id);
  }

  @RequirePlatformPermission(PlatformAdminPermissions.SCHOOLS_MANAGE)
  @Post('platform/schools/:schoolId/admin-transfer')
  platformInitiate(@Param({ schema: schoolParams }) { schoolId }: { schoolId: string }, @CurrentAuth() auth: AuthContext, @Body({ schema: transferSchema }) body: z.infer<typeof transferSchema>) {
    return this.transfers.initiate(schoolId, { userId: auth.user.id, byPlatform: true }, body);
  }

  @RequirePlatformPermission(PlatformAdminPermissions.SCHOOLS_MANAGE)
  @Delete('platform/schools/:schoolId/admin-transfer')
  @HttpCode(204)
  platformCancel(@Param({ schema: schoolParams }) { schoolId }: { schoolId: string }, @CurrentAuth() auth: AuthContext) {
    return this.transfers.cancel(schoolId, { userId: auth.user.id, byPlatform: true });
  }

  /** When no member can take over: invites another administrator, who can then receive a transfer. */
  @RequirePlatformPermission(PlatformAdminPermissions.SCHOOLS_MANAGE)
  @Post('platform/schools/:schoolId/recovery-administrator')
  recover(@Param({ schema: schoolParams }) { schoolId }: { schoolId: string }, @CurrentAuth() auth: AuthContext, @Body({ schema: recoverySchema }) body: z.infer<typeof recoverySchema>) {
    return this.invitations.inviteRecoveryAdministrator(schoolId, auth.user.id, body);
  }

  // The recipient, who need not hold any permission in the school yet.

  @Authenticated()
  @Get('admin-transfers')
  mine(@CurrentAuth() auth: AuthContext) {
    return this.transfers.mine(auth.user.id);
  }

  @Authenticated()
  @Post('admin-transfers/:id/accept')
  @HttpCode(200)
  accept(@CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: { id: string }) {
    return this.transfers.accept(id, auth.user.id);
  }

  @Authenticated()
  @Post('admin-transfers/:id/decline')
  @HttpCode(204)
  decline(@CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: { id: string }) {
    return this.transfers.decline(id, auth.user.id);
  }
}
