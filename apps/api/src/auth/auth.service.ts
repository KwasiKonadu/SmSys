import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { normalizeClientAddress } from './client-address.js';
import { accountAt } from './find-account.js';
import { LoginProtection, TooManyAttemptsException } from './login-protection.service.js';
import { PasswordService } from './password.service.js';
import { SessionService } from './session.service.js';

export interface ClientMeta {
  ipAddress?: string;
  userAgent?: string;
}

export const INVALID_CREDENTIALS = 'Invalid email or password';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly protection: LoginProtection,
  ) {}

  /**
   * Every failure returns the same error, whatever the cause, so that a response
   * does not reveal whether an account exists, is blocked or is not active.
   * The reason goes to the audit log instead. The one exception is the per
   * address limit, which does not depend on the account and answers 429.
   *
   * Limits (see LoginProtection): 30 failed attempts per client address per
   * minute; 5 failures per account and address per 15 minutes; and pacing of an
   * account that has 30 failures from any addresses.
   */
  async login(
    input: { email: string; password: string; school?: string },
    meta: ClientMeta,
    previousSessionToken?: string,
  ) {
    const address = normalizeClientAddress(meta.ipAddress);
    const client = { ip: meta.ipAddress ?? null, userAgent: meta.userAgent?.slice(0, 200) ?? null };

    try {
      this.protection.assertAddressAllowed(address);
    } catch (error) {
      if (error instanceof TooManyAttemptsException) {
        await this.audit.recordCoalesced({
          key: `rate_limited:${address}`,
          type: 'LOGIN_FAILED',
          metadata: { reason: 'rate_limited', address, ...client },
        });
      }
      throw error;
    }

    const user = await this.prisma.user.findFirst({
      where: accountAt(input.email, input.school),
    });

    const fail = async (reason: string, userId?: string): Promise<never> => {
      this.protection.recordAddressFailure(address);
      await this.audit.record({
        type: 'LOGIN_FAILED',
        userId,
        metadata: { reason, ...client },
      });
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    };

    if (!user) {
      await this.passwords.verifyAgainstDummy(input.password);
      return fail('unknown_account');
    }

    // Records this attempt as a failure before checking the password.
    const decision = await this.protection.reserveAttempt(user.id, address);
    if (!decision.allowed) {
      await this.passwords.verifyAgainstDummy(input.password);
      this.protection.recordAddressFailure(address);
      await this.audit.recordCoalesced({
        key: `${decision.reason}:${user.id}:${address}`,
        type: 'LOGIN_FAILED',
        userId: user.id,
        metadata: { reason: decision.reason, address, ...client },
      });
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    if (!(await this.passwords.verify(input.password, user.passwordHash))) {
      return fail('wrong_password', user.id);
    }

    if (user.status !== 'ACTIVE') {
      return fail(`account_${user.status.toLowerCase()}`, user.id);
    }

    await this.protection.clearFailures(user.id, address);

    // A new identifier for every login, and any session the browser already
    // presented is ended, so an identifier cannot be carried across a login.
    if (previousSessionToken) {
      await this.sessions.revokeByToken(previousSessionToken, 'REPLACED');
    }

    const upgradedHash = this.passwords.needsRehash(user.passwordHash)
      ? await this.passwords.hash(input.password)
      : undefined;

    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        lastLoginAt: new Date(),
        ...(upgradedHash && { passwordHash: upgradedHash }),
      },
      select: {
        id: true,
        fullName: true,
        email: true,
        status: true,
        emailVerifiedAt: true,
        lastLoginAt: true,
      },
    });

    const session = await this.sessions.create(user.id, meta);
    await this.audit.record({
      type: 'LOGIN_SUCCEEDED',
      userId: user.id,
      metadata: { sessionId: session.sessionId, ...client },
    });

    return { user: updated, token: session.token, csrfToken: session.csrfToken };
  }

  async logout(userId: string, sessionId: string, meta: ClientMeta) {
    await this.sessions.revoke(sessionId, 'LOGOUT');
    await this.audit.record({
      type: 'LOGOUT',
      userId,
      metadata: { sessionId, ip: meta.ipAddress ?? null },
    });
  }
}
