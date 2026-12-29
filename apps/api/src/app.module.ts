import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import {
  CsrfGuard,
  PermissionGuard,
  SchoolContextGuard,
  SessionAuthGuard,
} from './access/access.guards.js';
import { AccessModule } from './access/access.module.js';
import { AuthModule } from './auth/auth.module.js';
import { validateEnv } from './config/env.validation.js';
import { HealthModule } from './health/health.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { RegistrationsModule } from './registrations/registrations.module.js';
import { SchoolConfigModule } from './school-config/school-config.module.js';
import { StaffModule } from './staff/staff.module.js';
import { AttendanceModule } from './attendance/attendance.module.js';
import { DataModule } from './data/data.module.js';
import { ExamsModule } from './exams/exams.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { FeesModule } from './fees/fees.module.js';
import { ProcurementModule } from './procurement/procurement.module.js';
import { ReportingModule } from './reporting/reporting.module.js';
import { StudentsModule } from './students/students.module.js';
import { SchoolsModule } from './schools/schools.module.js';
import { StorageModule } from './storage/storage.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    StorageModule,
    AccessModule,
    AuthModule,
    UsersModule,
    SchoolsModule,
    SchoolConfigModule,
    StaffModule,
    StudentsModule,
    FeesModule,
    ProcurementModule,
    AttendanceModule,
    ExamsModule,
    NotificationsModule,
    DataModule,
    ReportingModule,
    RegistrationsModule,
    PlatformModule,
    HealthModule,
  ],
  providers: [
    // Order matters: authenticate, check CSRF, resolve the school, check the
    // permission. Routes are denied unless they declare what they require.
    { provide: APP_GUARD, useClass: SessionAuthGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: SchoolContextGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
  ],
})
export class AppModule {}
