import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { CurrentAuth, CurrentSchool, RequireSchoolPermission } from '../access/access.decorators.js';
import { AttendancePermissions as P } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import type { AuthContext } from '../common/request.types.js';
import { AttendanceConfigService } from './attendance-config.service.js';
import { AttendanceRegistersService } from './attendance-registers.service.js';
import { AttendanceReportsService } from './attendance-reports.service.js';
import {
  closureSchema, correctionSchema, exportQuery, historyQuery, idParams, markAllSchema, markSchema, registerQuery, registerSchema, reopenSchema, reportQuery, sessionSchema,
  sessionUpdateSchema, settingsSchema, statusSchema, statusUpdateSchema, studentParams, submitSchema,
} from './attendance-schemas.js';
import { AttendanceSupport } from './attendance-support.js';

type Ctx = SchoolContext;

/**
 * The attendance of the school in the path. Every route declares its permission; the school comes from the path
 * and is checked against the caller's membership first. Whether the caller may work with a particular class is
 * decided by the service: everyone with the all-classes permission, otherwise only the classes they teach.
 */
@Controller('schools/:schoolId/attendance')
export class AttendanceController {
  constructor(
    private readonly support: AttendanceSupport,
    private readonly config: AttendanceConfigService,
    private readonly registers: AttendanceRegistersService,
    private readonly reports: AttendanceReportsService,
  ) {}

  // --- Configuration ---

  @RequireSchoolPermission(P.READ)
  @Get('settings')
  settings(@CurrentSchool() school: Ctx) {
    return this.config.view(school.schoolId);
  }

  @RequireSchoolPermission(P.CONFIGURATION_MANAGE)
  @Patch('settings')
  setMode(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: settingsSchema }) body: z.infer<typeof settingsSchema>) {
    return this.config.setMode(school.schoolId, auth.user.id, body.mode);
  }

  @RequireSchoolPermission(P.CONFIGURATION_MANAGE)
  @Post('statuses')
  createStatus(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: statusSchema }) body: z.infer<typeof statusSchema>) {
    return this.config.createStatus(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.CONFIGURATION_MANAGE)
  @Patch('statuses/:id')
  updateStatus(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) params: { id: string }, @Body({ schema: statusUpdateSchema }) body: z.infer<typeof statusUpdateSchema>) {
    return this.config.updateStatus(school.schoolId, params.id, auth.user.id, body);
  }

  @RequireSchoolPermission(P.CONFIGURATION_MANAGE)
  @Post('sessions')
  createSession(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: sessionSchema }) body: z.infer<typeof sessionSchema>) {
    return this.config.createSession(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.CONFIGURATION_MANAGE)
  @Patch('sessions/:id')
  updateSession(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) params: { id: string }, @Body({ schema: sessionUpdateSchema }) body: z.infer<typeof sessionUpdateSchema>) {
    return this.config.updateSession(school.schoolId, params.id, auth.user.id, body);
  }

  @RequireSchoolPermission(P.CONFIGURATION_MANAGE)
  @Post('closures')
  addClosure(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: closureSchema }) body: z.infer<typeof closureSchema>) {
    return this.config.addClosure(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.CONFIGURATION_MANAGE)
  @Delete('closures/:id')
  removeClosure(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) params: { id: string }) {
    return this.config.removeClosure(school.schoolId, params.id, auth.user.id);
  }

  // --- Registers ---

  @RequireSchoolPermission(P.READ)
  @Get('registers')
  async list(@CurrentSchool() school: Ctx, @Query({ schema: registerQuery }) query: z.infer<typeof registerQuery>) {
    return this.registers.list(school.schoolId, await this.support.scopeOf(school), query);
  }

  @RequireSchoolPermission(P.REGISTERS_CREATE)
  @Post('registers')
  async create(@CurrentSchool() school: Ctx, @Body({ schema: registerSchema }) body: z.infer<typeof registerSchema>) {
    return this.registers.create(school, await this.support.scopeOf(school), body);
  }

  @RequireSchoolPermission(P.READ)
  @Get('registers/:id')
  async get(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }) {
    return this.registers.get(school.schoolId, await this.support.scopeOf(school), params.id);
  }

  @RequireSchoolPermission(P.READ)
  @Get('registers/:id/corrections')
  async corrections(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }) {
    return this.registers.corrections(school.schoolId, await this.support.scopeOf(school), params.id);
  }

  @RequireSchoolPermission(P.MARK)
  @Put('registers/:id/entries')
  async mark(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }, @Body({ schema: markSchema }) body: z.infer<typeof markSchema>) {
    return this.registers.mark(school, await this.support.scopeOf(school), params.id, body.entries);
  }

  @RequireSchoolPermission(P.MARK)
  @HttpCode(200)
  @Post('registers/:id/mark-all')
  async markAll(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }, @Body({ schema: markAllSchema }) body: z.infer<typeof markAllSchema>) {
    return this.registers.markAll(school, await this.support.scopeOf(school), params.id, body);
  }

  @RequireSchoolPermission(P.MARK)
  @HttpCode(200)
  @Post('registers/:id/refresh')
  async refresh(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }) {
    return this.registers.sync(school, await this.support.scopeOf(school), params.id);
  }

  @RequireSchoolPermission(P.SUBMIT)
  @HttpCode(200)
  @Post('registers/:id/submit')
  async submit(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }, @Body({ schema: submitSchema }) body: z.infer<typeof submitSchema>) {
    return this.registers.submit(school, await this.support.scopeOf(school), params.id, body.confirmIncomplete);
  }

  @RequireSchoolPermission(P.REOPEN)
  @HttpCode(200)
  @Post('registers/:id/reopen')
  async reopen(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }, @Body({ schema: reopenSchema }) body: z.infer<typeof reopenSchema>) {
    return this.registers.reopen(school, await this.support.scopeOf(school), params.id, body.reason);
  }

  @RequireSchoolPermission(P.CORRECT)
  @HttpCode(200)
  @Post('registers/:id/corrections')
  async correct(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }, @Body({ schema: correctionSchema }) body: z.infer<typeof correctionSchema>) {
    return this.registers.correct(school, await this.support.scopeOf(school), params.id, body);
  }

  // --- History and reports ---

  @RequireSchoolPermission(P.HISTORY_READ)
  @Get('students/:studentId')
  async history(@CurrentSchool() school: Ctx, @Param({ schema: studentParams }) params: { studentId: string }, @Query({ schema: historyQuery }) query: z.infer<typeof historyQuery>) {
    return this.reports.studentHistory(school.schoolId, await this.support.scopeOf(school), params.studentId, query);
  }

  @RequireSchoolPermission(P.REPORTS_READ)
  @Get('reports/summary')
  async summary(@CurrentSchool() school: Ctx, @Query({ schema: reportQuery }) query: z.infer<typeof reportQuery>) {
    return this.reports.summary(school.schoolId, await this.support.scopeOf(school), query);
  }

  @RequireSchoolPermission(P.REPORTS_READ)
  @Get('reports/repeated-absences')
  async repeated(@CurrentSchool() school: Ctx, @Query({ schema: reportQuery }) query: z.infer<typeof reportQuery>) {
    return this.reports.repeatedAbsences(school.schoolId, await this.support.scopeOf(school), query);
  }

  @RequireSchoolPermission(P.REPORTS_READ)
  @Get('reports/open-registers')
  async open(@CurrentSchool() school: Ctx, @Query({ schema: reportQuery }) query: z.infer<typeof reportQuery>) {
    return this.reports.openRegisters(school.schoolId, await this.support.scopeOf(school), query);
  }

  @RequireSchoolPermission(P.EXPORT)
  @Get('export')
  async export(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Query({ schema: exportQuery }) query: z.infer<typeof exportQuery>, @Res({ passthrough: true }) response: Response) {
    const csv = await this.reports.exportCsv(school.schoolId, auth.user.id, await this.support.scopeOf(school), query);
    response.setHeader('Content-Disposition', `attachment; filename="attendance-${query.kind}.csv"`);
    return new StreamableFile(Buffer.from(csv, 'utf8'), { type: 'text/csv; charset=utf-8' });
  }
}
