import { Body, Controller, Get, Param, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentSchool, RequireSchoolPermission } from '../access/access.decorators.js';
import { ReportPermissions as R } from '../access/permissions/reports.permissions.js';
import { SchoolPermissions } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import { DashboardService } from './dashboard.service.js';
import { reportFilters } from './filters.js';
import { ProcurementDashboardService } from './procurement-dashboard.service.js';
import { ReportExportsService } from './report-exports.service.js';
import { ReportingService } from './reporting.service.js';

const school = z.object({ schoolId: z.uuid() });
const reportParams = z.object({ schoolId: z.uuid(), key: z.string().regex(/^[a-z-]{2,60}$/) });
const fileParams = z.object({ schoolId: z.uuid(), id: z.uuid() });
const sorting = { sort: z.string().max(40).optional(), direction: z.enum(['asc', 'desc']).optional() };
const resultsQuery = reportFilters.extend({ ...sorting, page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50) });
const exportBody = z.object({ format: z.enum(['CSV', 'XLSX']), filters: reportFilters.default({}), columns: z.array(z.string().max(40)).max(40).optional(), ...sorting }).strict();
const dashboardQuery = z.object({ academicYearId: z.uuid().optional() }).strict();

/**
 * Reading needs membership of the school and then, per report, the permissions of the records it shows: opening
 * the catalogue or the overview grants nothing by itself.
 */
@Controller('schools/:schoolId')
export class ReportingController {
  constructor(
    private readonly reporting: ReportingService,
    private readonly dashboard: DashboardService,
    private readonly exports: ReportExportsService,
    private readonly procurement: ProcurementDashboardService,
  ) {}

  /** Which requests it covers is decided by what the person may see of them. */
  @RequireSchoolPermission(SchoolPermissions.PROFILE_READ)
  @Get('procurement/dashboard')
  procurementOverview(@CurrentSchool() ctx: SchoolContext, @Query({ schema: reportFilters }) q: z.infer<typeof reportFilters>) {
    return this.procurement.get(ctx, q);
  }

  @RequireSchoolPermission(SchoolPermissions.PROFILE_READ)
  @Get('dashboard')
  overview(@CurrentSchool() ctx: SchoolContext, @Query({ schema: dashboardQuery }) q: z.infer<typeof dashboardQuery>) {
    return this.dashboard.get(ctx, q.academicYearId);
  }

  @RequireSchoolPermission(SchoolPermissions.PROFILE_READ)
  @Get('reporting/reports')
  catalogue(@CurrentSchool() ctx: SchoolContext) {
    return this.reporting.catalogue(ctx);
  }

  @RequireSchoolPermission(SchoolPermissions.PROFILE_READ)
  @Get('reporting/reports/:key')
  describe(@CurrentSchool() ctx: SchoolContext, @Param({ schema: reportParams }) p: z.infer<typeof reportParams>) {
    return this.reporting.describe(ctx, p.key);
  }

  @RequireSchoolPermission(SchoolPermissions.PROFILE_READ)
  @Get('reporting/reports/:key/results')
  results(@CurrentSchool() ctx: SchoolContext, @Param({ schema: reportParams }) p: z.infer<typeof reportParams>, @Query({ schema: resultsQuery }) q: z.infer<typeof resultsQuery>) {
    const { sort, direction, page, pageSize, ...filters } = q;
    return this.reporting.run(ctx, p.key, { filters, sort, direction, page, pageSize });
  }

  @RequireSchoolPermission(R.EXPORT)
  @Post('reporting/reports/:key/exports')
  export(@CurrentSchool() ctx: SchoolContext, @Param({ schema: reportParams }) p: z.infer<typeof reportParams>, @Body({ schema: exportBody }) body: z.infer<typeof exportBody>) {
    return this.exports.request(ctx, p.key, body);
  }

  @RequireSchoolPermission(R.EXPORT)
  @Get('reporting/exports')
  files(@CurrentSchool() ctx: SchoolContext, @Param({ schema: school }) _p: z.infer<typeof school>) {
    return this.exports.list(ctx);
  }

  @RequireSchoolPermission(R.EXPORT)
  @Get('reporting/exports/:id/file')
  async file(@CurrentSchool() ctx: SchoolContext, @Param({ schema: fileParams }) p: z.infer<typeof fileParams>, @Res({ passthrough: true }) response: Response) {
    const file = await this.exports.download(ctx, p.id);
    const stream = file.handle.createReadStream();
    response.on('close', () => stream.destroy());
    response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    return new StreamableFile(stream, { type: file.contentType, length: file.size });
  }
}
