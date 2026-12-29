import { VERIFIED_ACCESS } from '../access/verified-access.js';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service.js';
import type { Env } from '../config/env.validation.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { mayOpen, viewingRights } from '../procurement/request-support.js';
import { conflict, invalid, notFound } from '../school-config/config-support.js';
import { CHANNEL_PROVIDERS, type ChannelProvider } from './providers.js';
import { allowedEndpoint, DEFAULT_PUSH_HOSTS, endpointHash, seal } from './subscription-crypto.js';

const MAX_SUBSCRIPTIONS = 10;
const shown = { school: { select: { id: true, name: true, status: true } }, event: { select: { payload: true } } } satisfies Prisma.NotificationInclude;
type Shown = Prisma.NotificationGetPayload<{ include: typeof shown }>;

/** What belongs to the signed-in person: their notifications and push subscriptions. */
@Injectable()
export class InboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    @Inject(CHANNEL_PROVIDERS) private readonly providers: ChannelProvider[],
  ) {}

  /** Only mine, and only while I still belong to the school (mandatory notices about my account stay). */
  private mine(userId: string, schoolId?: string): Prisma.NotificationWhereInput {
    return { recipientUserId: userId, inApp: true, schoolId, OR: [{ mandatory: true }, { school: { memberships: { some: { userId, status: 'ACTIVE', ...VERIFIED_ACCESS } } } }] };
  }

  /**
   * A notification is history, but what it says is shown only while the person may still see the records it came
   * from. Otherwise only its category, school and time remain.
   */
  private async present(userId: string, rows: Shown[]) {
    const rights = new Map<string, Awaited<ReturnType<typeof viewingRights>>>();
    const items = [];
    for (const n of rows) {
      const refs = (n.event.payload as { refs?: Record<string, string> } | null)?.refs;
      let link: string | null = null;
      let redacted = false;
      if (n.eventType.startsWith('procurement.') && refs?.requestId) {
        if (!rights.has(n.schoolId)) rights.set(n.schoolId, await viewingRights(this.prisma, n.schoolId, userId));
        redacted = !mayOpen(rights.get(n.schoolId)!, userId, refs.requesterUserId);
        link = redacted ? null : `/${n.schoolId}/procurement/requests/${refs.requestId}`;
      }
      items.push({
        id: n.id,
        title: redacted ? 'Procurement notification' : n.title,
        body: redacted ? 'You no longer have access to this request.' : n.body,
        redacted,
        link,
        category: n.category, school: { id: n.school.id, name: n.school.name }, createdAt: n.createdAt.toISOString(), readAt: n.readAt?.toISOString() ?? null,
      });
    }
    return items;
  }

  async list(userId: string, q: { page: number; pageSize: number; unread?: 'true' | 'false'; schoolId?: string; topic?: 'procurement' }) {
    const where: Prisma.NotificationWhereInput = {
      ...this.mine(userId, q.schoolId),
      ...(q.unread && { readAt: q.unread === 'true' ? null : { not: null } }),
      ...(q.topic && { eventType: { startsWith: `${q.topic}.` } }),
    };
    const [rows, total, unread] = await Promise.all([
      this.prisma.notification.findMany({ where, include: shown, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.notification.count({ where }),
      this.unreadCount(userId),
    ]);
    return { items: await this.present(userId, rows), total, page: q.page, pageSize: q.pageSize, unread: unread.unread };
  }

  async one(userId: string, id: string) {
    const row = await this.prisma.notification.findFirst({ where: { ...this.mine(userId), id }, include: shown });
    if (!row) throw notFound('Notification');
    return (await this.present(userId, [row]))[0];
  }

  async unreadCount(userId: string) {
    return { unread: await this.prisma.notification.count({ where: { ...this.mine(userId), readAt: null } }) };
  }

  async markRead(userId: string, id: string) {
    const found = await this.prisma.notification.findFirst({ where: { ...this.mine(userId), id }, select: { id: true } });
    if (!found) throw notFound('Notification');
    await this.prisma.notification.updateMany({ where: { id, readAt: null }, data: { readAt: new Date() } });
    return this.unreadCount(userId);
  }

  async markAll(userId: string, input: { ids?: string[]; schoolId?: string }) {
    await this.prisma.notification.updateMany({ where: { ...this.mine(userId, input.schoolId), readAt: null, ...(input.ids && { id: { in: input.ids } }) }, data: { readAt: new Date() } });
    return this.unreadCount(userId);
  }

  // --- Push subscriptions ---

  private pushSettings() {
    const key = this.config.get('NOTIFICATION_ENCRYPTION_KEY', { infer: true });
    const publicKey = this.config.get('VAPID_PUBLIC_KEY', { infer: true });
    return key && this.providers.some((p) => p.channel === 'PUSH') ? { key, publicKey: publicKey ?? null } : null;
  }

  async subscriptions(userId: string) {
    const rows = await this.prisma.pushSubscription.findMany({ where: { userId, revokedAt: null }, orderBy: { createdAt: 'desc' } });
    const settings = this.pushSettings();
    // Endpoints and keys never leave the server.
    return { available: !!settings, publicKey: settings?.publicKey ?? null, items: rows.map((r) => ({ id: r.id, label: r.label, createdAt: r.createdAt.toISOString() })) };
  }

  async subscribe(userId: string, input: { endpoint: string; keys: { p256dh: string; auth: string }; label?: string }) {
    const settings = this.pushSettings();
    if (!settings) throw conflict('PUSH_UNAVAILABLE', 'Push notifications are not set up on this system');
    if (!allowedEndpoint(input.endpoint, this.config.get('PUSH_ALLOWED_HOSTS', { infer: true }) ?? DEFAULT_PUSH_HOSTS)) throw invalid('endpoint', 'That is not a recognised push service');
    const hash = endpointHash(input.endpoint);
    const data = { userId, secret: seal({ endpoint: input.endpoint, keys: input.keys }, settings.key), label: input.label ?? null, revokedAt: null, revokeReason: null };
    await this.prisma.$transaction(async (tx) => {
      if ((await tx.pushSubscription.count({ where: { userId, revokedAt: null, endpointHash: { not: hash } } })) >= MAX_SUBSCRIPTIONS) throw conflict('TOO_MANY_DEVICES', 'Remove a device before adding another');
      // The same browser signing in as someone else moves to them.
      const row = await tx.pushSubscription.upsert({ where: { endpointHash: hash }, create: { endpointHash: hash, ...data }, update: data });
      await this.audit.record({ type: 'PUSH_SUBSCRIPTION_CHANGED', actorUserId: userId, userId, metadata: { action: 'registered', subscriptionId: row.id } }, tx);
    });
    return this.subscriptions(userId);
  }

  async unsubscribe(userId: string, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const changed = await tx.pushSubscription.updateMany({ where: { id, userId, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'REMOVED_BY_USER' } });
      if (changed.count === 0) throw notFound('Subscription');
      await this.audit.record({ type: 'PUSH_SUBSCRIPTION_CHANGED', actorUserId: userId, userId, metadata: { action: 'revoked', subscriptionId: id } }, tx);
    });
    return this.subscriptions(userId);
  }
}
