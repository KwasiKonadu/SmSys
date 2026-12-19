import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SchoolConfigModule } from '../school-config/school-config.module.js';
import { ExamConfigService } from './exam-config.service.js';
import { ExamReportsService } from './exam-reports.service.js';
import { ExamResultsService } from './exam-results.service.js';
import { ExamScoresService } from './exam-scores.service.js';
import { ExamSupport } from './exam-support.js';
import { ExamsController } from './exams.controllers.js';

/**
 * Examinations, grading systems, score entry, results and their lifecycle. Reads enrolments, classes, subjects, years and
 * teaching assignments and changes none of them.
 */
@Module({
  imports: [PrismaModule, AuditModule, SchoolConfigModule, AccessModule],
  controllers: [ExamsController],
  providers: [ExamSupport, ExamConfigService, ExamScoresService, ExamResultsService, ExamReportsService],
  exports: [ExamSupport, ExamScoresService],
})
export class ExamsModule {}
