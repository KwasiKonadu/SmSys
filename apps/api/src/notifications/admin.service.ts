import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { SchoolContext } from '../access/school-context.js';
import { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { AuditEventType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { nameKeyOf } from '../registrations/registration-catalogue.js';
import { conflict, invalid, notFound } from '../school-config/config-support.js';
import { uniqueViolation } from '../staff/staff-support.js';
import { CHANNELS, type Channel, definitionOf, EVENT_TYPES } from './catalogue.js';
import { EligibilityService, type Payload } from './eligibility.service.js';
import { CHANNEL_PROVIDERS, type ChannelProvider } from './providers.js';
import { render, templateProblems } from './render.js';
import type { ActivityQuery, RuleInput } from './schemas.js';

type Tx = Prisma.TransactionClient;
const RETRYABLE_SKIP = 'CHANNEL_UNAVAILABLE';

/** A school's notification settings and its view of what was sent. */
@Injectable()
export class NotificationAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly eligibility: EligibilityService,
    @Inject(CHANNEL_PROVIDERS) private readonly providers: ChannelProvider[],
  ) {}

  private record(tx: Tx, type: AuditEventType, school: SchoolContext, metadata: Prisma.InputJsonObject) {
    return this.audit.record({ type, schoolId: school.schoolId, actorUserId: school.userId, metadata }, tx);
  }

  private channelState() {
    return CHANNELS.map((channel) => ({ channel, available: channel === 'IN_APP' || this.providers.some((p) => p.channel === channel) }));
  }

  async catalogue(schoolId: string) {
    const rules = await this.prisma.notificationRule.findMany({ where: { schoolId } });
    return {
      channels: this.channelState(),
      events: EVENT_TYPES.map((type) => {
        const d = definitionOf(type)!;
        const rule = rules.find((r) => r.eventType === type);
        return {
          type, label: d.label, category: d.category, audiences: d.audiences, variables: d.variables, mandatory: !!d.mandatory, permission: d.permission,
          defaults: { subject: d.subject, body: d.body },
          rule: d.mandatory
            ? { enabled: true, channels: d.mandatory.channels, audiences: [], batchMinutes: null }
            : { enabled: rule?.enabled ?? false, channels: rule?.channels ?? [], audiences: (rule?.audiences ?? []) as unknown as RuleInput['audiences'], batchMinutes: rule?.batchMinutes ?? null },
        };
      }),
    };
  }

  /** The roles, groups and members a rule can name. No addresses or numbers. */
  async targets(schoolId: string) {
    const [roles, groups, members] = await Promise.all([
      this.prisma.schoolRole.findMany({ where: { schoolId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      this.prisma.notificationRecipientGroup.findMany({ where: { schoolId }, include: { members: { include: { membership: { select: { userId: true } } } } }, orderBy: { name: 'asc' } }),
      this.prisma.schoolMembership.findMany({ where: { schoolId, status: 'ACTIVE', user: { status: 'ACTIVE' } }, select: { userId: true, user: { select: { fullName: true } } }, orderBy: { user: { fullName: 'asc' } } }),
    ]);
    return {
      roles,
      groups: groups.map((g) => ({ id: g.id, name: g.name, userIds: g.members.map((m) => m.membership.userId) })),
      members: members.map((m) => ({ userId: m.userId, name: m.user.fullName })),
    };
  }

  async saveRule(school: SchoolContext, eventType: string, input: RuleInput) {
    const d = definitionOf(eventType);
    if (!d) throw notFound('Event');
    if (d.mandatory) throw conflict('MANDATORY_EVENT', 'This notice is always sent and cannot be configured');
    for (const a of input.audiences) {
      if (!d.audiences.includes(a.type)) throw invalid('audiences', `${a.type} cannot be told about this event`);
      if (a.type === 'ROLE' && !(a.roleId && (await this.prisma.schoolRole.findFirst({ where: { id: a.roleId, schoolId: school.schoolId } })))) throw invalid('audiences', 'Choose a role of this school');
      if (a.type === 'GROUP' && !(a.groupId && (await this.prisma.notificationRecipientGroup.findFirst({ where: { id: a.groupId, schoolId: school.schoolId } })))) throw invalid('audiences', 'Choose a recipient group of this school');
      if (a.type === 'USERS') await this.assertMembers(this.prisma, school.schoolId, a.userIds ?? []);
    }
    if (input.enabled && (input.channels.length === 0 || input.audiences.length === 0)) throw invalid('enabled', 'Choose at least one channel and one recipient before turning this on');
    const data = { enabled: input.enabled, channels: input.channels, audiences: input.audiences as unknown as Prisma.InputJsonValue, batchMinutes: input.batchMinutes, updatedByUserId: school.userId };
    await this.prisma.$transaction(async (tx) => {
      await tx.notificationRule.upsert({ where: { schoolId_eventType: { schoolId: school.schoolId, eventType } }, create: { schoolId: school.schoolId, eventType, ...data }, update: data });
      await this.record(tx, 'NOTIFICATION_RULE_CHANGED', school, { eventType, enabled: input.enabled, channels: input.channels.join(','), audiences: input.audiences.map((a) => a.type).join(','), batchMinutes: input.batchMinutes });
    });
    return this.catalogue(school.schoolId);
  }

  private async assertMembers(client: Tx, schoolId: string, userIds: string[]) {
    const ids = [...new Set(userIds)];
    const rows = await client.schoolMembership.findMany({ where: { schoolId, status: 'ACTIVE', userId: { in: ids } }, select: { id: true } });
    if (ids.length === 0 || rows.length !== ids.length) throw invalid('userIds', 'Choose active members of this school');
    return rows.map((r) => r.id);
  }

  async saveGroup(school: SchoolContext, input: { name: string; userIds: string[] }, id?: string) {
    try {
      await this.prisma.$transaction(async (tx) => {
        const members = input.userIds.length ? await this.assertMembers(tx, school.schoolId, input.userIds) : [];
        if (id && !(await tx.notificationRecipientGroup.findFirst({ where: { id, schoolId: school.schoolId } }))) throw notFound('Recipient group');
        const group = id
          ? await tx.notificationRecipientGroup.update({ where: { id }, data: { name: input.name, nameKey: nameKeyOf(input.name) } })
          : await tx.notificationRecipientGroup.create({ data: { schoolId: school.schoolId, name: input.name, nameKey: nameKeyOf(input.name) } });
        await tx.notificationGroupMember.deleteMany({ where: { groupId: group.id } });
        await tx.notificationGroupMember.createMany({ data: members.map((membershipId) => ({ schoolId: school.schoolId, groupId: group.id, membershipId })) });
        await this.record(tx, 'NOTIFICATION_CONFIGURATION_CHANGED', school, { action: id ? 'group_updated' : 'group_created', groupId: group.id, members: members.length });
      });
    } catch (error) {
      throw uniqueViolation(error, 'GROUP_EXISTS', 'A recipient group with that name already exists');
    }
    return this.targets(school.schoolId);
  }

  async removeGroup(school: SchoolContext, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const group = await tx.notificationRecipientGroup.findFirst({ where: { id, schoolId: school.schoolId } });
      if (!group) throw notFound('Recipient group');
      const rules = await tx.notificationRule.findMany({ where: { schoolId: school.schoolId } });
      if (rules.some((r) => (r.audiences as unknown as RuleInput['audiences']).some((a) => a.groupId === id))) throw conflict('GROUP_IN_USE', 'A notification rule uses this group');
      await tx.notificationRecipientGroup.delete({ where: { id } });
      await this.record(tx, 'NOTIFICATION_CONFIGURATION_CHANGED', school, { action: 'group_removed', groupId: id });
    });
    return this.targets(school.schoolId);
  }

  // --- Templates ---

  async templates(schoolId: string) {
    const rows = await this.prisma.notificationTemplate.findMany({ where: { schoolId }, include: { versions: { orderBy: { version: 'desc' } } }, orderBy: [{ eventType: 'asc' }, { channel: 'asc' }] });
    return {
      items: rows.map((t) => ({
        id: t.id, eventType: t.eventType, channel: t.channel, name: t.name, active: t.active, version: t.versions[0]?.version ?? 0, subject: t.versions[0]?.subject ?? '', body: t.versions[0]?.body ?? '',
        history: t.versions.map((v) => ({ version: v.version, subject: v.subject, body: v.body, createdAt: v.createdAt.toISOString() })),
      })),
    };
  }

  private check(eventType: string, input: { subject: string; body: string }) {
    const d = definitionOf(eventType);
    if (!d) throw notFound('Event');
    const problems = [...templateProblems(input.subject, d.variables, 'subject'), ...templateProblems(input.body, d.variables, 'body')];
    if (problems.length) throw new BadRequestException({ statusCode: 400, error: 'Bad Request', code: 'TEMPLATE_INVALID', message: problems, problems });
    return d;
  }

  /** How a template would read, with example values. Nothing is stored or sent. */
  preview(eventType: string, channel: Channel, input: { subject: string; body: string }) {
    const d = this.check(eventType, input);
    return render(channel, input, Object.fromEntries(d.variables.map((v) => [v, `[${v.replace(/_/g, ' ')}]`])));
  }

  async saveTemplate(school: SchoolContext, eventType: string, channel: Channel, input: { name: string; subject: string; body: string; active: boolean }) {
    this.check(eventType, input);
    const key = { schoolId_eventType_channel: { schoolId: school.schoolId, eventType, channel } };
    try {
      await this.prisma.$transaction(async (tx) => {
        const template = await tx.notificationTemplate.upsert({
          where: key, create: { schoolId: school.schoolId, eventType, channel, name: input.name, active: input.active }, update: { name: input.name, active: input.active },
        });
        const latest = await tx.notificationTemplateVersion.findFirst({ where: { templateId: template.id }, orderBy: { version: 'desc' } });
        let version = latest?.version ?? 0;
        if (!latest || latest.subject !== input.subject || latest.body !== input.body) {
          version += 1;
          await tx.notificationTemplateVersion.create({ data: { schoolId: school.schoolId, templateId: template.id, version, subject: input.subject, body: input.body, createdByUserId: school.userId } });
        }
        await this.record(tx, 'NOTIFICATION_TEMPLATE_CHANGED', school, { templateId: template.id, eventType, channel, version, active: input.active });
      });
    } catch (error) {
      throw uniqueViolation(error, 'CONCURRENT_CHANGE', 'The template was changed by someone else; reload and retry');
    }
    return this.templates(school.schoolId);
  }

  // --- Activity ---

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
    const r = await this.prisma.notificationDelivery.findFirst({ where: { id, schoolId: school.schoolId }, include: { notification: { include: { event: { select: { payload: true } } } }, templateVersion: true, attemptLog: { orderBy: [{ finishedAt: 'asc' }, { id: 'asc' }] } } });
    if (!r) throw notFound('Delivery');
    // The message text is shown only to someone who could see the records it came from, as things stand now.
    const definition = definitionOf(r.notification.eventType);
    const mayRead = !!definition && (await this.eligibility.memberMayRead(this.prisma, school.schoolId, school.userId, definition, r.notification.event.payload as unknown as Payload));
    return {
      ...this.row(r), provider: r.provider, providerReference: r.providerReference, destinationHint: r.destinationHint, templateVersion: r.templateVersion?.version ?? null,
      content: mayRead ? { subject: r.subject, body: r.body } : null,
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
