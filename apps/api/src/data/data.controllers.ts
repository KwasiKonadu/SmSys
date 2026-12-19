import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { CurrentSchool, RequireSchoolPermission } from '../access/access.decorators.js';
import { DataPermissions as P } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import { ExportService } from './export/export.service.js';
import { ImportService } from './import/import.service.js';
import { approveSchema, exportSchema, idParams, mapSchema, pageQuery, rowParams, rowSchema, rowsQuery, templateQuery, templateSchema, uploadQuery } from './schemas.js';

type Id = { id: string };

const attach = (response: Response, file: { data: Buffer; fileName: string }, type: string) => {
  response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
  return new StreamableFile(file.data, { type, length: file.data.length });
};

/**
 * Imports of the school in the path. Each route needs its import permission; the service then also demands the
 * permission of the records themselves wherever rows are seen or written.
 */
@Controller('schools/:schoolId/imports')
export class ImportsController {
  constructor(private readonly imports: ImportService) {}

  @RequireSchoolPermission(P.IMPORTS_READ)
  @Get('types')
  types(@CurrentSchool() school: SchoolContext) {
    return this.imports.types(school);
  }

  @RequireSchoolPermission(P.IMPORTS_READ)
  @Get('limits')
  limits() {
    return this.imports.limits();
  }

  @RequireSchoolPermission(P.IMPORTS_READ)
  @Get('templates')
  templates(@CurrentSchool() school: SchoolContext, @Query({ schema: templateQuery }) { type }: z.infer<typeof templateQuery>) {
    return this.imports.templates(school.schoolId, type);
  }

  @RequireSchoolPermission(P.TEMPLATES_MANAGE)
  @Post('templates')
  saveTemplate(@CurrentSchool() school: SchoolContext, @Body({ schema: templateSchema }) body: z.infer<typeof templateSchema>) {
    return this.imports.saveTemplate(school, body);
  }

  @RequireSchoolPermission(P.TEMPLATES_MANAGE)
  @Delete('templates/:id')
  removeTemplate(@CurrentSchool() school: SchoolContext, @Param({ schema: idParams }) { id }: Id) {
    return this.imports.removeTemplate(school, id);
  }

  @RequireSchoolPermission(P.IMPORTS_READ)
  @Get()
  list(@CurrentSchool() school: SchoolContext, @Query({ schema: pageQuery }) query: z.infer<typeof pageQuery>) {
    return this.imports.list(school.schoolId, query);
  }

  /** The body is the file's own bytes, whatever the browser calls them. */
  @RequireSchoolPermission(P.IMPORTS_MANAGE)
  @Post()
  upload(@CurrentSchool() school: SchoolContext, @Query({ schema: uploadQuery }) query: z.infer<typeof uploadQuery>, @Req() request: Request) {
    return this.imports.upload(school, { ...query, bytes: request.body as unknown });
  }

  @RequireSchoolPermission(P.IMPORTS_READ)
  @Get(':id')
  get(@CurrentSchool() school: SchoolContext, @Param({ schema: idParams }) { id }: Id) {
    return this.imports.get(school.schoolId, id);
  }

  @RequireSchoolPermission(P.IMPORTS_REVIEW)
  @Get(':id/rows')
  rows(@CurrentSchool() school: SchoolContext, @Param({ schema: idParams }) { id }: Id, @Query({ schema: rowsQuery }) query: z.infer<typeof rowsQuery>) {
    return this.imports.rows(school, id, query);
  }

  @RequireSchoolPermission(P.IMPORTS_REVIEW)
  @Get(':id/errors.csv')
  async errors(@CurrentSchool() school: SchoolContext, @Param({ schema: idParams }) { id }: Id, @Res({ passthrough: true }) response: Response) {
    return attach(response, await this.imports.errorReport(school, id), 'text/csv; charset=utf-8');
  }

  @RequireSchoolPermission(P.IMPORTS_MANAGE)
  @Put(':id/mapping')
  map(@CurrentSchool() school: SchoolContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: mapSchema }) body: z.infer<typeof mapSchema>) {
    return this.imports.map(school, id, body);
  }

  @RequireSchoolPermission(P.IMPORTS_MANAGE)
  @Patch(':id/rows/:number')
  editRow(@CurrentSchool() school: SchoolContext, @Param({ schema: rowParams }) { id, number }: z.infer<typeof rowParams>, @Body({ schema: rowSchema }) body: z.infer<typeof rowSchema>) {
    return this.imports.editRow(school, id, number, body);
  }

  @RequireSchoolPermission(P.IMPORTS_APPROVE)
  @Post(':id/approve')
  @HttpCode(200)
  approve(@CurrentSchool() school: SchoolContext, @Param({ schema: idParams }) { id }: Id, @Body({ schema: approveSchema }) body: z.infer<typeof approveSchema>) {
    return this.imports.approve(school, id, body);
  }

  @RequireSchoolPermission(P.IMPORTS_MANAGE)
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentSchool() school: SchoolContext, @Param({ schema: idParams }) { id }: Id) {
    return this.imports.cancel(school, id);
  }

  @RequireSchoolPermission(P.IMPORTS_APPROVE)
  @Post(':id/retry')
  @HttpCode(200)
  retry(@CurrentSchool() school: SchoolContext, @Param({ schema: idParams }) { id }: Id) {
    return this.imports.retry(school, id);
  }
}

@Controller('schools/:schoolId/exports')
export class ExportsController {
  constructor(private readonly exports: ExportService) {}

  @RequireSchoolPermission(P.EXPORTS_MANAGE)
  @Get('kinds')
  kinds(@CurrentSchool() school: SchoolContext) {
    return this.exports.kinds(school);
  }

  @RequireSchoolPermission(P.EXPORTS_MANAGE)
  @Get()
  list(@CurrentSchool() school: SchoolContext, @Query({ schema: pageQuery }) query: z.infer<typeof pageQuery>) {
    return this.exports.list(school.schoolId, query);
  }

  @RequireSchoolPermission(P.EXPORTS_MANAGE)
  @Post()
  request(@CurrentSchool() school: SchoolContext, @Body({ schema: exportSchema }) body: z.infer<typeof exportSchema>) {
    return this.exports.request(school, body);
  }

  @RequireSchoolPermission(P.EXPORTS_MANAGE)
  @Get(':id')
  get(@CurrentSchool() school: SchoolContext, @Param({ schema: idParams }) { id }: Id) {
    return this.exports.get(school.schoolId, id);
  }

  @RequireSchoolPermission(P.EXPORTS_DOWNLOAD)
  @Get(':id/file')
  async file(@CurrentSchool() school: SchoolContext, @Param({ schema: idParams }) { id }: Id, @Res({ passthrough: true }) response: Response) {
    const file = await this.exports.download(school, id);
    const stream = file.handle.createReadStream();
    response.on('close', () => stream.destroy());
    response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    return new StreamableFile(stream, { type: file.contentType, length: file.size });
  }
}
