import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentAuth, CurrentSchool, RequireSchoolPermission } from '../access/access.decorators.js';
import { SchoolConfigPermissions, SchoolPermissions } from '../access/permissions/index.js';
import type { AuthContext } from '../common/request.types.js';
import type { SchoolContext } from '../access/school-context.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { localDate, schoolTimeZone } from '../school-config/business-date.js';
import { SchoolLifecycleService } from './school-lifecycle.service.js';

@Controller('schools/:schoolId')
export class SchoolsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycle: SchoolLifecycleService,
  ) {}

  /** The school's own view of its status and setup progress. */
  @RequireSchoolPermission(SchoolPermissions.PROFILE_READ)
  @Get('overview')
  async overview(@CurrentSchool() school: SchoolContext) {
    const [record, checklist, timeZone] = await Promise.all([
      this.prisma.school.findUniqueOrThrow({
        where: { id: school.schoolId },
        select: {
          id: true,
          slug: true,
          name: true,
          status: true,
          statusChangedAt: true,
          registration: {
            select: { schoolType: true, ownershipType: true, countryCode: true, region: true, district: true, town: true },
          },
          profile: { select: { shortName: true, primaryColor: true, logoSha256: true } },
        },
      }),
      this.lifecycle.checklist(school.schoolId),
      schoolTimeZone(this.prisma, school.schoolId),
    ]);
    const { profile, ...rest } = record;
    return {
      ...rest,
      /** What the school's screens show of its identity; `logoVersion` changes when the logo does. */
      branding: {
        shortName: profile?.shortName ?? null,
        primaryColor: profile?.primaryColor ?? null,
        logoVersion: profile?.logoSha256?.slice(0, 16) ?? null,
      },
      setup: checklist,
      timeZone,
      /** The date it is at the school now, for forms that default to today. */
      today: localDate(timeZone, new Date()),
    };
  }

  /**
   * The school's administrators declare setup finished. Refused with 409
   * (`SETUP_INCOMPLETE`, listing what is missing) until every required item is done.
   */
  @RequireSchoolPermission(SchoolConfigPermissions.SETUP_COMPLETE)
  @Post('setup/complete')
  @HttpCode(200)
  complete(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: z.object({}).strict() }) _body: object) {
    return this.lifecycle.markOperational(school.schoolId, auth.user.id, 'Declared by the school administrators');
  }
}
