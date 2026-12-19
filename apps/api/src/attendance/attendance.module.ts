import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SchoolConfigModule } from '../school-config/school-config.module.js';
import { AttendanceConfigService } from './attendance-config.service.js';
import { AttendanceRegistersService } from './attendance-registers.service.js';
import { AttendanceReportsService } from './attendance-reports.service.js';
import { AttendanceSupport } from './attendance-support.js';
import { AttendanceController } from './attendance.controllers.js';

/**
 * Attendance: how a school takes it, registers per class and date (and session), marking, submission, corrections,
 * and reports. Registers read enrolments, classes, years and teaching assignments and change none of them.
 * Changes are announced to notifications through the outbox.
 */
@Module({
  imports: [PrismaModule, AuditModule, SchoolConfigModule, AccessModule],
  controllers: [AttendanceController],
  providers: [AttendanceSupport, AttendanceConfigService, AttendanceRegistersService, AttendanceReportsService],
  exports: [AttendanceSupport, AttendanceRegistersService],
})
export class AttendanceModule {}
