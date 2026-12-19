import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { CurrentAuth, CurrentSchool, RequireSchoolPermission } from '../access/access.decorators.js';
import { AccessPermissions } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import type { AuthContext } from '../common/request.types.js';
import { ASSIGNABLE_ROLE_KEYS, STANDARD_ROLES } from '../schools/standard-roles.js';
import { MembersService } from './members.service.js';
import { email } from './registration-schemas.js';

const roleKey = z.enum(ASSIGNABLE_ROLE_KEYS);
const inviteSchema = z.object({ fullName: z.string().trim().min(1).max(120), email, role: roleKey }).strict();
const rolesSchema = z.object({ roles: z.array(roleKey).min(1, 'Choose at least one role').max(ASSIGNABLE_ROLE_KEYS.length) }).strict();
const statusSchema = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED', 'ENDED']) }).strict();
const invitationParams = z.object({ schoolId: z.uuid(), id: z.uuid() });
const memberParams = z.object({ schoolId: z.uuid(), membershipId: z.uuid() });

@Controller('schools/:schoolId')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @RequireSchoolPermission(AccessPermissions.SCHOOL_MEMBERS_MANAGE) @Get('member-roles')
  assignable() {
    return {
      items: [
        { key: 'school_admin', name: 'School administrator', description: 'Everything in the school, including who else has access.' },
        ...Object.entries(STANDARD_ROLES).map(([key, { name, description }]) => ({ key, name, description })),
      ],
    };
  }

  @RequireSchoolPermission(AccessPermissions.SCHOOL_MEMBERS_MANAGE) @Get('member-invitations')
  pending(@CurrentSchool() school: SchoolContext) {
    return this.members.pending(school);
  }

  @RequireSchoolPermission(AccessPermissions.SCHOOL_MEMBERS_MANAGE) @Post('member-invitations')
  invite(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: inviteSchema }) body: z.infer<typeof inviteSchema>) {
    return this.members.invite(school, auth.user.id, body);
  }

  @RequireSchoolPermission(AccessPermissions.SCHOOL_MEMBERS_MANAGE) @Delete('member-invitations/:id') @HttpCode(204)
  revoke(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: invitationParams }) p: z.infer<typeof invitationParams>) {
    return this.members.revoke(school, auth.user.id, p.id);
  }

  @RequireSchoolPermission(AccessPermissions.SCHOOL_MEMBERS_MANAGE) @Put('members/:membershipId/roles') @HttpCode(204)
  roles(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: memberParams }) p: z.infer<typeof memberParams>, @Body({ schema: rolesSchema }) body: z.infer<typeof rolesSchema>) {
    return this.members.setRoles(school, auth.user.id, p.membershipId, body.roles);
  }

  @RequireSchoolPermission(AccessPermissions.SCHOOL_MEMBERS_MANAGE) @Post('members/:membershipId/status') @HttpCode(204)
  status(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: memberParams }) p: z.infer<typeof memberParams>, @Body({ schema: statusSchema }) body: z.infer<typeof statusSchema>) {
    return this.members.setStatus(school, auth.user.id, p.membershipId, body.status);
  }
}
