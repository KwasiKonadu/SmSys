import { Body, Controller, Delete, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { CurrentAuth, CurrentSchool, RequireSchoolPermission } from '../access/access.decorators.js';
import { ProcurementPermissions as P } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import type { AuthContext } from '../common/request.types.js';
import { workflowDraftSchema, workflowVersionSchema } from './workflow-schemas.js';
import { WorkflowsService } from './workflows.service.js';

type Version = z.infer<typeof workflowVersionSchema>;

@Controller('schools/:schoolId/procurement/approval-workflow')
export class WorkflowsController {
  constructor(private readonly workflows: WorkflowsService) {}

  @RequireSchoolPermission(P.WORKFLOWS_MANAGE)
  @Get()
  get(@CurrentSchool() school: SchoolContext) {
    return this.workflows.get(school.schoolId);
  }

  @RequireSchoolPermission(P.WORKFLOWS_MANAGE)
  @Put('draft')
  save(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: workflowDraftSchema }) body: z.infer<typeof workflowDraftSchema>) {
    return this.workflows.saveDraft(school.schoolId, auth.user.id, body);
  }

  @RequireSchoolPermission(P.WORKFLOWS_MANAGE)
  @Delete('draft')
  discard(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Query({ schema: workflowVersionSchema }) { versionId }: Version) {
    return this.workflows.discardDraft(school.schoolId, auth.user.id, versionId);
  }

  @RequireSchoolPermission(P.WORKFLOWS_MANAGE)
  @Post('draft/activate')
  @HttpCode(200)
  activate(@CurrentSchool() school: SchoolContext, @CurrentAuth() auth: AuthContext, @Body({ schema: workflowVersionSchema }) { versionId }: Version) {
    return this.workflows.activate(school.schoolId, auth.user.id, versionId);
  }
}
