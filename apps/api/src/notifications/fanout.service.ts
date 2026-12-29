import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Env, parseOrigins } from '../config/env.validation.js';
import { requestValues } from '../procurement/notification-content.js';
import type { NotificationEvent, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { nameOf } from '../students/student-support.js';
import { type Channel, definitionOf } from './catalogue.js';
import { EligibilityService, type Payload } from './eligibility.service.js';
import { CHANNEL_PROVIDERS, type ChannelProvider } from './providers.js';
import { render } from './render.js';

type Tx = Prisma.TransactionClient;

const FAN_OUT_ATTEMPTS = 5;

/** Turns announced events into notifications and pending deliveries, each event in one transaction. */
@Injectable()
export class FanOutService {
  private readonly logger = new Logger('Notifications');

  constructor(
    private readonly prisma: PrismaService,
    private readonly eligibility: EligibilityService,
    @Inject(CHANNEL_PROVIDERS) private readonly providers: ChannelProvider[],
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Processes one pending event. Returns false when there is none. */
  async next() {
    let claimed: string | null = null;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM notification_events WHERE status = 'PENDING' AND next_attempt_at <= ${new Date()}
          ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`;
        if (!row) return false;
        claimed = row.id;
        const event = await tx.notificationEvent.findUniqueOrThrow({ where: { id: row.id } });
        await this.expand(tx, event);
        await tx.notificationEvent.update({ where: { id: event.id }, data: { status: 'PROCESSED', processedAt: new Date(), attempts: { increment: 1 }, lastError: null } });
        return true;
      }, { timeout: 30_000 });
    } catch (error) {
      if (!claimed) throw error;
      const kind = (error as { code?: string }).code ?? (error as Error).name;
      this.logger.warn(`Could not process notification event ${String(claimed)} (${kind})`);
      const event = await this.prisma.notificationEvent.findUniqueOrThrow({ where: { id: claimed } });
      const attempts = event.attempts + 1;
      await this.prisma.notificationEvent.updateMany({
        where: { id: claimed, status: 'PENDING' },
        data: { attempts, lastError: kind.slice(0, 100), status: attempts >= FAN_OUT_ATTEMPTS ? 'FAILED' : 'PENDING', nextAttemptAt: new Date(Date.now() + attempts * 60_000) },
      });
      return true;
    }
  }

  private async expand(tx: Tx, event: NotificationEvent) {
    const definition = definitionOf(event.type);
    if (!definition) return;
    const schoolId = event.schoolId;
    const payload = event.payload as unknown as Payload;
    const { channels, audiences } = this.eligibility.plan(definition);
    const recipients = await this.eligibility.recipients(tx, schoolId, payload, audiences);
    if (recipients.length === 0) return;
    const withdrawn = await this.eligibility.withdrawn(tx, schoolId, event.type, definition, payload);

    const school = await tx.school.findUniqueOrThrow({ where: { id: schoolId }, select: { name: true } });
    // A message about a procurement request says what it is about, and an email says where to open it.
    const requestId = event.type.startsWith('procurement.') ? payload.refs?.requestId : undefined;
    const request = requestId ? await requestValues(tx, event, payload.refs!) : null;
    const [origin] = parseOrigins(this.config.get('WEB_ORIGIN', { infer: true }));
    const student = payload.studentId ? await tx.student.findFirst({ where: { id: payload.studentId, schoolId }, include: { person: true } }) : null;
    const userIds = recipients.flatMap((r) => (r.userId ? [r.userId] : []));
    const subscribed = new Set((await tx.pushSubscription.findMany({ where: { userId: { in: userIds }, revokedAt: null }, select: { userId: true } })).map((s) => s.userId));
    const now = new Date();

    for (const recipient of recipients) {
      const values = { ...payload.vars, ...request, school_name: school.name, recipient_name: recipient.name, ...(student && { student_name: nameOf(student.person) }) };
      const contentFor = (channel: Channel) => {
        const content = render(channel, definition, values);
        return channel === 'EMAIL' && requestId ? { ...content, body: `${content.body}\n\nOpen the request: ${origin}/${schoolId}/procurement/requests/${requestId}` } : content;
      };
      const own = contentFor('IN_APP');
      const already = await tx.notification.findFirst({ where: { eventId: event.id, recipientType: recipient.type, recipientRefId: recipient.refId }, select: { id: true } });
      if (already) continue;
      const unavailable = (channel: Channel): string | null => {
        if (withdrawn) return withdrawn;
        if (channel === 'IN_APP') return recipient.userId ? null : 'NO_ACCOUNT';
        if (!this.providers.some((p) => p.channel === channel)) return 'CHANNEL_UNAVAILABLE';
        if (channel === 'EMAIL') return recipient.hasEmail ? null : 'NO_ADDRESS';
        if (channel === 'SMS') return recipient.hasPhone ? null : 'NO_ADDRESS';
        return recipient.userId && subscribed.has(recipient.userId) ? null : 'NO_SUBSCRIPTION';
      };
      const reachable = (channel: Channel) => (channel === 'IN_APP' ? !!recipient.userId : channel === 'PUSH' ? !!recipient.userId && subscribed.has(recipient.userId) : channel === 'SMS' ? recipient.hasPhone : true);
      const inApp = channels.includes('IN_APP') && unavailable('IN_APP') === null;
      await tx.notification.create({
        data: {
          school: { connect: { id: schoolId } }, event: { connect: { schoolId_id: { schoolId, id: event.id } } }, eventType: event.type, category: definition.category,
          recipientType: recipient.type, recipientRefId: recipient.refId, ...(recipient.userId && { user: { connect: { id: recipient.userId } } }), recipientName: recipient.name,
          title: own.subject, body: own.body, inApp, mandatory: !!definition.mandatory,
          deliveries: {
            create: channels.flatMap((channel) => {
              // A channel the recipient has no way of receiving (no account, no phone, no device) is not a failure to show.
              if (!reachable(channel)) return [];
              const skip = unavailable(channel);
              const content = contentFor(channel);
              const done = channel === 'IN_APP' && !skip;
              return {
                channel, subject: content.subject, body: content.body,
                status: skip ? 'SKIPPED' as const : done ? 'DELIVERED' as const : 'PENDING' as const, skipReason: skip,
                ...(done && { sentAt: now, deliveredAt: now, provider: 'in-app' }), ...(!skip && !done && { nextAttemptAt: now }),
              };
            }),
          },
        },
      });
    }
  }
}
