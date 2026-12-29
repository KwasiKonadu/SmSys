import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module.js';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { DataModule } from '../data/data.module.js';
import { ExamsModule } from '../exams/exams.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SchoolsModule } from '../schools/schools.module.js';
import { DashboardService } from './dashboard.service.js';
import { ProcurementDashboardService } from './procurement-dashboard.service.js';
import { ReportExportsService } from './report-exports.service.js';
import { ReportingController } from './reporting.controller.js';
import { ReportingService } from './reporting.service.js';

/** Reading across the modules: the report catalogue, the school overview, and reports as files. It writes no business records. */
@Module({
  imports: [AccessModule, PrismaModule, AuditModule, AttendanceModule, ExamsModule, SchoolsModule, DataModule],
  controllers: [ReportingController],
  providers: [ReportingService, DashboardService, ProcurementDashboardService, ReportExportsService],
  exports: [ReportingService],
})
export class ReportingModule {}
