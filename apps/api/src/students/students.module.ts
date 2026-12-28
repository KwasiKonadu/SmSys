import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SchoolConfigModule } from '../school-config/school-config.module.js';
import { EnrollmentsService } from './enrollments.service.js';
import { GuardiansService } from './guardians.service.js';
import { ProgressionService } from './progression.service.js';
import { StudentDocumentsService } from './student-documents.service.js';
import { StudentReportsService } from './student-reports.service.js';
import { SuspensionsService } from './suspensions.service.js';
import { StudentSupport } from './student-support.js';
import { EnrollmentsController, StudentsController } from './students.controllers.js';
import { StudentsService } from './students.service.js';

/**
 * Students, guardians, student documents, annual enrolment and progression.
 * A student is a permanent record; placement is an enrolment in an academic
 * year and unit taken from `SchoolConfigModule`, which this module only reads.
 * Writes use the school's configuration lock so a school's changes take turns.
 */
@Module({
  imports: [PrismaModule, AuditModule, SchoolConfigModule],
  exports: [StudentSupport, StudentsService, GuardiansService, EnrollmentsService],
  controllers: [StudentsController, EnrollmentsController],
  providers: [StudentSupport, StudentsService, GuardiansService, StudentDocumentsService, EnrollmentsService, ProgressionService, StudentReportsService, SuspensionsService],
})
export class StudentsModule {}
