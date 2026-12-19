import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentAuth, CurrentSchool, RequireSchoolPermission } from '../access/access.decorators.js';
import { StaffPermissions as P } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import type { AuthContext } from '../common/request.types.js';
import { DepartmentsService } from './departments.service.js';
import { StaffDocumentsService } from './staff-documents.service.js';
import { StaffReportsService } from './staff-reports.service.js';
import {
  accountSchema, assignmentEndSchema, assignmentQuery, assignmentSchema, assignmentUpdateSchema, departmentMemberParams, departmentMemberSchema,
  departmentSchema, departmentSetSchema, departmentUpdateSchema, designationSchema, designationUpdateSchema, documentListQuery, documentParams,
  documentUpdateSchema, documentUploadQuery, historyQuery, idParams, reportQuery, staffQuery, staffSchema, staffStatusSchema, staffUpdateSchema,
  teachingViewQuery,
} from './staff-schemas.js';
import { StaffService } from './staff.service.js';
import { TeachingService } from './teaching.service.js';
import type { z } from 'zod';

type Id = { id: string };
type Ctx = SchoolContext;
const contentTypeOf = (request: Request) => request.headers['content-type']?.split(';')[0].trim().toLowerCase();

/**
 * Staff records of the school in the path. Every route declares its
 * permission; the school comes from the path and is checked against the
 * caller's membership before anything runs. Routes with fixed names are
 * declared before `:id` ones.
 */
@Controller('schools/:schoolId/staff')
export class StaffController {
  constructor(
    private readonly staff: StaffService,
    private readonly reports: StaffReportsService,
    private readonly departments: DepartmentsService,
    private readonly documents: StaffDocumentsService,
  ) {}

  @RequireSchoolPermission(P.STAFF_READ)
  @Get()
  list(@CurrentSchool() school: Ctx, @Query({ schema: staffQuery }) query: z.infer<typeof staffQuery>) {
    return this.staff.list(school.schoolId, query);
  }

  @RequireSchoolPermission(P.REPORTS_READ)
  @Get('export')
  async export(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Query({ schema: staffQuery }) query: z.infer<typeof staffQuery>, @Res({ passthrough: true }) response: Response) {
    const csv = await this.reports.exportCsv(school.schoolId, auth.user.id, query);
    response.setHeader('Content-Disposition', 'attachment; filename="staff.csv"');
    return new StreamableFile(Buffer.from(csv, 'utf8'), { type: 'text/csv; charset=utf-8' });
  }

  @RequireSchoolPermission(P.REPORTS_READ)
  @Get('summary')
  summary(@CurrentSchool() school: Ctx, @Query({ schema: reportQuery }) { academicYearId }: { academicYearId?: string }) {
    return this.reports.summary(school.schoolId, academicYearId);
  }

  @RequireSchoolPermission(P.REPORTS_READ)
  @Get('history')
  history(@CurrentSchool() school: Ctx, @Query({ schema: historyQuery }) query: { limit: number; staffId?: string }) {
    return this.reports.history(school.schoolId, query);
  }

  @RequireSchoolPermission(P.ACCOUNTS_MANAGE)
  @Get('account-candidates')
  candidates(@CurrentSchool() school: Ctx) {
    return this.staff.accountCandidates(school.schoolId);
  }

  @RequireSchoolPermission(P.STAFF_MANAGE)
  @Post()
  create(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: staffSchema }) body: z.infer<typeof staffSchema>) {
    return this.staff.create(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.STAFF_READ)
  @Get(':id')
  get(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) { id }: Id) {
    return this.staff.get(school.schoolId, id);
  }

  @RequireSchoolPermission(P.STAFF_MANAGE)
  @Patch(':id')
  update(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: staffUpdateSchema }) body: z.infer<typeof staffUpdateSchema>) {
    return this.staff.update(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.STAFF_MANAGE)
  @HttpCode(200)
  @Post(':id/status')
  status(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: staffStatusSchema }) body: z.infer<typeof staffStatusSchema>) {
    return this.staff.changeStatus(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.STAFF_MANAGE)
  @Delete(':id')
  remove(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    return this.staff.remove(school.schoolId, auth.user.id, id);
  }

  // --- Account ---
  @RequireSchoolPermission(P.ACCOUNTS_MANAGE)
  @Put(':id/account')
  link(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: accountSchema }) { userId }: { userId: string }) {
    return this.staff.linkAccount(school.schoolId, auth.user.id, id, userId);
  }

  @RequireSchoolPermission(P.ACCOUNTS_MANAGE)
  @Delete(':id/account')
  unlink(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    return this.staff.unlinkAccount(school.schoolId, auth.user.id, id);
  }

  // --- Photograph ---
  @RequireSchoolPermission(P.STAFF_READ)
  @Get(':id/photo')
  async photo(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) { id }: Id, @Res({ passthrough: true }) response: Response) {
    const photo = await this.staff.photo(school.schoolId, id);
    response.setHeader('ETag', `"${photo.version}"`);
    return new StreamableFile(photo.data, { type: photo.contentType, disposition: 'inline', length: photo.data.length });
  }

  @RequireSchoolPermission(P.STAFF_MANAGE)
  @Put(':id/photo')
  setPhoto(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Req() request: Request) {
    return this.staff.setPhoto(school.schoolId, auth.user.id, id, request.body, contentTypeOf(request));
  }

  @RequireSchoolPermission(P.STAFF_MANAGE)
  @Delete(':id/photo')
  removePhoto(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    return this.staff.removePhoto(school.schoolId, auth.user.id, id);
  }

  // --- Departments of one person ---
  @RequireSchoolPermission(P.DEPARTMENTS_MANAGE)
  @Put(':id/departments')
  setDepartments(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: departmentSetSchema }) { departmentIds }: { departmentIds: string[] }) {
    return this.departments.setForStaff(school.schoolId, auth.user.id, id, departmentIds);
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
}

@Controller('schools/:schoolId')
export class DepartmentsController {
  constructor(private readonly departments: DepartmentsService) {}

  @RequireSchoolPermission(P.STAFF_READ)
  @Get('staff-departments')
  list(@CurrentSchool() school: Ctx) {
    return this.departments.list(school.schoolId);
  }

  @RequireSchoolPermission(P.STAFF_READ)
  @Get('staff-departments/:id')
  get(@CurrentSchool() school: Ctx, @Param({ schema: idParams }) { id }: Id) {
    return this.departments.get(school.schoolId, id);
  }

  @RequireSchoolPermission(P.DEPARTMENTS_MANAGE)
  @Post('staff-departments')
  create(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: departmentSchema }) body: z.infer<typeof departmentSchema>) {
    return this.departments.create(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.DEPARTMENTS_MANAGE)
  @Patch('staff-departments/:id')
  update(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: departmentUpdateSchema }) body: z.infer<typeof departmentUpdateSchema>) {
    return this.departments.update(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.DEPARTMENTS_MANAGE)
  @Delete('staff-departments/:id')
  remove(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    return this.departments.remove(school.schoolId, auth.user.id, id);
  }

  @RequireSchoolPermission(P.DEPARTMENTS_MANAGE)
  @Post('staff-departments/:id/members')
  addMember(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: departmentMemberSchema }) { staffId }: { staffId: string }) {
    return this.departments.addMember(school.schoolId, auth.user.id, id, staffId);
  }

  @RequireSchoolPermission(P.DEPARTMENTS_MANAGE)
  @Delete('staff-departments/:id/members/:staffId')
  removeMember(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: departmentMemberParams }) { id, staffId }: { id: string; staffId: string }) {
    return this.departments.removeMember(school.schoolId, auth.user.id, id, staffId);
  }

  @RequireSchoolPermission(P.DEPARTMENTS_MANAGE)
  @Post('staff-designations')
  createDesignation(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: designationSchema }) body: z.infer<typeof designationSchema>) {
    return this.departments.createDesignation(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.DEPARTMENTS_MANAGE)
  @Patch('staff-designations/:id')
  updateDesignation(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: designationUpdateSchema }) body: z.infer<typeof designationUpdateSchema>) {
    return this.departments.updateDesignation(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.DEPARTMENTS_MANAGE)
  @Delete('staff-designations/:id')
  removeDesignation(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id) {
    return this.departments.removeDesignation(school.schoolId, auth.user.id, id);
  }
}

@Controller('schools/:schoolId')
export class TeachingController {
  constructor(private readonly teaching: TeachingService) {}

  @RequireSchoolPermission(P.TEACHING_READ)
  @Get('teaching-assignments')
  list(@CurrentSchool() school: Ctx, @Query({ schema: assignmentQuery }) query: z.infer<typeof assignmentQuery>) {
    return this.teaching.list(school.schoolId, query);
  }

  @RequireSchoolPermission(P.TEACHING_READ)
  @Get('teaching-view')
  view(@CurrentSchool() school: Ctx, @Query({ schema: teachingViewQuery }) { academicYearId, state }: z.infer<typeof teachingViewQuery>) {
    return this.teaching.view(school.schoolId, academicYearId, state);
  }

  @RequireSchoolPermission(P.TEACHING_MANAGE)
  @Post('teaching-assignments')
  create(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Body({ schema: assignmentSchema }) body: z.infer<typeof assignmentSchema>) {
    return this.teaching.create(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.TEACHING_MANAGE)
  @Patch('teaching-assignments/:id')
  update(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: assignmentUpdateSchema }) body: z.infer<typeof assignmentUpdateSchema>) {
    return this.teaching.update(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.TEACHING_MANAGE)
  @HttpCode(200)
  @Post('teaching-assignments/:id/end')
  end(@CurrentSchool() school: Ctx, @CurrentAuth() auth: AuthContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: assignmentEndSchema }) body: z.infer<typeof assignmentEndSchema>) {
    return this.teaching.end(school.schoolId, auth.user.id, id, body);
  }
}
