import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { FAILURE_WINDOW_MINUTES } from './login-protection.service.js';

/** Ended sessions are kept this long, for investigating incidents. */
export const SESSION_RETENTION_DAYS = 7;
const BATCH = 1000;
const RUN_EVERY_MS = 60 * 60_000;
const FIRST_RUN_AFTER_MS = 60_000;

/**
 * Deletes data that no longer has any use. A session is removed only when
 * `expires_at` or `revoked_at` is more than 7 days in the past, whichever
 * happened, so it cannot affect a session that can still authenticate. It does
 * not enforce expiry: that happens when a session is used. Safe to run from
 * several instances at once.
 */
@Injectable()
export class AuthMaintenance implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthMaintenance.name);
  private timers: NodeJS.Timeout[] = [];

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    const first = setTimeout(() => void this.runSafely(), FIRST_RUN_AFTER_MS);
    const repeat = setInterval(() => void this.runSafely(), RUN_EVERY_MS);
    this.timers = [first, repeat];
    for (const timer of this.timers) timer.unref();
  }

  onModuleDestroy() {
    for (const timer of this.timers) clearTimeout(timer);
  }

  private async runSafely() {
    try {
      const removed = await this.runOnce();
      if (removed.sessions + removed.loginFailures > 0) {
        this.logger.log(`Removed ${removed.sessions} old sessions and ${removed.loginFailures} old login failures`);
      }
    } catch {
      this.logger.warn('Cleanup failed; it will run again later');
    }
  }

  async runOnce() {
    let sessions = 0;
    for (let n = BATCH; n === BATCH; ) {
      n = await this.prisma.$executeRaw`
        DELETE FROM sessions WHERE id IN (
          SELECT id FROM sessions
          WHERE expires_at < now() - ${SESSION_RETENTION_DAYS} * interval '1 day'
             OR revoked_at < now() - ${SESSION_RETENTION_DAYS} * interval '1 day'
          LIMIT ${BATCH})`;
      sessions += n;
    }

    // Failures only matter inside the lockout window; keep a margin.
    let loginFailures = 0;
    for (let n = BATCH; n === BATCH; ) {
      n = await this.prisma.$executeRaw`
        DELETE FROM login_failures WHERE id IN (
          SELECT id FROM login_failures
          WHERE occurred_at < now() - ${FAILURE_WINDOW_MINUTES * 2} * interval '1 minute'
          LIMIT ${BATCH})`;
      loginFailures += n;
    }
    // Kept a week past expiry, like sessions, for investigating incidents.
    const { count: accountTokens } = await this.prisma.accountToken.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - SESSION_RETENTION_DAYS * 86_400_000) } } });
    return { sessions, loginFailures, accountTokens };
  }
}
