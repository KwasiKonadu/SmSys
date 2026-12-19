import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ContactsService } from './contacts.service.js';
import { DeliveryService } from './delivery.service.js';
import { FanOutService } from './fanout.service.js';

const PURGE_EVERY_MS = 3_600_000;
const BATCH = 50;

/** The background loop. Several API processes may run it: rows are locked or claimed, never shared. */
@Injectable()
export class NotificationWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Notifications');
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private purgedAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly fanOut: FanOutService,
    private readonly delivery: DeliveryService,
    private readonly contacts: ContactsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap() {
    const interval = this.config.get('NOTIFICATION_WORKER_INTERVAL_MS', { infer: true });
    if (!interval) return;
    this.timer = setInterval(() => {
      // One round at a time in this process.
      this.running ??= this.tick()
        .catch((error: Error) => this.logger.warn(`The notification worker could not run (${error.name})`))
        .finally(() => (this.running = undefined));
    }, interval);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  /** One round: announced events become notifications, then due deliveries are sent. */
  async tick() {
    for (let i = 0; i < BATCH && (await this.fanOut.next()); i++);
    await this.delivery.deliverDue();
    if (Date.now() - this.purgedAt > PURGE_EVERY_MS) {
      this.purgedAt = Date.now();
      await this.purge();
      await this.contacts.purgeLinks();
    }
  }

  /** Erases the text of old external messages; who, what, when and the outcome stay. */
  purge(now = new Date()) {
    const days = this.config.get('NOTIFICATION_RETENTION_DAYS', { infer: true });
    return this.prisma.notificationDelivery.updateMany({
      where: { channel: { not: 'IN_APP' }, body: { not: null }, status: { in: ['SENT', 'DELIVERED', 'FAILED', 'CANCELLED', 'SKIPPED'] }, createdAt: { lt: new Date(now.getTime() - days * 86_400_000) } },
      data: { body: null },
    });
  }
}
