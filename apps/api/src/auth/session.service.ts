import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '../generated/prisma/client.js';
import type { SessionRevocationReason } from '../generated/prisma/enums.js';
import type { AuthContext } from '../common/request.types.js';
import type { Env } from '../config/env.validation.js';
import { PrismaService } from '../prisma/prisma.service.js';

const MINUTE = 60_000;
/** `lastSeenAt` is refreshed at most this often, to limit writes. */
const TOUCH_INTERVAL = MINUTE;

const hashToken = (token: string) => createHash('sha256').update(token).digest('base64url');

/** The CSRF token is derived from the session secret, so it needs no storage. */
export const csrfTokenFor = (sessionToken: string) =>
  createHash('sha256').update(`smsys-csrf:${sessionToken}`).digest('base64url');

export function csrfTokensMatch(expected: string, provided: string | undefined): boolean {
  if (!provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Starts a session with a new random identifier. The raw token is returned
   * once, for the cookie; only its hash is stored.
   */
  async create(userId: string, meta: { ipAddress?: string; userAgent?: string }) {
    const token = randomBytes(32).toString('base64url');
    const hours = this.config.get('SESSION_ABSOLUTE_HOURS', { infer: true });

    const session = await this.prisma.session.create({
      data: {
        tokenHash: hashToken(token),
        userId,
        expiresAt: new Date(Date.now() + hours * 60 * MINUTE),
        ipAddress: meta.ipAddress?.slice(0, 64),
        userAgent: meta.userAgent?.slice(0, 256),
      },
    });

    return { token, sessionId: session.id, csrfToken: csrfTokenFor(token) };
  }

  /** Returns the session's user, or null if it is unknown, revoked or expired. */
  async authenticate(token: string): Promise<AuthContext | null> {
    // Cookie values come from the client: reject anything that is not our shape.
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;

    const session = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            email: true,
            status: true,
            emailVerifiedAt: true,
            lastLoginAt: true,
          },
        },
      },
    });
    if (!session || session.revokedAt) return null;

    const now = Date.now();
    const idleMs = this.config.get('SESSION_IDLE_MINUTES', { infer: true }) * MINUTE;
    if (session.expiresAt.getTime() <= now) return null;
    if (session.lastSeenAt.getTime() + idleMs <= now) return null;
    if (session.user.status !== 'ACTIVE') return null;

    if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL) {
      await this.prisma.session.update({
        where: { id: session.id },
        data: { lastSeenAt: new Date(now) },
      });
    }

    return { user: session.user, sessionId: session.id, csrfToken: csrfTokenFor(token) };
  }

  async revoke(
    sessionId: string,
    reason: SessionRevocationReason,
    client: Prisma.TransactionClient = this.prisma,
  ) {
    await client.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date(), revocationReason: reason },
    });
  }

  /** Revokes the session that a cookie value refers to, if there is one. */
  async revokeByToken(token: string, reason: SessionRevocationReason) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return;
    await this.prisma.session.updateMany({
      where: { tokenHash: hashToken(token), revokedAt: null },
      data: { revokedAt: new Date(), revocationReason: reason },
    });
  }

  async revokeAllForUser(
    userId: string,
    reason: SessionRevocationReason,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<number> {
    const { count } = await client.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date(), revocationReason: reason },
    });
    return count;
  }
}
