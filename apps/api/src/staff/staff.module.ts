import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SchoolConfigModule } from '../school-config/school-config.module.js';
import { DepartmentsService } from './departments.service.js';
import { StaffDocumentsService } from './staff-documents.service.js';
import { StaffReportsService } from './staff-reports.service.js';
import { StaffSupport } from './staff-support.js';
import { DepartmentsController, StaffController, TeachingController } from './staff.controllers.js';
import { StaffService } from './staff.service.js';
import { TeachingService } from './teaching.service.js';

/**
 * Staff records, departments, staff documents and teaching assignments.
 * Staff are independent of login accounts; teaching reads the structure and
 * subject offerings of `SchoolConfigModule` and never writes them. Writes use
 * the school's configuration lock so that all of a school's changes take turns.
 */
@Module({
  imports: [PrismaModule, AuditModule, SchoolConfigModule],
  exports: [StaffService],
  controllers: [StaffController, DepartmentsController, TeachingController],
  providers: [StaffSupport, StaffService, DepartmentsService, StaffDocumentsService, TeachingService, StaffReportsService],
})
export class StaffModule {}
