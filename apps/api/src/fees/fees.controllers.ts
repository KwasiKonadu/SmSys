import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { CurrentAuth, CurrentSchool, RequireSchoolPermission } from '../access/access.decorators.js';
import { FeePermissions as P } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import type { AuthContext } from '../common/request.types.js';
import { FeeAssignmentsService } from './fee-assignments.service.js';
import { FeeConfigurationsService } from './fee-configurations.service.js';
import { FeePaymentsService } from './fee-payments.service.js';
import { FeeReportsService } from './fee-reports.service.js';
import {
  assignmentQuery, bulkSchema, configurationQuery, configurationSchema, configurationUpdateSchema, correctionSchema, enrollmentParams, exportQuery, historyQuery, idParams,
  methodSchema, methodUpdateSchema, paymentQuery, paymentSchema, previewQuery, reversalSchema, studentParams, summaryQuery,
} from './fee-schemas.js';

type Ctx = SchoolContext;

/**
 * The fees of the school in the path. Every route declares its permission; the school comes from the
 * path and is checked against the caller's membership first. Fixed names come before `:id` routes.
 */
@Controller('schools/:schoolId/fees')
export class FeesController {
  constructor(
    private readonly configurations: FeeConfigurationsService,
    private readonly assignments: FeeAssignmentsService,
    private readonly payments: FeePaymentsService,
    private readonly reports: FeeReportsService,
  ) {}

  // --- Configuration ---

  @RequireSchoolPermission(P.CONFIGURATIONS_READ)
  @Get('configurations')
  listConfigurations(@CurrentSchool() school: Ctx, @Query({ schema: configurationQuery }) query: z.infer<typeof configurationQuery>) {
    return this.configurations.list(school.schoolId, query);
  }

  @RequireSchoolPermission(P.CONFIGURATIONS_MANAGE)
  @Post('configurations')
  createConfiguration(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: configurationSchema }) body: z.infer<typeof configurationSchema>) {
    return this.configurations.create(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.CONFIGURATIONS_READ)
  @Get('configurations/:id')
  getConfiguration(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }) {
    return this.configurations.get(school.schoolId, params.id);
  }

  @RequireSchoolPermission(P.CONFIGURATIONS_MANAGE)
  @Patch('configurations/:id')
  updateConfiguration(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) params: { id: string }, @Body({ schema: configurationUpdateSchema }) body: z.infer<typeof configurationUpdateSchema>) {
    return this.configurations.update(school.schoolId, params.id, auth.user.id, body);
  }

  @RequireSchoolPermission(P.CONFIGURATIONS_READ)
  @Get('payment-methods')
  methods(@CurrentSchool() school: Ctx) {
    return this.configurations.methods(school.schoolId);
  }

  @RequireSchoolPermission(P.CONFIGURATIONS_MANAGE)
  @Post('payment-methods')
  createMethod(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: methodSchema }) body: z.infer<typeof methodSchema>) {
    return this.configurations.createMethod(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.CONFIGURATIONS_MANAGE)
  @Patch('payment-methods/:id')
  updateMethod(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) params: { id: string }, @Body({ schema: methodUpdateSchema }) body: z.infer<typeof methodUpdateSchema>) {
    return this.configurations.updateMethod(school.schoolId, params.id, auth.user.id, body);
  }

  // --- Assignment ---

  @RequireSchoolPermission(P.ASSIGNMENTS_READ)
  @Get('assignments')
  listAssignments(@CurrentSchool() school: Ctx, @Query({ schema: assignmentQuery }) query: z.infer<typeof assignmentQuery>) {
    return this.assignments.list(school.schoolId, query);
  }

  @RequireSchoolPermission(P.ASSIGNMENTS_READ)
  @Get('assignments/preview')
  preview(@CurrentSchool() school: Ctx, @Query({ schema: previewQuery }) query: z.infer<typeof previewQuery>) {
    return this.assignments.preview(school.schoolId, query);
  }

  @RequireSchoolPermission(P.ASSIGNMENTS_MANAGE)
  @Post('assignments/bulk')
  bulk(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: bulkSchema }) body: z.infer<typeof bulkSchema>) {
    return this.assignments.bulkAssign(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.PAYMENTS_READ)
  @Get('assignments/:id')
  getAssignment(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }) {
    return this.assignments.detail(school.schoolId, params.id);
  }

  @RequireSchoolPermission(P.ASSIGNMENTS_MANAGE)
  @Post('assignments/:id/correct')
  correct(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) params: { id: string }, @Body({ schema: correctionSchema }) body: z.infer<typeof correctionSchema>) {
    return this.assignments.correct(school.schoolId, params.id, auth.user.id, body);
  }

  @RequireSchoolPermission(P.PAYMENTS_RECORD)
  @Post('assignments/:id/payments')
  record(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) params: { id: string }, @Body({ schema: paymentSchema }) body: z.infer<typeof paymentSchema>) {
    return this.payments.record(school.schoolId, params.id, auth.user.id, body);
  }

  @RequireSchoolPermission(P.ASSIGNMENTS_MANAGE)
  @Post('enrollments/:enrollmentId/assign')
  assign(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: enrollmentParams }) params: { enrollmentId: string }) {
    return this.assignments.assign(school.schoolId, params.enrollmentId, auth.user.id);
  }

  @RequireSchoolPermission(P.ASSIGNMENTS_READ)
  @Get('students/:studentId')
  forStudent(@CurrentSchool() school: Ctx, @Param({ schema: studentParams }) params: { studentId: string }) {
    return this.assignments.forStudent(school.schoolId, params.studentId);
  }

  // --- Payments and receipts ---

  @RequireSchoolPermission(P.PAYMENTS_READ)
  @Get('payments')
  listPayments(@CurrentSchool() school: Ctx, @Query({ schema: paymentQuery }) query: z.infer<typeof paymentQuery>) {
    return this.payments.list(school.schoolId, query);
  }

  @RequireSchoolPermission(P.PAYMENTS_READ)
  @Get('payments/:id')
  getPayment(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }) {
    return this.payments.get(school.schoolId, params.id);
  }

  @RequireSchoolPermission(P.RECEIPTS_READ)
  @Get('payments/:id/receipt')
  receiptOfPayment(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }) {
    return this.payments.receiptOf(school.schoolId, params.id);
  }

  @RequireSchoolPermission(P.PAYMENTS_REVERSE)
  @HttpCode(200)
  @Post('payments/:id/reverse')
  reverse(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) params: { id: string }, @Body({ schema: reversalSchema }) body: z.infer<typeof reversalSchema>) {
    return this.payments.reverse(school.schoolId, params.id, auth.user.id, body.reason);
  }

  @RequireSchoolPermission(P.RECEIPTS_READ)
  @Get('receipts/:id')
  getReceipt(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) params: { id: string }) {
    return this.payments.receipt(school.schoolId, params.id);
  }

  // --- Reports and history ---

  @RequireSchoolPermission(P.REPORTS_READ)
  @Get('reports/summary')
  summary(@CurrentSchool() school: Ctx, @Query({ schema: summaryQuery }) query: z.infer<typeof summaryQuery>) {
    return this.reports.summary(school.schoolId, query.academicYearId);
  }

  @RequireSchoolPermission(P.EXPORT)
  @Get('export')
  async export(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Query({ schema: exportQuery }) query: z.infer<typeof exportQuery>, @Res({ passthrough: true }) response: Response) {
    const csv = await this.reports.exportCsv(school.schoolId, auth.user.id, query);
    response.setHeader('Content-Disposition', `attachment; filename="fee-${query.kind}.csv"`);
    return new StreamableFile(Buffer.from(csv, 'utf8'), { type: 'text/csv; charset=utf-8' });
  }

  @RequireSchoolPermission(P.HISTORY_READ)
  @Get('history')
  history(@CurrentSchool() school: Ctx, @Query({ schema: historyQuery }) query: z.infer<typeof historyQuery>) {
    return this.payments.history(school.schoolId, query);
  }
}
