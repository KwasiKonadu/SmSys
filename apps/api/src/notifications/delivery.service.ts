import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import type { Notification, NotificationDelivery } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { definitionOf } from './catalogue.js';
import { ContactsService } from './contacts.service.js';
import { EligibilityService, type Payload } from './eligibility.service.js';
import { CHANNEL_PROVIDERS, type ChannelProvider, type PushTarget, type SendResult } from './providers.js';
import { LIMITS, MAX_ATTEMPTS, maskDestination, retryDelayMs } from './render.js';
import { open } from './subscription-crypto.js';

type Claimed = NotificationDelivery & { notification: Notification };
type Outcome = SendResult & { hint?: string; skip?: string };

const LEASE_SECONDS = 120;

/**
 * Sends due deliveries. A delivery is claimed with a token and a lease, the provider is called outside any
 * transaction, and the outcome is written only while the claim is still held.
 */
@Injectable()
export class DeliveryService {
  private readonly logger = new Logger('Notifications');

  constructor(
    private readonly prisma: PrismaService,
    private readonly eligibility: EligibilityService,
    private readonly contacts: ContactsService,
    private readonly config: ConfigService<Env, true>,
    @Inject(CHANNEL_PROVIDERS) private readonly providers: ChannelProvider[],
  ) {}

  /** Claims due deliveries, including any whose worker stopped holding them. Concurrent callers get different rows. */
  async claim(limit = 10) {
    const token = randomUUID();
    // Due times are written by the application, so they are compared with its clock, not the database's.
    const now = new Date();
    await this.prisma.$executeRaw`
      UPDATE notification_deliveries SET status = 'PROCESSING', claim_token = ${token}::uuid, lease_expires_at = now() + make_interval(secs => ${LEASE_SECONDS}),
             attempts = attempts + 1, last_attempt_at = now(), updated_at = now()
      WHERE id IN (
        SELECT id FROM notification_deliveries
        WHERE (status IN ('PENDING', 'RETRY_SCHEDULED') AND next_attempt_at <= ${now}) OR (status = 'PROCESSING' AND lease_expires_at < now())
        ORDER BY next_attempt_at, id LIMIT ${limit} FOR UPDATE SKIP LOCKED)`;
    return this.prisma.notificationDelivery.findMany({ where: { claimToken: token }, include: { notification: true }, orderBy: { id: 'asc' } });
  }

  async deliverDue(limit = 10) {
    const claimed = await this.claim(limit);
    for (const delivery of claimed) {
      try {
        await this.deliver(delivery);
      } catch (error) {
        // The lease runs out and the delivery is claimed again.
        this.logger.warn(`Delivery ${delivery.id} was interrupted (${(error as Error).name})`);
      }
    }
    return claimed.length;
  }

  async deliver(delivery: Claimed) {
    const startedAt = new Date();
    const outcome: Outcome = delivery.attempts > MAX_ATTEMPTS
      ? { ok: false, permanent: true, category: 'ABANDONED', detail: 'The worker stopped during every attempt' }
      : await this.send(delivery);
    await this.complete(delivery, outcome, startedAt);
  }

  async complete(delivery: Claimed, outcome: Outcome, startedAt = new Date()) {
    const provider = this.providers.find((p) => p.channel === delivery.channel)?.name ?? null;
    const delay = !outcome.ok && !outcome.permanent ? retryDelayMs(delivery.attempts) : null;
    const now = new Date();
    const data = outcome.skip
      ? { status: 'SKIPPED' as const, skipReason: outcome.skip, nextAttemptAt: null }
      : outcome.ok
        ? { status: outcome.delivered ? 'DELIVERED' as const : 'SENT' as const, sentAt: now, ...(outcome.delivered && { deliveredAt: now }), providerReference: outcome.reference ?? null, failureCategory: null, failureDetail: null, nextAttemptAt: null }
        : { status: delay === null ? 'FAILED' as const : 'RETRY_SCHEDULED' as const, failureCategory: outcome.category, failureDetail: outcome.detail ?? null, nextAttemptAt: delay === null ? null : new Date(now.getTime() + delay) };
    await this.prisma.$transaction(async (tx) => {
      const held = await tx.notificationDelivery.updateMany({
        where: { id: delivery.id, status: 'PROCESSING', claimToken: delivery.claimToken },
        data: { ...data, claimToken: null, leaseExpiresAt: null, provider, ...(outcome.hint && { destinationHint: outcome.hint }) },
      });
      if (held.count === 0) return; // Someone else holds it now; their outcome counts.
      await tx.notificationDeliveryAttempt.create({
        data: {
          schoolId: delivery.schoolId, deliveryId: delivery.id, attempt: delivery.attempts, startedAt,
          outcome: outcome.skip ? 'SKIPPED' : outcome.ok ? 'ACCEPTED' : outcome.permanent ? 'PERMANENT_FAILURE' : 'TEMPORARY_FAILURE',
          failureCategory: outcome.ok ? null : outcome.category, detail: outcome.ok ? null : (outcome.detail ?? null), providerReference: outcome.ok ? (outcome.reference ?? null) : null,
        },
      });
    });
    if (!outcome.ok && !outcome.skip) this.logger.log(`Delivery ${delivery.id} (${delivery.channel}) failed: ${outcome.category}`);
  }

  /**
   * Everything is checked again here, immediately before the provider is called: what was allowed when the delivery
   * was queued may not be any more. A change made while the provider call is already under way cannot recall it.
   */
  private async send(delivery: Claimed): Promise<Outcome> {
    const provider = this.providers.find((p) => p.channel === delivery.channel);
    const skip = (reason: string): Outcome => ({ ok: false, permanent: true, category: reason, skip: reason });
    if (!provider) return skip('CHANNEL_UNAVAILABLE');
    if (delivery.body === null) return { ok: false, permanent: true, category: 'CONTENT_EXPIRED' };
    const n = delivery.notification;
    const refused = await this.refusal(delivery);
    if (refused) return skip(refused);
    const message = { idempotencyKey: delivery.id, subject: delivery.subject, body: delivery.body };
    if (delivery.channel === 'PUSH') return this.push(provider, delivery, message);

    const channel = delivery.channel as 'EMAIL' | 'SMS';
    const to = await this.contacts.address(channel, n);
    if (!to) return skip('NO_ADDRESS');
    let unsubscribeUrl: string | undefined;
    if (!n.mandatory) {
      if (await this.contacts.optedOut(n, channel, to)) return skip('OPTED_OUT');
      if (channel === 'EMAIL') {
        const links = await this.contacts.unsubscribeLinks(n, to);
        message.body += `\n\nTo stop these emails: ${links.page}`;
        unsubscribeUrl = links.oneClick;
      } else if (this.config.get('SMS_INBOUND_SECRET', { infer: true })) {
        const footer = ' Reply STOP to opt out';
        message.body = message.body.slice(0, LIMITS.sms - footer.length) + footer;
      }
    }
    const result = await provider.send({ ...message, to, unsubscribeUrl });
    return { ...result, hint: maskDestination(to) };
  }

  /** Why this delivery is no longer permitted, or null. Mandatory notices pass preferences and suspension only. */
  private async refusal(delivery: Claimed) {
    const n = delivery.notification;
    const event = await this.prisma.notificationEvent.findUniqueOrThrow({ where: { id: n.eventId } });
    const definition = definitionOf(n.eventType);
    if (!definition) return 'NOT_ELIGIBLE';
    const payload = event.payload as unknown as Payload;
    const withdrawn = await this.eligibility.withdrawn(this.prisma, n.schoolId, n.eventType, definition, payload);
    if (withdrawn) return withdrawn;
    const plan = await this.eligibility.plan(this.prisma, n.schoolId, n.eventType, definition);
    if (!plan?.channels.includes(delivery.channel)) return 'RULE_CHANGED';
    const current = await this.eligibility.recipients(this.prisma, n.schoolId, definition, payload, plan.audiences, n.recipientRefId);
    if (!current.some((r) => r.type === n.recipientType)) return 'NOT_ELIGIBLE';
    if (!definition.mandatory && n.recipientUserId) {
      const preferences = await this.prisma.notificationPreference.findMany({ where: { schoolId: n.schoolId, userId: n.recipientUserId, channel: delivery.channel, category: { in: [definition.category, '*'] } } });
      const chosen = preferences.find((p) => p.category === definition.category) ?? preferences[0];
      if (chosen && !chosen.enabled) return 'PREFERENCE_OFF';
    }
    return null;
  }

  /** Every active subscription of the user; accepted if any of them accepts. Dead ones are revoked. */
  private async push(provider: ChannelProvider, delivery: Claimed, message: { idempotencyKey: string; subject: string; body: string }): Promise<Outcome> {
    const key = this.config.get('NOTIFICATION_ENCRYPTION_KEY', { infer: true });
    const subscriptions = delivery.notification.recipientUserId ? await this.prisma.pushSubscription.findMany({ where: { userId: delivery.notification.recipientUserId, revokedAt: null } }) : [];
    if (!key || subscriptions.length === 0) return { ok: false, permanent: true, category: 'NO_SUBSCRIPTION', skip: 'NO_SUBSCRIPTION' };
    const results: SendResult[] = [];
    for (const subscription of subscriptions) {
      let to: PushTarget;
      try { to = open(subscription.secret, key); } catch { to = null as never; }
      const result: SendResult = to ? await provider.send({ ...message, to }) : { ok: false, permanent: true, category: 'SUBSCRIPTION_UNREADABLE', goneSubscription: true };
      if (!result.ok && result.goneSubscription) await this.prisma.pushSubscription.update({ where: { id: subscription.id }, data: { revokedAt: new Date(), revokeReason: result.category } });
      results.push(result);
    }
    return results.find((r) => r.ok) ?? results.find((r) => !r.ok && !r.permanent) ?? results[0];
  }
}
