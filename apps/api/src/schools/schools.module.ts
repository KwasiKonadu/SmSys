import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SchoolLifecycleService } from './school-lifecycle.service.js';
import { SchoolRolesService } from './school-roles.service.js';
import { SchoolsController } from './schools.controller.js';

/** Approved schools: lifecycle states, setup progress and the administrator role. */
@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [SchoolsController],
  providers: [SchoolLifecycleService, SchoolRolesService],
  exports: [SchoolLifecycleService, SchoolRolesService],
})
export class SchoolsModule {}
