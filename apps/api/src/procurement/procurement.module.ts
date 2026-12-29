import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SchoolConfigModule } from '../school-config/school-config.module.js';
import { ApprovalsService } from './approvals.service.js';
import { CatalogueController } from './catalogue.controller.js';
import { CatalogueService } from './catalogue.service.js';
import { RequestsController } from './requests.controller.js';
import { RequestsService } from './requests.service.js';
import { WorkflowsController } from './workflows.controller.js';
import { WorkflowsService } from './workflows.service.js';

/** The school's internal procurement. Its supply catalogue, staff requests, approval workflow and decisions. */
@Module({
  imports: [AccessModule, PrismaModule, AuditModule, SchoolConfigModule],
  controllers: [CatalogueController, RequestsController, WorkflowsController],
  providers: [CatalogueService, RequestsService, ApprovalsService, WorkflowsService],
})
export class ProcurementModule {}
