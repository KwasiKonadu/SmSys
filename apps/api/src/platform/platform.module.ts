import { AuditModule } from '../audit/audit.module.js';
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { RegistrationsModule } from '../registrations/registrations.module.js';
import { SchoolsModule } from '../schools/schools.module.js';
import { PlatformQueries } from './platform-queries.service.js';
import { PlatformSchoolsController } from './platform-schools.controller.js';
import { PlatformController } from './platform.controller.js';

/** Platform administration: the dashboard, the registration queue and school lifecycle. */
@Module({
  imports: [AuditModule, PrismaModule, RegistrationsModule, SchoolsModule],
  controllers: [PlatformController, PlatformSchoolsController],
  providers: [PlatformQueries],
})
export class PlatformModule {}
