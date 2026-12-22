import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentAuth, CurrentSchool, RequireSchoolPermission } from '../access/access.decorators.js';
import { ExamPermissions as P } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import type { AuthContext } from '../common/request.types.js';
import { ExamConfigService } from './exam-config.service.js';
import { ExamReportsService } from './exam-reports.service.js';
import { ExamResultsService } from './exam-results.service.js';
import {
  batchSchema, categorySchema, categoryUpdateSchema, componentParams, componentSchema, componentUpdateSchema, correctionSchema, examQuery, examSchema, examTypeSchema, examUpdateSchema, exportQuery,
  gradingSystemSchema, gradingUpdateSchema, gradingVersionSchema, historyQuery, idParams, reportQuery, resultQuery, returnSchema, scoresSchema, sheetQuery, studentParams,
} from './exam-schemas.js';
import { ExamScoresService } from './exam-scores.service.js';
import { ExamSupport } from './exam-support.js';

type Ctx = SchoolContext;
type Id = { id: string };
const resultIdParams = z.object({ schoolId: z.uuid(), resultId: z.uuid() });

/**
 * Examinations, grading and results of the school in the path. Every route declares its permission. Whether the
 * caller may work with a class and subject is decided by the services: everyone with the all-scope permission,
 * otherwise only those they teach through a teaching assignment.
 */
@Controller('schools/:schoolId/exams')
export class ExamsController {
  constructor(
    private readonly support: ExamSupport,
    private readonly config: ExamConfigService,
    private readonly scores: ExamScoresService,
    private readonly results: ExamResultsService,
    private readonly reports: ExamReportsService,
  ) {}

  // --- Assessment categories and grading systems ---

  @RequireSchoolPermission(P.READ) @Get('categories')
  categories(@CurrentSchool() school: Ctx) { return this.config.categories(school.schoolId); }

  @RequireSchoolPermission(P.MANAGE) @Post('categories')
  createCategory(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: categorySchema }) body: z.infer<typeof categorySchema>) { return this.config.createCategory(school.schoolId, auth.user.id, body); }

  @RequireSchoolPermission(P.MANAGE) @Patch('categories/:id')
  updateCategory(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) p: Id, @Body({ schema: categoryUpdateSchema }) body: z.infer<typeof categoryUpdateSchema>) { return this.config.updateCategory(school.schoolId, p.id, auth.user.id, body); }

  @RequireSchoolPermission(P.READ) @Get('grading-systems')
  gradingSystems(@CurrentSchool() school: Ctx) { return this.config.gradingSystems(school.schoolId); }

  @RequireSchoolPermission(P.GRADING_MANAGE) @Post('grading-systems')
  createGrading(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: gradingSystemSchema }) body: z.infer<typeof gradingSystemSchema>) { return this.config.createGradingSystem(school.schoolId, auth.user.id, body); }

  @RequireSchoolPermission(P.READ) @Get('grading-systems/:id')
  gradingSystem(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) p: Id) { return this.config.gradingSystem(school.schoolId, p.id); }

  @RequireSchoolPermission(P.GRADING_MANAGE) @Patch('grading-systems/:id')
  updateGrading(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) p: Id, @Body({ schema: gradingUpdateSchema }) body: z.infer<typeof gradingUpdateSchema>) { return this.config.updateGradingSystem(school.schoolId, p.id, auth.user.id, body); }

  @RequireSchoolPermission(P.GRADING_MANAGE) @Post('grading-systems/:id/versions')
  addGradingVersion(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) p: Id, @Body({ schema: gradingVersionSchema }) body: z.infer<typeof gradingVersionSchema>) { return this.config.addGradingVersion(school.schoolId, p.id, auth.user.id, body); }

  @RequireSchoolPermission(P.READ) @Get('types')
  types(@CurrentSchool() school: Ctx) { return this.config.types(school.schoolId); }

  @RequireSchoolPermission(P.GRADING_MANAGE) @Post('types')
  createType(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: examTypeSchema }) body: z.infer<typeof examTypeSchema>) { return this.config.saveType(school.schoolId, auth.user.id, body); }

  @RequireSchoolPermission(P.GRADING_MANAGE) @Put('types/:id')
  updateType(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) p: Id, @Body({ schema: examTypeSchema }) body: z.infer<typeof examTypeSchema>) { return this.config.saveType(school.schoolId, auth.user.id, body, p.id); }

  @RequireSchoolPermission(P.GRADING_MANAGE) @Delete('types/:id')
  removeType(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) p: Id) { return this.config.removeType(school.schoolId, p.id, auth.user.id); }

  // --- Examinations ---

  @RequireSchoolPermission(P.READ) @Get('examinations')
  list(@CurrentSchool() school: Ctx, @Query({ schema: examQuery }) q: z.infer<typeof examQuery>) { return this.config.list(school.schoolId, q); }

  @RequireSchoolPermission(P.MANAGE) @Post('examinations')
  create(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: examSchema }) body: z.infer<typeof examSchema>) { return this.config.create(school.schoolId, auth.user.id, body); }

  @RequireSchoolPermission(P.READ) @Get('examinations/:id')
  get(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) p: Id) { return this.config.get(school.schoolId, p.id); }

  @RequireSchoolPermission(P.MANAGE) @Patch('examinations/:id')
  update(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) p: Id, @Body({ schema: examUpdateSchema }) body: z.infer<typeof examUpdateSchema>) { return this.config.update(school.schoolId, p.id, auth.user.id, body); }

  @RequireSchoolPermission(P.MANAGE) @Delete('examinations/:id')
  remove(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) p: Id) { return this.config.remove(school.schoolId, p.id, auth.user.id); }

  @RequireSchoolPermission(P.MANAGE) @HttpCode(200) @Post('examinations/:id/activate')
  activate(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) p: Id) { return this.config.setStatus(school.schoolId, p.id, auth.user.id, 'ACTIVE'); }

  @RequireSchoolPermission(P.MANAGE) @HttpCode(200) @Post('examinations/:id/close')
  close(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) p: Id) { return this.config.setStatus(school.schoolId, p.id, auth.user.id, 'CLOSED'); }

  @RequireSchoolPermission(P.MANAGE) @Post('examinations/:id/components')
  addComponent(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) p: Id, @Body({ schema: componentSchema }) body: z.infer<typeof componentSchema>) { return this.config.addComponent(school.schoolId, p.id, auth.user.id, body); }

  @RequireSchoolPermission(P.MANAGE) @Patch('examinations/:id/components/:componentId')
  updateComponent(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: componentParams }) p: { id: string; componentId: string }, @Body({ schema: componentUpdateSchema }) body: z.infer<typeof componentUpdateSchema>) { return this.config.updateComponent(school.schoolId, p.id, p.componentId, auth.user.id, body); }

  @RequireSchoolPermission(P.MANAGE) @Delete('examinations/:id/components/:componentId')
  removeComponent(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: componentParams }) p: { id: string; componentId: string }) { return this.config.removeComponent(school.schoolId, p.id, p.componentId, auth.user.id); }

  // --- Scores ---

  @RequireSchoolPermission(P.READ) @Get('examinations/:id/sheets')
  async sheets(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) p: Id) { return this.scores.sheets(school.schoolId, await this.support.scopeOf(school), p.id); }

  @RequireSchoolPermission(P.READ) @Get('examinations/:id/sheet')
  async sheet(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) p: Id, @Query({ schema: sheetQuery }) q: z.infer<typeof sheetQuery>) { return this.scores.sheet(school.schoolId, await this.support.scopeOf(school), p.id, q.subjectId, q.unitId); }

  @RequireSchoolPermission(P.SCORES_ENTER) @Put('examinations/:id/scores')
  async enter(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) p: Id, @Body({ schema: scoresSchema }) body: z.infer<typeof scoresSchema>) { return this.scores.enter(school, await this.support.scopeOf(school), p.id, body); }

  // --- Results ---

  @RequireSchoolPermission(P.READ) @Get('examinations/:id/results')
  async batch(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) p: Id, @Query({ schema: sheetQuery }) q: z.infer<typeof sheetQuery>) { return this.results.batch(school.schoolId, await this.support.scopeOf(school), p.id, q.subjectId, q.unitId); }

  @RequireSchoolPermission(P.RESULTS_REVIEW) @HttpCode(200) @Post('examinations/:id/results/calculate')
  async calculate(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) p: Id, @Body({ schema: batchSchema }) b: z.infer<typeof batchSchema>) { return this.results.calculate(school, await this.support.scopeOf(school), p.id, b.subjectId, b.unitId); }

  @RequireSchoolPermission(P.RESULTS_REVIEW) @HttpCode(200) @Post('examinations/:id/results/review')
  async review(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) p: Id, @Body({ schema: batchSchema }) b: z.infer<typeof batchSchema>) { return this.results.review(school, await this.support.scopeOf(school), p.id, b.subjectId, b.unitId); }

  @RequireSchoolPermission(P.RESULTS_REVIEW) @HttpCode(200) @Post('examinations/:id/results/return')
  async sendBack(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) p: Id, @Body({ schema: returnSchema }) b: z.infer<typeof returnSchema>) { return this.results.sendBack(school, await this.support.scopeOf(school), p.id, b.subjectId, b.unitId, b.reason); }

  @RequireSchoolPermission(P.RESULTS_APPROVE) @HttpCode(200) @Post('examinations/:id/results/approve')
  async approve(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) p: Id, @Body({ schema: batchSchema }) b: z.infer<typeof batchSchema>) { return this.results.approve(school, await this.support.scopeOf(school), p.id, b.subjectId, b.unitId); }

  @RequireSchoolPermission(P.RESULTS_FINALIZE) @HttpCode(200) @Post('examinations/:id/results/finalize')
  async finalize(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) p: Id, @Body({ schema: batchSchema }) b: z.infer<typeof batchSchema>) { return this.results.finalize(school, await this.support.scopeOf(school), p.id, b.subjectId, b.unitId); }

  @RequireSchoolPermission(P.RESULTS_CORRECT) @HttpCode(200) @Post('results/:resultId/corrections')
  async correct(@CurrentSchool() school: Ctx, @Param({ schema: resultIdParams }) p: { resultId: string }, @Body({ schema: correctionSchema }) body: z.infer<typeof correctionSchema>) { return this.results.correct(school, await this.support.scopeOf(school), p.resultId, body); }

  // --- History, reports, export ---

  @RequireSchoolPermission(P.HISTORY_READ) @Get('students/:studentId')
  async history(@CurrentSchool() school: Ctx, @Param({ schema: studentParams }) p: { studentId: string }, @Query({ schema: historyQuery }) q: z.infer<typeof historyQuery>) { return this.results.history(school.schoolId, await this.support.scopeOf(school), p.studentId, q.academicYearId); }

  @RequireSchoolPermission(P.REPORTS_READ) @Get('reports/results')
  async reportResults(@CurrentSchool() school: Ctx, @Query({ schema: resultQuery }) q: z.infer<typeof resultQuery>) { return this.reports.results(school.schoolId, await this.support.scopeOf(school), q); }

  @RequireSchoolPermission(P.REPORTS_READ) @Get('reports/summary')
  async reportSummary(@CurrentSchool() school: Ctx, @Query({ schema: reportQuery }) q: z.infer<typeof reportQuery>) { return this.reports.summary(school.schoolId, await this.support.scopeOf(school), q); }

  @RequireSchoolPermission(P.REPORTS_READ) @Get('reports/missing-scores')
  async reportMissing(@CurrentSchool() school: Ctx, @Query({ schema: reportQuery }) q: z.infer<typeof reportQuery>) { return this.reports.missing(school.schoolId, await this.support.scopeOf(school), q); }

  @RequireSchoolPermission(P.EXPORT) @Get('export')
  async export(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Query({ schema: exportQuery }) q: z.infer<typeof exportQuery>, @Res({ passthrough: true }) response: Response) {
    const csv = await this.reports.exportCsv(school.schoolId, auth.user.id, await this.support.scopeOf(school), q);
    response.setHeader('Content-Disposition', `attachment; filename="results-${q.kind}.csv"`);
    return new StreamableFile(Buffer.from(csv, 'utf8'), { type: 'text/csv; charset=utf-8' });
  }
}
