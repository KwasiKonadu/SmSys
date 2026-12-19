import { Controller, Get, Param } from '@nestjs/common';
import { CurrentSchool, RequirePlatformPermission, RequireSchoolPermission } from './access.decorators.js';
import { AccessQueries } from './access.queries.js';
import { SchoolContext } from './school-context.js';
import { AccessPermissions } from './permissions/index.js';

@Controller()
export class AccessController {
  constructor(private readonly queries: AccessQueries) {}

  @RequirePlatformPermission(AccessPermissions.PLATFORM_ROLES_READ)
  @Get('platform/roles')
  platformRoles() {
    return this.queries.platformRoles();
  }

  @RequireSchoolPermission(AccessPermissions.SCHOOL_ROLES_READ)
  @Get('schools/:schoolId/roles')
  schoolRoles(@CurrentSchool() school: SchoolContext, @Param('schoolId') _schoolId: string) {
    return this.queries.schoolRoles(school);
  }

  @RequireSchoolPermission(AccessPermissions.SCHOOL_MEMBERS_READ)
  @Get('schools/:schoolId/members')
  async schoolMembers(@CurrentSchool() school: SchoolContext, @Param('schoolId') _schoolId: string) {
    const members = await this.queries.schoolMembers(school);
    return members.map(({ roleAssignments, school: { primaryAdministratorUserId }, ...member }) => ({
      ...member,
      isPrimaryAdministrator: member.user.id === primaryAdministratorUserId,
      roles: roleAssignments.map((a) => a.schoolRole),
    }));
  }
}
