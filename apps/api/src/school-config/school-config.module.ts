import { SchoolSignInController } from './school-sign-in.controller.js';
import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AcademicCalendarService } from './academic-calendar.service.js';
import { AcademicStructureService } from './academic-structure.service.js';
import { SchoolConfigService } from './config-support.js';
import {
  AcademicCalendarController,
  AcademicStructureController,
  SchoolSettingsController,
  SubjectsController,
} from './school-config.controllers.js';
import { SchoolSettingsService } from './school-settings.service.js';
import { SubjectsService } from './subjects.service.js';

/**
 * A school's configuration: settings and branding, the academic calendar, the
 * academic structure and subjects. All writes go through `SchoolConfigService`,
 * which serialises them per school. Later modules read these tables; they
 * should not write them.
 */
@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [SchoolSignInController, SchoolSettingsController, AcademicCalendarController, AcademicStructureController, SubjectsController],
  providers: [SchoolConfigService, SchoolSettingsService, AcademicCalendarService, AcademicStructureService, SubjectsService],
  exports: [SchoolConfigService],
})
export class SchoolConfigModule {}
