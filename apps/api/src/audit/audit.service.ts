import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { AuditEventType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface AuditEventInput {
  type: AuditEventType;
  userId?: string | null;
  actorUserId?: string | null;
  /** The registration or school the event concerns, for history views. */
  registrationId?: string | null;
  schoolId?: string | null;
  metadata?: Prisma.InputJsonObject;
}

const SUPPRESSION_WINDOW_MS = 60_000;

export interface CoalescedEventInput extends AuditEventInput {
  /** Events with the same key within a window are written once, then counted. */
  key: string;
}

/** Writes the append-only security log. Never record secrets or passwords. */
@Injectable()
export class AuditService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuditService.name);
  private readonly coalesced = new Map<
    string,
    { windowStart: number; suppressed: number; event: AuditEventInput }
  >();
  private timer?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.flushSuppressed(), SUPPRESSION_WINDOW_MS);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.flushSuppressed(true);
  }

  async record(event: AuditEventInput, client: Prisma.TransactionClient = this.prisma) {
    await client.auditEvent.create({
      data: {
        type: event.type,
        userId: event.userId ?? null,
        actorUserId: event.actorUserId ?? null,
        registrationId: event.registrationId ?? null,
        schoolId: event.schoolId ?? null,
        metadata: event.metadata,
      },
    });
  }

  /**
   * For events an attacker can repeat for free (attempts refused without being
   * checked). The first of each kind in a minute is written in full; the rest
   * are counted and written as one `LOGIN_ATTEMPTS_SUPPRESSED` event when the
   * minute ends, so the log keeps the number, not only the first sample.
   * The counts are in memory until then: a crash loses at most one minute's.
   */
  async recordCoalesced({ key, ...event }: CoalescedEventInput) {
    const now = Date.now();
    const entry = this.coalesced.get(key);

    if (entry && now - entry.windowStart < SUPPRESSION_WINDOW_MS) {
      entry.suppressed++;
      return;
    }
    if (entry) await this.writeSummary(entry);

    this.coalesced.set(key, { windowStart: now, suppressed: 0, event });
    await this.record(event);
  }

  /** Writes the summaries of finished windows (all of them with `force`). */
  async flushSuppressed(force = false) {
    const now = Date.now();
    for (const [key, entry] of this.coalesced) {
      if (!force && now - entry.windowStart < SUPPRESSION_WINDOW_MS) continue;
      this.coalesced.delete(key);
      try {
        await this.writeSummary(entry);
      } catch {
        this.logger.warn('Could not write a suppressed-attempts summary');
      }
    }
  }

  private async writeSummary({
    windowStart,
    suppressed,
    event,
  }: {
    windowStart: number;
    suppressed: number;
    event: AuditEventInput;
  }) {
    if (suppressed === 0) return;
    await this.record({
      type: 'LOGIN_ATTEMPTS_SUPPRESSED',
      userId: event.userId,
      metadata: {
        ...event.metadata,
        count: suppressed,
        windowStart: new Date(windowStart).toISOString(),
        windowEnd: new Date(windowStart + SUPPRESSION_WINDOW_MS).toISOString(),
      },
    });
  }
}
