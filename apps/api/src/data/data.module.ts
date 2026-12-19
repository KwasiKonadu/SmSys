import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module.js';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { ExamsModule } from '../exams/exams.module.js';
import { FeesModule } from '../fees/fees.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SchoolConfigModule } from '../school-config/school-config.module.js';
import { StaffModule } from '../staff/staff.module.js';
import { StudentsModule } from '../students/students.module.js';
import { ExportsController, ImportsController } from './data.controllers.js';
import { DataWorker } from './data.worker.js';
import { ExportService } from './export/export.service.js';
import { AcademicAdapters } from './import/adapters/academic.js';
import { FinanceAdapters } from './import/adapters/finance.js';
import { PeopleAdapters } from './import/adapters/people.js';
import { ImportProcessor } from './import/import.processor.js';
import { ImportService } from './import/import.service.js';
import { ImportRegistry } from './import/registry.js';

/**
 * Moving data in and out: one import engine with an adapter per kind of record, and one export service. The
 * business modules keep their rules; this module calls them and keeps the history of each import and export.
 */
@Module({
  imports: [AccessModule, PrismaModule, AuditModule, SchoolConfigModule, StudentsModule, StaffModule, FeesModule, AttendanceModule, ExamsModule],
  controllers: [ImportsController, ExportsController],
  providers: [PeopleAdapters, FinanceAdapters, AcademicAdapters, ImportRegistry, ImportService, ImportProcessor, ExportService, DataWorker],
  exports: [ExportService],
})
export class DataModule {}
