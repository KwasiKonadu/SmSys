import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { CurrentAuth, CurrentSchool, RequireAnySchoolPermission, RequireSchoolPermission } from '../access/access.decorators.js';
import { NotificationPermissions as N, ProcurementPermissions as P } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import type { AuthContext } from '../common/request.types.js';
import { ApprovalsService } from './approvals.service.js';
import { allRequestsQuery, approveSchema, cancelSchema, draftSchema, draftUpdateSchema, lineParams, lineUpdateSchema, newLineSchema, rejectSchema, requestParams, requestQuery, stampSchema } from './request-schemas.js';
import { RequestsService } from './requests.service.js';

type Id = { id: string };
type LineId = { id: string; lineId: string };
type Stamp = z.infer<typeof stampSchema>;

/**
 * Changes need `requests.create` and touch only the caller's own request. `requests.read_own` sees their own;
 * `requests.read`, `requests.approve` or `requests.reject` sees all of the school's.
 */
@Controller('schools/:schoolId/procurement')
export class RequestsController {
  constructor(
    private readonly requests: RequestsService,
    private readonly approvals: ApprovalsService,
  ) {}

  @RequireSchoolPermission(P.REQUESTS_CREATE)
  @Get('request-options')
  options(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext) {
    return this.requests.options(school.schoolId, auth.user.id);
  }

  @RequireSchoolPermission(P.REQUESTS_READ_OWN)
  @Get('requests')
  mine(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Query({ schema: requestQuery }) query: z.infer<typeof requestQuery>) {
    return this.requests.mine(school.schoolId, auth.user.id, query);
  }

  @RequireAnySchoolPermission(P.REQUESTS_READ_OWN, P.REQUESTS_READ, P.REQUESTS_APPROVE, P.REQUESTS_REJECT)
  @Get('requests/:id')
  view(@CurrentSchool() school: SchoolContext, @Param({ schema: requestParams }) { id }: Id) {
    return this.requests.view(school, id);
  }

  @RequireAnySchoolPermission(P.REQUESTS_READ, P.REQUESTS_APPROVE, P.REQUESTS_REJECT)
  @Get('school-requests')
  all(@CurrentSchool() school: SchoolContext, @Query({ schema: allRequestsQuery }) query: z.infer<typeof allRequestsQuery>) {
    return this.requests.all(school.schoolId, query);
  }

  /** What was sent about a request and whether it arrived: for those who watch messages and may see the request. */
  @RequireSchoolPermission(N.HISTORY_READ)
  @Get('requests/:id/notifications')
  notifications(@CurrentSchool() school: SchoolContext, @Param({ schema: requestParams }) { id }: Id) {
    return this.requests.notifications(school, id);
  }

  @RequireSchoolPermission(P.REQUESTS_APPROVE)
  @Post('requests/:id/approve')
  @HttpCode(200)
  approve(@CurrentSchool() school: SchoolContext, @Param({ schema: requestParams }) { id }: Id, @Body({ schema: approveSchema }) body: z.infer<typeof approveSchema>) {
    return this.approvals.approve(school, id, body);
  }

  @RequireSchoolPermission(P.REQUESTS_REJECT)
  @Post('requests/:id/reject')
  @HttpCode(200)
  reject(@CurrentSchool() school: SchoolContext, @Param({ schema: requestParams }) { id }: Id, @Body({ schema: rejectSchema }) body: z.infer<typeof rejectSchema>) {
    return this.approvals.reject(school, id, body);
  }

  @RequireSchoolPermission(P.REQUESTS_CREATE)
  @Post('requests')
  create(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: draftSchema }) body: z.infer<typeof draftSchema>) {
    return this.requests.create(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.REQUESTS_CREATE)
  @Patch('requests/:id')
  update(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: requestParams }) { id }: Id, @Body({ schema: draftUpdateSchema }) body: z.infer<typeof draftUpdateSchema>) {
    return this.requests.update(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.REQUESTS_CREATE)
  @Post('requests/:id/lines')
  addLine(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: requestParams }) { id }: Id, @Body({ schema: newLineSchema }) body: z.infer<typeof newLineSchema>) {
    return this.requests.addLine(school.schoolId, auth.user.id, id, body);
  }

  @RequireSchoolPermission(P.REQUESTS_CREATE)
  @Patch('requests/:id/lines/:lineId')
  updateLine(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: lineParams }) { id, lineId }: LineId, @Body({ schema: lineUpdateSchema }) body: z.infer<typeof lineUpdateSchema>) {
    return this.requests.updateLine(school.schoolId, auth.user.id, id, lineId, body);
  }

  @RequireSchoolPermission(P.REQUESTS_CREATE)
  @Delete('requests/:id/lines/:lineId')
  removeLine(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: lineParams }) { id, lineId }: LineId, @Query({ schema: stampSchema }) { expectedUpdatedAt }: Stamp) {
    return this.requests.removeLine(school.schoolId, auth.user.id, id, lineId, expectedUpdatedAt);
  }

  @RequireSchoolPermission(P.REQUESTS_CREATE)
  @Post('requests/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: requestParams }) { id }: Id, @Body({ schema: cancelSchema }) body: z.infer<typeof cancelSchema>) {
    return this.requests.cancel(school.schoolId, auth.user.id, id, body.expectedUpdatedAt, body.reason);
  }

  @RequireSchoolPermission(P.REQUESTS_CREATE)
  @Post('requests/:id/submit')
  @HttpCode(200)
  submit(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Param({ schema: requestParams }) { id }: Id, @Body({ schema: stampSchema }) { expectedUpdatedAt }: Stamp) {
    return this.requests.submit(school.schoolId, auth.user.id, id, expectedUpdatedAt);
  }
}
