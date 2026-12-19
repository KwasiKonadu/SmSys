import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Failures from one address against one account, within the window, before that pair is blocked. */
export const PAIR_FAILURE_LIMIT = 5;
/** Failures against one account from any addresses, within the window, before account-wide pacing starts. */
export const ACCOUNT_FAILURE_LIMIT = 30;
export const FAILURE_WINDOW_MINUTES = 15;
/** While pacing is on, one attempt is admitted per this many seconds, account-wide. */
export const ACCOUNT_PACING_SECONDS = 30;

const ADDRESS_WINDOW_MS = 60_000;
const MAX_TRACKED_ADDRESSES = 10_000;

export class TooManyAttemptsException extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super(
      { statusCode: 429, message: 'Too many failed sign-in attempts. Try again later.' },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

export type AttemptDecision =
  | { allowed: true }
  | { allowed: false; reason: 'locked_address' | 'account_paced' };

@Injectable()
export class LoginProtection {
  private readonly byAddress = new Map<string, { failures: number; resetAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // --- Per client address: failed attempts per minute. In memory. -----------
  // Counts only failures. It is per API process: with several instances the
  // effective limit is multiplied (see docs/development/authentication.md).

  assertAddressAllowed(address: string, now = Date.now()) {
    const entry = this.byAddress.get(address);
    const limit = this.config.get('LOGIN_FAILURES_PER_MINUTE', { infer: true });
    if (entry && entry.resetAt > now && entry.failures >= limit) {
      throw new TooManyAttemptsException(Math.ceil((entry.resetAt - now) / 1000));
    }
  }

  recordAddressFailure(address: string, now = Date.now()) {
    const entry = this.byAddress.get(address);
    if (entry && entry.resetAt > now) {
      entry.failures++;
      return;
    }
    if (this.byAddress.size >= MAX_TRACKED_ADDRESSES) this.sweep(now);
    this.byAddress.set(address, { failures: 1, resetAt: now + ADDRESS_WINDOW_MS });
  }

  private sweep(now: number) {
    for (const [address, entry] of this.byAddress) {
      if (entry.resetAt <= now) this.byAddress.delete(address);
    }
  }

  // --- Per account, in PostgreSQL. Shared by every API instance. ------------

  /**
   * Decides whether a password may be checked now, and if so records the
   * attempt as a failure in the same step, before the password is checked.
   * A concurrent attempt therefore always sees it, so parallel requests cannot
   * exceed the limits. A successful sign-in removes it again (`clearFailures`).
   *
   *  - From one address, 5 failures in 15 minutes block that address for the
   *    account. Other addresses, including the owner's, are unaffected.
   *  - Once the account has 30 failures in 15 minutes from any addresses, only
   *    one attempt per 30 seconds is admitted, account-wide, until the count
   *    falls. It is a delay, not a lockout.
   *
   * Refused attempts are not recorded, so they never extend a block.
   * A per-account advisory lock serialises the check and the insert.
   */
  async reserveAttempt(userId: string, address: string): Promise<AttemptDecision> {
    return this.oneAtATime(userId, () => this.reserve(userId, address));
  }

  private readonly queues = new Map<string, Promise<unknown>>();

  /**
   * Attempts on one account wait here rather than on the database lock. Waiting on the lock holds a pooled
   * connection, so a burst against a single account would use them all and fail other requests.
   */
  private oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(key) ?? Promise.resolve()).then(work);
    const settled = result.catch(() => {});
    this.queues.set(key, settled);
    void settled.then(() => {
      if (this.queues.get(key) === settled) this.queues.delete(key);
    });
    return result;
  }

  private reserve(userId: string, address: string): Promise<AttemptDecision> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0))`;

      const [counts] = await tx.$queryRaw<{ pair: number; account: number; recent: number }[]>`
        SELECT count(*) FILTER (WHERE client_address = ${address})::int AS pair,
               count(*)::int AS account,
               count(*) FILTER (WHERE occurred_at > now() - ${ACCOUNT_PACING_SECONDS} * interval '1 second')::int AS recent
        FROM login_failures
        WHERE user_id = ${userId}::uuid
          AND occurred_at > now() - ${FAILURE_WINDOW_MINUTES} * interval '1 minute'`;

      if (counts.pair >= PAIR_FAILURE_LIMIT) return { allowed: false, reason: 'locked_address' };
      if (counts.account >= ACCOUNT_FAILURE_LIMIT && counts.recent > 0) {
        return { allowed: false, reason: 'account_paced' };
      }

      await tx.loginFailure.create({ data: { userId, clientAddress: address } });
      return { allowed: true };
    });
  }

  /** After a successful sign-in: forgets this address's failures for the account. */
  async clearFailures(userId: string, address: string) {
    await this.prisma.loginFailure.deleteMany({ where: { userId, clientAddress: address } });
  }
}
