import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { CurrentAuth, CurrentSchool, RequireSchoolPermission } from '../access/access.decorators.js';
import { StudentPermissions as P } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import type { AuthContext } from '../common/request.types.js';
import { EnrollmentsService } from './enrollments.service.js';
import { GuardiansService } from './guardians.service.js';
import { SuspensionsService } from './suspensions.service.js';
import { ProgressionService } from './progression.service.js';
import { StudentDocumentsService } from './student-documents.service.js';
import { StudentReportsService } from './student-reports.service.js';
import {
  documentListQuery, documentParams, documentUpdateSchema, documentUploadQuery, electivesSchema, endEnrollmentSchema, enrollmentQuery, enrollSchema, guardianEndSchema,
  guardianListQuery, guardianSchema, guardianUpdateSchema, historyQuery, idParams, peopleQuery, personParams, placementSchema, progressionQuery,
  progressionSchema, relationParams, reportQuery, studentQuery, studentSchema, studentStatusSchema, studentUpdateSchema, suspensionParams, suspensionSchema,
} from './student-schemas.js';
import { StudentsService } from './students.service.js';

type Id = { id: string };
type Ctx = SchoolContext;
const contentTypeOf = (request: Request) => request.headers['content-type']?.split(';')[0].trim().toLowerCase();

/**
 * Students of the school in the path. Every route declares its permission;
 * the school comes from the path and is checked against the caller's
 * membership first. Routes with fixed names are declared before `:id` ones.
 */
@Controller('schools/:schoolId/students')
export class StudentsController {
  constructor(
    private readonly students: StudentsService,
    private readonly reports: StudentReportsService,
    private readonly documents: StudentDocumentsService,
    private readonly guardians: GuardiansService,
    private readonly suspensions: SuspensionsService,
    private readonly enrollments: EnrollmentsService,
  ) {}

  @RequireSchoolPermission(P.STUDENTS_READ)
  @Get()
  list(@CurrentSchool() school: Ctx, @Query({ schema: studentQuery }) query: z.infer<typeof studentQuery>) {
    return this.students.list(school.schoolId, query);
  }

  @RequireSchoolPermission(P.REPORTS_READ)
  @Get('export')
  async export(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Query({ schema: studentQuery }) query: z.infer<typeof studentQuery>, @Res({ passthrough: true }) response: Response) {
    const csv = await this.reports.exportCsv(school.schoolId, auth.user.id, query);
    response.setHeader('Content-Disposition', 'attachment; filename="students.csv"');
    return new StreamableFile(Buffer.from(csv, 'utf8'), { type: 'text/csv; charset=utf-8' });
  }

  @RequireSchoolPermission(P.REPORTS_READ)
  @Get('summary')
  summary(@CurrentSchool() school: Ctx, @Query({ schema: reportQuery }) { academicYearId }: { academicYearId?: string }) {
    return this.reports.summary(school.schoolId, academicYearId);
  }

  @RequireSchoolPermission(P.REPORTS_READ)
  @Get('history')
  history(@CurrentSchool() school: Ctx, @Query({ schema: historyQuery }) query: { limit: number; studentId?: string }) {
    return this.reports.history(school.schoolId, query);
  }

  @RequireSchoolPermission(P.STUDENTS_MANAGE)
  @Post()
  create(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: studentSchema }) body: z.infer<typeof studentSchema>) {
    return this.students.create(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.STUDENTS_READ)
  @Get(':id')
  get(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) { id }: Id) {
    return this.students.get(school.schoolId, id);
  }

  @RequireSchoolPermission(P.STUDENTS_MANAGE)
  @Patch(':id')
  update(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: studentUpdateSchema }) body: z.infer<typeof studentUpdateSchema>) {
    return this.students.update(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.STUDENTS_MANAGE)
  @HttpCode(200)
  @Post(':id/status')
  status(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: studentStatusSchema }) body: z.infer<typeof studentStatusSchema>) {
    return this.students.changeStatus(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.STUDENTS_MANAGE)
  @Delete(':id')
  remove(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    return this.students.remove(school.schoolId, auth.user.id, id);
  }

  // --- Photograph ---
  @RequireSchoolPermission(P.STUDENTS_READ)
  @Get(':id/photo')
  async photo(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) { id }: Id, @Res({ passthrough: true }) response: Response) {
    const photo = await this.students.photo(school.schoolId, id);
    response.setHeader('ETag', `"${photo.version}"`);
    return new StreamableFile(photo.data, { type: photo.contentType, disposition: 'inline', length: photo.data.length });
  }

  @RequireSchoolPermission(P.STUDENTS_MANAGE)
  @Put(':id/photo')
  setPhoto(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Req() request: Request) {
    return this.students.setPhoto(school.schoolId, auth.user.id, id, request.body, contentTypeOf(request));
  }

  @RequireSchoolPermission(P.STUDENTS_MANAGE)
  @Delete(':id/photo')
  removePhoto(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    return this.students.removePhoto(school.schoolId, auth.user.id, id);
  }

  // --- Documents ---
  @RequireSchoolPermission(P.DOCUMENTS_READ)
  @Get(':id/documents')
  documentList(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) { id }: Id, @Query({ schema: documentListQuery }) { includeRemoved }: { includeRemoved: boolean }) {
    return this.documents.list(school.schoolId, id, includeRemoved);
  }

  @RequireSchoolPermission(P.DOCUMENTS_MANAGE)
  @Post(':id/documents')
  upload(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Query({ schema: documentUploadQuery }) query: z.infer<typeof documentUploadQuery>, @Req() request: Request) {
    return this.documents.upload(school.schoolId, auth.user.id, id, { ...query, contentType: contentTypeOf(request), bytes: request.body });
  }

  @RequireSchoolPermission(P.DOCUMENTS_READ)
  @Get(':id/documents/:documentId/content')
  async download(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: documentParams }) { id, documentId }: { id: string; documentId: string }) {
    const file = await this.documents.content(school.schoolId, id, documentId, auth.user.id);
    return new StreamableFile(file.data, {
      type: file.contentType,
      disposition: `attachment; filename="${file.fileName.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      length: file.data.length,
    });
  }

  @RequireSchoolPermission(P.DOCUMENTS_MANAGE)
  @Patch(':id/documents/:documentId')
  documentUpdate(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: documentParams }) { id, documentId }: { id: string; documentId: string }, @Body({ schema: documentUpdateSchema }) body: z.infer<typeof documentUpdateSchema>) {
    return this.documents.update(school.schoolId, auth.user.id, id, documentId, body);
  }

  @RequireSchoolPermission(P.DOCUMENTS_MANAGE)
  @Delete(':id/documents/:documentId')
  documentRemove(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: documentParams }) { id, documentId }: { id: string; documentId: string }) {
    return this.documents.remove(school.schoolId, auth.user.id, id, documentId);
  }

  // --- Guardians ---
  @RequireSchoolPermission(P.GUARDIANS_READ)
  @Get(':id/guardians')
  guardianList(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) { id }: Id, @Query({ schema: guardianListQuery }) { includeEnded }: { includeEnded: boolean }) {
    return this.guardians.list(school.schoolId, id, includeEnded);
  }

  @RequireSchoolPermission(P.GUARDIANS_MANAGE)
  @Post(':id/guardians')
  guardianAdd(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: guardianSchema }) body: z.infer<typeof guardianSchema>) {
    return this.guardians.add(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.GUARDIANS_MANAGE)
  @Patch(':id/guardians/:relationId')
  guardianUpdate(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: relationParams }) { id, relationId }: { id: string; relationId: string }, @Body({ schema: guardianUpdateSchema }) body: z.infer<typeof guardianUpdateSchema>) {
    return this.guardians.update(school.schoolId, auth.user.id, id, relationId, body);
  }

  @RequireSchoolPermission(P.GUARDIANS_MANAGE)
  @HttpCode(200)
  @Post(':id/guardians/:relationId/end')
  guardianEnd(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: relationParams }) { id, relationId }: { id: string; relationId: string }, @Body({ schema: guardianEndSchema }) body: z.infer<typeof guardianEndSchema>) {
    return this.guardians.end(school.schoolId, auth.user.id, id, relationId, body);
  }

  // --- Suspensions ---
  @RequireSchoolPermission(P.STUDENTS_READ)
  @Get(':id/suspensions')
  suspensionList(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) { id }: Id) {
    return this.suspensions.list(school.schoolId, id);
  }

  @RequireSchoolPermission(P.STUDENTS_MANAGE)
  @Post(':id/suspensions')
  suspend(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: suspensionSchema }) body: z.infer<typeof suspensionSchema>) {
    return this.suspensions.suspend(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.STUDENTS_MANAGE)
  @HttpCode(200)
  @Post(':id/suspensions/:suspensionId/lift')
  lift(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: suspensionParams }) { id, suspensionId }: { id: string; suspensionId: string }) {
    return this.suspensions.lift(school.schoolId, auth.user.id, id, suspensionId);
  }

  // --- Enrolment of one student ---
  @RequireSchoolPermission(P.ENROLLMENTS_READ)
  @Get(':id/subjects')
  subjects(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) { id }: Id) {
    return this.enrollments.subjects(school.schoolId, id);
  }

  @RequireSchoolPermission(P.ENROLLMENTS_READ)
  @Get(':id/enrollments')
  enrollmentHistory(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) { id }: Id) {
    return this.enrollments.history(school.schoolId, id);
  }

  @RequireSchoolPermission(P.ENROLLMENTS_MANAGE)
  @Post(':id/enrollments')
  enroll(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: enrollSchema }) body: z.infer<typeof enrollSchema>) {
    return this.enrollments.enroll(school.schoolId, auth.user.id, id, body);
  }
}

@Controller('schools/:schoolId')
export class EnrollmentsController {
  constructor(
    private readonly enrollments: EnrollmentsService,
    private readonly progression: ProgressionService,
    private readonly guardians: GuardiansService,
  ) {}

  @RequireSchoolPermission(P.ENROLLMENTS_READ)
  @Get('enrollments')
  list(@CurrentSchool() school: Ctx, @Query({ schema: enrollmentQuery }) query: z.infer<typeof enrollmentQuery>) {
    return this.enrollments.list(school.schoolId, query);
  }

  @RequireSchoolPermission(P.ENROLLMENTS_MANAGE)
  @Patch('enrollments/:id')
  place(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: placementSchema }) body: z.infer<typeof placementSchema>) {
    return this.enrollments.place(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.ENROLLMENTS_MANAGE)
  @HttpCode(200)
  @Post('enrollments/:id/electives')
  electives(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: electivesSchema }) body: z.infer<typeof electivesSchema>) {
    return this.enrollments.chooseElectives(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.ENROLLMENTS_MANAGE)
  @HttpCode(200)
  @Post('enrollments/:id/end')
  end(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: endEnrollmentSchema }) body: z.infer<typeof endEnrollmentSchema>) {
    return this.enrollments.end(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.PROGRESSION_MANAGE)
  @Get('progression/preview')
  preview(@CurrentSchool() school: Ctx, @Query({ schema: progressionQuery }) query: z.infer<typeof progressionQuery>) {
    return this.progression.preview(school.schoolId, query);
  }

  @RequireSchoolPermission(P.PROGRESSION_MANAGE)
  @Post('progression')
  confirm(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: progressionSchema }) body: z.infer<typeof progressionSchema>) {
    return this.progression.confirm(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.ENROLLMENTS_READ)
  @Get('progression-batches')
  batches(@CurrentSchool() school: Ctx) {
    return this.progression.batches(school.schoolId);
  }

  @RequireSchoolPermission(P.ENROLLMENTS_READ)
  @Get('progression-batches/:id')
  batch(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) { id }: Id) {
    return this.progression.batch(school.schoolId, id);
  }

  // --- Guardians as people (siblings share one) ---
  @RequireSchoolPermission(P.GUARDIANS_READ)
  @Get('guardians')
  people(@CurrentSchool() school: Ctx, @Query({ schema: peopleQuery }) { search }: { search: string }) {
    return this.guardians.searchPeople(school.schoolId, search);
  }

  @RequireSchoolPermission(P.GUARDIANS_READ)
  @Get('guardians/:personId')
  person(@CurrentSchool() school: Ctx, @Param({ schema: personParams }) { personId }: { personId: string }) {
    return this.guardians.person(school.schoolId, personId);
  }
}
