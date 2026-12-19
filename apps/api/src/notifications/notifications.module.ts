import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { ExamsModule } from '../exams/exams.module.js';
import { NotificationAdminService } from './admin.service.js';
import { ContactsService } from './contacts.service.js';
import { EligibilityService } from './eligibility.service.js';
import { DeliveryService } from './delivery.service.js';
import { FanOutService } from './fanout.service.js';
import { InboxService } from './inbox.service.js';
import { ContactsController, InboxController, NotificationAdminController, SmsReplyController, UnsubscribeController } from './notifications.controllers.js';
import { ProvidersModule } from '../mail/providers.module.js';
import { NotificationWorker } from './worker.js';

/**
 * Notifications. Other modules do not import this module: they only call `announce` (announce.ts) inside their own
 * transactions, and the worker here does the rest.
 */
@Module({
  imports: [PrismaModule, AuditModule, AccessModule, AttendanceModule, ExamsModule, ProvidersModule],
  controllers: [NotificationAdminController, InboxController, ContactsController, UnsubscribeController, SmsReplyController],
  providers: [
    EligibilityService, ContactsService, FanOutService, DeliveryService, NotificationWorker, NotificationAdminService, InboxService,
  ],
})
export class NotificationsModule {}
