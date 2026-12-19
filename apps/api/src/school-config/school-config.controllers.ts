import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentAuth, CurrentSchool, RequireSchoolPermission } from '../access/access.decorators.js';
import { SchoolConfigPermissions as C, SchoolPermissions } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import type { AuthContext } from '../common/request.types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AcademicCalendarService } from './academic-calendar.service.js';
import { AcademicStructureService } from './academic-structure.service.js';
import {
  categorySchema, historyQuery, kindSchema, kindUpdateSchema, offeringParams, offeringsSchema, offeringUpdateSchema,
  periodSchema, periodUpdateSchema, schoolIdParams, settingsSchema, structureQuery, subjectQuery,
  subjectSchema, subjectUpdateSchema, unitSchema, unitUpdateSchema, YEAR_ACTIONS, yearActionSchema, yearParams,
  yearSchema, yearUpdateSchema,
} from './config-schemas.js';
import { CONFIG_EVENT_TYPES } from './config-support.js';
import { SchoolSettingsService } from './school-settings.service.js';
import { SubjectsService } from './subjects.service.js';
import { z } from 'zod';

type Id = { schoolId: string; id: string };

/** Settings, branding and configuration history. Permission, then the school from the path, decide everything. */
@Controller('schools/:schoolId')
export class SchoolSettingsController {
  constructor(
    private readonly settings: SchoolSettingsService,
    private readonly prisma: PrismaService,
  ) {}

  @RequireSchoolPermission(C.SETTINGS_READ)
  @Get('settings')
  get(@CurrentSchool() school: SchoolContext) {
    return this.settings.view(school.schoolId);
  }

  @RequireSchoolPermission(C.SETTINGS_MANAGE)
  @Patch('settings')
  update(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: settingsSchema }) body: z.infer<typeof settingsSchema>) {
    return this.settings.update(school.schoolId, auth.user.id, body);
  }

  /** The logo is branding shown to the school's own members. */
  @RequireSchoolPermission(SchoolPermissions.PROFILE_READ)
  @Get('logo')
  async logo(@CurrentSchool() school: SchoolContext, @Res({ passthrough: true }) response: Response) {
    const logo = await this.settings.logo(school.schoolId);
    response.setHeader('ETag', `"${logo.version}"`);
    return new StreamableFile(logo.data, { type: logo.contentType, disposition: 'inline', length: logo.data.length });
  }

  @RequireSchoolPermission(C.SETTINGS_MANAGE)
  @Put('logo')
  setLogo(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Req() request: Request) {
    return this.settings.setLogo(school.schoolId, auth.user.id, request.body, request.headers['content-type']?.split(';')[0].trim().toLowerCase());
  }

  @RequireSchoolPermission(C.SETTINGS_MANAGE)
  @Delete('logo')
  removeLogo(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext) {
    return this.settings.removeLogo(school.schoolId, auth.user.id);
  }

  /** Who changed the school's configuration, and when, newest first. */
  @RequireSchoolPermission(C.HISTORY_READ)
  @Get('configuration-history')
  async history(@CurrentSchool() school: SchoolContext, @Query({ schema: historyQuery }) { limit }: { limit: number }) {
    const events = await this.prisma.auditEvent.findMany({
      where: { schoolId: school.schoolId, type: { in: [...CONFIG_EVENT_TYPES] } },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: { id: true, type: true, occurredAt: true, metadata: true, actor: { select: { id: true, fullName: true } } },
    });
    return { events };
  }
}

@Controller('schools/:schoolId')
export class AcademicCalendarController {
  constructor(private readonly calendar: AcademicCalendarService) {}

  @RequireSchoolPermission(C.ACADEMIC_READ)
  @Get('academic-years')
  list(@CurrentSchool() school: SchoolContext) {
    return this.calendar.list(school.schoolId);
  }

  @RequireSchoolPermission(C.ACADEMIC_READ)
  @Get('academic-years/:yearId')
  get(@CurrentSchool() school: SchoolContext, @Param({ schema: yearParams }) { yearId }: { yearId: string }) {
    return this.calendar.get(school.schoolId, yearId);
  }

  @RequireSchoolPermission(C.CALENDAR_MANAGE)
  @Post('academic-years')
  create(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: yearSchema }) body: z.infer<typeof yearSchema>) {
    return this.calendar.create(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(C.CALENDAR_MANAGE)
  @Patch('academic-years/:yearId')
  update(
    @CurrentSchool() school: SchoolContext,
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: yearParams }) { yearId }: { yearId: string },
    @Body({ schema: yearUpdateSchema }) body: z.infer<typeof yearUpdateSchema>,
  ) {
    return this.calendar.update(school.schoolId, auth.user.id, yearId, body);
  }

  @RequireSchoolPermission(C.CALENDAR_MANAGE)
  @Delete('academic-years/:yearId')
  remove(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: yearParams }) { yearId }: { yearId: string }) {
    return this.calendar.remove(school.schoolId, auth.user.id, yearId);
  }

  @RequireSchoolPermission(C.CALENDAR_MANAGE)
  @Post('academic-years/:yearId/periods')
  createPeriod(
    @CurrentSchool() school: SchoolContext,
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: yearParams }) { yearId }: { yearId: string },
    @Body({ schema: periodSchema }) body: z.infer<typeof periodSchema>,
  ) {
    return this.calendar.createPeriod(school.schoolId, auth.user.id, yearId, body);
  }

  /** `schedule`, `unschedule`, `activate`, `complete`, `archive` or `restore`. */
  @RequireSchoolPermission(C.CALENDAR_MANAGE)
  @Post('academic-years/:yearId/:action')
  @HttpCode(200)
  transition(
    @CurrentSchool() school: SchoolContext,
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: yearParams.extend({ action: z.enum(YEAR_ACTIONS) }) }) { yearId, action }: { yearId: string; action: (typeof YEAR_ACTIONS)[number] },
    @Body({ schema: yearActionSchema }) body: { expectedUpdatedAt?: string },
  ) {
    return this.calendar.transition(school.schoolId, auth.user.id, yearId, action, body.expectedUpdatedAt);
  }

  @RequireSchoolPermission(C.CALENDAR_MANAGE)
  @Patch('academic-periods/:id')
  updatePeriod(
    @CurrentSchool() school: SchoolContext,
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: schoolIdParams }) { id }: Id,
    @Body({ schema: periodUpdateSchema }) body: z.infer<typeof periodUpdateSchema>,
  ) {
    return this.calendar.updatePeriod(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(C.CALENDAR_MANAGE)
  @Delete('academic-periods/:id')
  removePeriod(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: schoolIdParams }) { id }: Id) {
    return this.calendar.removePeriod(school.schoolId, auth.user.id, id);
  }
}

@Controller('schools/:schoolId/structure')
export class AcademicStructureController {
  constructor(private readonly structure: AcademicStructureService) {}

  @RequireSchoolPermission(C.ACADEMIC_READ)
  @Get()
  view(@CurrentSchool() school: SchoolContext, @Query({ schema: structureQuery }) { academicYearId }: { academicYearId?: string }) {
    return this.structure.view(school.schoolId, academicYearId);
  }

  @RequireSchoolPermission(C.STRUCTURE_MANAGE)
  @Post('kinds')
  createKind(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: kindSchema }) body: z.infer<typeof kindSchema>) {
    return this.structure.createKind(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(C.STRUCTURE_MANAGE)
  @Patch('kinds/:id')
  updateKind(
    @CurrentSchool() school: SchoolContext,
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: schoolIdParams }) { id }: Id,
    @Body({ schema: kindUpdateSchema }) body: z.infer<typeof kindUpdateSchema>,
  ) {
    return this.structure.updateKind(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(C.STRUCTURE_MANAGE)
  @Delete('kinds/:id')
  removeKind(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: schoolIdParams }) { id }: Id) {
    return this.structure.removeKind(school.schoolId, auth.user.id, id);
  }

  @RequireSchoolPermission(C.STRUCTURE_MANAGE)
  @Post('units')
  createUnit(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: unitSchema }) body: z.infer<typeof unitSchema>) {
    return this.structure.createUnit(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(C.STRUCTURE_MANAGE)
  @Patch('units/:id')
  updateUnit(
    @CurrentSchool() school: SchoolContext,
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: schoolIdParams }) { id }: Id,
    @Body({ schema: unitUpdateSchema }) body: z.infer<typeof unitUpdateSchema>,
  ) {
    return this.structure.updateUnit(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(C.STRUCTURE_MANAGE)
  @Delete('units/:id')
  removeUnit(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: schoolIdParams }) { id }: Id) {
    return this.structure.removeUnit(school.schoolId, auth.user.id, id);
  }
}

@Controller('schools/:schoolId')
export class SubjectsController {
  constructor(private readonly subjects: SubjectsService) {}

  @RequireSchoolPermission(C.ACADEMIC_READ)
  @Get('subjects')
  list(@CurrentSchool() school: SchoolContext, @Query({ schema: subjectQuery }) query: z.infer<typeof subjectQuery>) {
    return this.subjects.list(school.schoolId, query);
  }

  @RequireSchoolPermission(C.SUBJECTS_MANAGE)
  @Post('subjects')
  create(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: subjectSchema }) body: z.infer<typeof subjectSchema>) {
    return this.subjects.createSubject(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(C.SUBJECTS_MANAGE)
  @Patch('subjects/:id')
  update(
    @CurrentSchool() school: SchoolContext,
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: schoolIdParams }) { id }: Id,
    @Body({ schema: subjectUpdateSchema }) body: z.infer<typeof subjectUpdateSchema>,
  ) {
    return this.subjects.updateSubject(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(C.SUBJECTS_MANAGE)
  @Delete('subjects/:id')
  remove(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: schoolIdParams }) { id }: Id) {
    return this.subjects.removeSubject(school.schoolId, auth.user.id, id);
  }

  @RequireSchoolPermission(C.SUBJECTS_MANAGE)
  @Post('subjects/:id/offerings')
  addOfferings(
    @CurrentSchool() school: SchoolContext,
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: schoolIdParams }) { id }: Id,
    @Body({ schema: offeringsSchema }) body: z.infer<typeof offeringsSchema>,
  ) {
    return this.subjects.addOfferings(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(C.SUBJECTS_MANAGE)
  @Patch('subject-offerings/:offeringId')
  updateOffering(
    @CurrentSchool() school: SchoolContext,
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: offeringParams }) { offeringId }: { offeringId: string },
    @Body({ schema: offeringUpdateSchema }) body: z.infer<typeof offeringUpdateSchema>,
  ) {
    return this.subjects.updateOffering(school.schoolId, auth.user.id, offeringId, body.requirement);
  }

  @RequireSchoolPermission(C.SUBJECTS_MANAGE)
  @Delete('subject-offerings/:offeringId')
  removeOffering(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: offeringParams }) { offeringId }: { offeringId: string }) {
    return this.subjects.removeOffering(school.schoolId, auth.user.id, offeringId);
  }

  @RequireSchoolPermission(C.SUBJECTS_MANAGE)
  @Post('subject-categories')
  createCategory(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: categorySchema }) body: { name: string }) {
    return this.subjects.createCategory(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(C.SUBJECTS_MANAGE)
  @Patch('subject-categories/:id')
  renameCategory(
    @CurrentSchool() school: SchoolContext,
    @CurrentAuth() auth: AuthContext,
    @Param({ schema: schoolIdParams }) { id }: Id,
    @Body({ schema: categorySchema }) body: { name: string },
  ) {
    return this.subjects.renameCategory(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(C.SUBJECTS_MANAGE)
  @Delete('subject-categories/:id')
  removeCategory(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: schoolIdParams }) { id }: Id) {
    return this.subjects.removeCategory(school.schoolId, auth.user.id, id);
  }
}
