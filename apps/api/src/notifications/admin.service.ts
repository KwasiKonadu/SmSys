import { Inject, Injectable } from '@nestjs/common';
import type { SchoolContext } from '../access/school-context.js';
import { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { AuditEventType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { viewingRights } from '../procurement/request-support.js';
import { conflict, notFound } from '../school-config/config-support.js';
import { CHANNELS, definitionOf } from './catalogue.js';
import { CHANNEL_PROVIDERS, type ChannelProvider } from './providers.js';
import type { ActivityQuery } from './schemas.js';

type Tx = Prisma.TransactionClient;
const RETRYABLE_SKIP = 'CHANNEL_UNAVAILABLE';

/** A school's view of what was sent, with retry and cancel. */
@Injectable()
export class NotificationAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CHANNEL_PROVIDERS) private readonly providers: ChannelProvider[],
  ) {}

  private record(tx: Tx, type: AuditEventType, school: SchoolContext, metadata: Prisma.InputJsonObject) {
    return this.audit.record({ type, schoolId: school.schoolId, actorUserId: school.userId, metadata }, tx);
  }

  private channelState() {
    return CHANNELS.map((channel) => ({ channel, available: channel === 'IN_APP' || this.providers.some((p) => p.channel === channel) }));
  }

  async activity(schoolId: string, q: ActivityQuery) {
    const where: Prisma.NotificationDeliveryWhereInput = {
      schoolId, channel: q.channel, status: q.status,
      createdAt: { ...(q.from && { gte: new Date(`${q.from}T00:00:00.000Z`) }), ...(q.to && { lt: new Date(new Date(`${q.to}T00:00:00.000Z`).getTime() + 86_400_000) }) },
      notification: { eventType: q.eventType, ...(q.recipient && { recipientName: { contains: q.recipient, mode: 'insensitive' as const } }) },
    };
    const [rows, total] = await Promise.all([
      this.prisma.notificationDelivery.findMany({ where, include: { notification: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.notificationDelivery.count({ where }),
    ]);
    return { items: rows.map((r) => this.row(r)), total, page: q.page, pageSize: q.pageSize };
  }

  private row(r: Prisma.NotificationDeliveryGetPayload<{ include: { notification: true } }>) {
    return {
      id: r.id, eventType: r.notification.eventType, eventLabel: definitionOf(r.notification.eventType)?.label ?? r.notification.eventType, channel: r.channel, status: r.status,
      skipReason: r.skipReason, recipientName: r.notification.recipientName, recipientType: r.notification.recipientType, attempts: r.attempts, createdAt: r.createdAt.toISOString(),
      lastAttemptAt: r.lastAttemptAt?.toISOString() ?? null, nextAttemptAt: r.nextAttemptAt?.toISOString() ?? null, sentAt: r.sentAt?.toISOString() ?? null, deliveredAt: r.deliveredAt?.toISOString() ?? null,
      failureCategory: r.failureCategory, failureDetail: r.failureDetail,
      retryable: this.retryable(r),
      cancellable: r.status === 'PENDING' || r.status === 'RETRY_SCHEDULED',
    };
  }

  private retryable(r: { status: string; skipReason: string | null; body: string | null; channel: string }) {
    return r.body !== null && (r.status === 'FAILED' || (r.status === 'SKIPPED' && r.skipReason === RETRYABLE_SKIP && this.providers.some((p) => p.channel === r.channel)));
  }

  async delivery(school: SchoolContext, id: string) {
    const r = await this.prisma.notificationDelivery.findFirst({ where: { id, schoolId: school.schoolId }, include: { notification: true, attemptLog: { orderBy: [{ finishedAt: 'asc' }, { id: 'asc' }] } } });
    if (!r) throw notFound('Delivery');
    return {
      ...this.row(r), provider: r.provider, providerReference: r.providerReference, destinationHint: r.destinationHint,
      // Watching messages is not leave to read procurement requests.
      content: r.notification.eventType.startsWith('procurement.') && !(await viewingRights(this.prisma, school.schoolId, school.userId)).all ? null : { subject: r.subject, body: r.body },
      history: r.attemptLog.map((a) => ({ attempt: a.attempt, startedAt: a.startedAt.toISOString(), finishedAt: a.finishedAt.toISOString(), outcome: a.outcome, failureCategory: a.failureCategory, detail: a.detail })),
    };
  }

  async retry(school: SchoolContext, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.notificationDelivery.findFirst({ where: { id, schoolId: school.schoolId } });
      if (!r) throw notFound('Delivery');
      if (!this.retryable(r)) throw conflict('NOT_RETRYABLE', 'Only a failed delivery, or one skipped because the channel was unavailable, can be retried');
      const changed = await tx.notificationDelivery.updateMany({ where: { id, status: r.status }, data: { status: 'PENDING', skipReason: null, attempts: 0, nextAttemptAt: new Date(), failureCategory: null, failureDetail: null } });
      if (changed.count !== 1) throw conflict('NOT_RETRYABLE', 'The delivery changed; reload and try again');
      await this.record(tx, 'NOTIFICATION_DELIVERY_RETRIED', school, { deliveryId: id, channel: r.channel, previous: r.status, action: 'retry' });
    });
    return this.delivery(school, id);
  }

  async cancel(school: SchoolContext, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.notificationDelivery.findFirst({ where: { id, schoolId: school.schoolId } });
      if (!r) throw notFound('Delivery');
      const changed = await tx.notificationDelivery.updateMany({ where: { id, status: { in: ['PENDING', 'RETRY_SCHEDULED'] } }, data: { status: 'CANCELLED', nextAttemptAt: null } });
      if (changed.count !== 1) throw conflict('NOT_CANCELLABLE', 'Only a delivery that is waiting can be cancelled');
      await this.record(tx, 'NOTIFICATION_DELIVERY_RETRIED', school, { deliveryId: id, channel: r.channel, previous: r.status, action: 'cancel' });
    });
    return this.delivery(school, id);
  }

  async stats(schoolId: string) {
    const [byStatus, events] = await Promise.all([
      this.prisma.notificationDelivery.groupBy({ by: ['channel', 'status'], where: { schoolId }, _count: { _all: true } }),
      this.prisma.notificationEvent.groupBy({ by: ['status'], where: { schoolId }, _count: { _all: true } }),
    ]);
    return {
      channels: this.channelState(),
      deliveries: byStatus.map((r) => ({ channel: r.channel, status: r.status, count: r._count._all })),
      events: Object.fromEntries(events.map((r) => [r.status, r._count._all])),
    };
  }
}
