import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SchoolConfigModule } from '../school-config/school-config.module.js';
import { FeeAssignmentsService } from './fee-assignments.service.js';
import { FeeConfigurationsService } from './fee-configurations.service.js';
import { FeePaymentsService } from './fee-payments.service.js';
import { FeeReportsService } from './fee-reports.service.js';
import { FeeSupport } from './fee-support.js';
import { FeesController } from './fees.controllers.js';

/**
 * Annual student fees. A fee belongs to an enrolment (a snapshot taken when it is assigned), never to the
 * student; payments, receipts and reversals are insert-only rows from which every balance is recomputed.
 * Reads the school's currency, years and structure; writes use the school's configuration lock.
 */
@Module({
  imports: [PrismaModule, AuditModule, SchoolConfigModule],
  exports: [FeeSupport, FeeConfigurationsService, FeePaymentsService],
  controllers: [FeesController],
  providers: [FeeSupport, FeeConfigurationsService, FeeAssignmentsService, FeePaymentsService, FeeReportsService],
})
export class FeesModule {}
