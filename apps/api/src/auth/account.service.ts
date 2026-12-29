import { holdAccessGrantForAccount } from '../access/access-grant-lock.js';
import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service.js';
import { RateWindow } from '../common/rate-window.js';
import type { AuthContext } from '../common/request.types.js';
import type { Env } from '../config/env.validation.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { AccountTokenPurpose } from '../generated/prisma/enums.js';
import { maskDestination } from '../notifications/render.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccountMail } from './account-mail.js';
import { normalizeEmail } from './email.js';
import { accountAt } from './find-account.js';
import { LoginProtection } from './login-protection.service.js';
import { checkPasswordPolicy, PasswordService } from './password.service.js';
import { SessionService } from './session.service.js';

export const RESET_TOKEN_MINUTES = 30;
export const VERIFICATION_TOKEN_HOURS = 24;
/** Emails of one kind: one a minute to an address, and five an hour for an account whatever its address. */
export const TOKENS_PER_MINUTE = 1;
export const TOKENS_PER_HOUR = 5;

const LIFETIME_MS: Record<AccountTokenPurpose, number> = {
  PASSWORD_RESET: RESET_TOKEN_MINUTES * 60_000,
  EMAIL_VERIFICATION: VERIFICATION_TOKEN_HOURS * 3_600_000,
};
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');
const tooMany = (message: string) => new HttpException({ statusCode: 429, message }, HttpStatus.TOO_MANY_REQUESTS);
/** Unknown, expired, used and superseded links are one answer. */
const badLink = () => new BadRequestException({ statusCode: 400, code: 'LINK_NOT_VALID', message: 'This link is not valid or has expired. Request a new one.' });
const noEmail = () => new ServiceUnavailableException({ statusCode: 503, code: 'EMAIL_UNAVAILABLE', message: 'Email cannot be sent at the moment. Contact support.' });

/** Password recovery, email verification and changing one's address. */
@Injectable()
export class AccountService {
  private readonly requests = new RateWindow(3_600_000);
  private readonly attempts = new RateWindow();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly protection: LoginProtection,
    private readonly mail: AccountMail,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Whether this installation can send email, and so whether an address can be verified at all. */
  get canVerifyEmail() {
    return this.mail.available;
  }

  /** The same answer and the same work before answering, whether or not the address has an account. */
  requestPasswordReset(email: string, address: string, school?: string) {
    if (this.requests.add(address) > this.config.get('ACCOUNT_REQUESTS_PER_HOUR', { infer: true })) {
      throw tooMany('Too many requests from this address. Try again later.');
    }
    if (this.mail.available) {
      this.mail.later(async () => {
        const user = await this.prisma.user.findFirst({ where: accountAt(email, school), select: { id: true, email: true, status: true } });
        if (user?.status !== 'ACTIVE') return;
        const token = await this.issue(user, 'PASSWORD_RESET');
        if (!token) return;
        await this.mail.send(
          user.email,
          'Reset your password',
          `Someone asked to reset the password for this account. If it was you, open this link within ${RESET_TOKEN_MINUTES} minutes:\n\n${this.mail.link('/reset-password', token)}\n\nIf it was not you, ignore this message. Your password has not changed.`,
        );
      });
    }
    return { emailDelivery: this.mail.available };
  }

  async resetPassword(token: string, password: string, address: string) {
    // Answers with the account's school, so the person can be sent to the right sign-in page.
    this.limitAttempts(address);
    const found = await this.usable(this.prisma, token, 'PASSWORD_RESET');
    const problem = checkPasswordPolicy(password);
    if (problem) throw new BadRequestException(problem);
    const passwordHash = await this.passwords.hash(password);

    const user = await this.prisma.$transaction(async (tx) => {
      const account = await this.consume(tx, found.id, token, 'PASSWORD_RESET');
      const now = new Date();
      // Using a link sent to the address proves control of it.
      await holdAccessGrantForAccount(tx, account.id);
      await tx.user.update({ where: { id: account.id }, data: { passwordHash, emailVerifiedAt: account.emailVerifiedAt ?? now } });
      await this.supersede(tx, account.id);
      const revoked = await this.sessions.revokeAllForUser(account.id, 'PASSWORD_RESET', tx);
      await tx.loginFailure.deleteMany({ where: { userId: account.id } });
      await this.audit.record({ type: 'PASSWORD_RESET_COMPLETED', userId: account.id, metadata: { sessionsRevoked: revoked, emailVerified: !account.emailVerifiedAt } }, tx);
      return account;
    });
    this.mail.later(() =>
      this.mail.send(user.email, 'Your password was changed', `The password for this account was just changed and every signed-in session was ended.\n\nIf you did not do this, reset your password now at ${this.mail.link('/forgot-password')} and tell your school or platform administrator.`),
    );
    const { school } = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { school: { select: { slug: true } } } });
    return { school: school?.slug ?? null };
  }

  /** Sends a verification link to the signed-in person's own address. */
  async requestVerification(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true, emailVerifiedAt: true } });
    if (user.emailVerifiedAt) return { status: 'already_verified' as const };
    if (!this.mail.available) throw noEmail();
    const token = await this.issue(user, 'EMAIL_VERIFICATION');
    if (!token) throw tooMany('A verification email was sent recently. Check your inbox, or try again later.');
    this.mail.later(() => this.sendVerification(user, token));
    return { status: 'sent' as const };
  }

  /** After an account is created: sends the first verification link if it can, and never fails the creation. */
  welcome(userId: string) {
    this.mail.later(async () => {
      if (!this.mail.available) return;
      const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true, emailVerifiedAt: true } });
      if (user.emailVerifiedAt) return;
      const token = await this.issue(user, 'EMAIL_VERIFICATION');
      if (token) await this.sendVerification(user, token);
    });
  }

  /**
   * The link must be opened by the account it verifies. Otherwise someone who signed up with another person's
   * address could have that person verify the account for them.
   */
  async verifyEmail(userId: string, token: string, address: string) {
    this.limitAttempts(address);
    await this.prisma.$transaction(async (tx) => {
      const found = await this.usable(tx, token, 'EMAIL_VERIFICATION');
      if (found.userId !== userId) throw badLink();
      const account = await this.consume(tx, found.id, token, 'EMAIL_VERIFICATION');
      await holdAccessGrantForAccount(tx, account.id);
      await tx.user.update({ where: { id: account.id }, data: { emailVerifiedAt: new Date() } });
      await this.audit.record({ type: 'EMAIL_VERIFIED', userId: account.id, actorUserId: account.id }, tx);
    });
  }

  /**
   * The new address is unverified from the start, and school access waits for it: otherwise a verified account
   * could be moved to an address its holder does not control. Every session ends.
   */
  async changeEmail(auth: AuthContext, newEmail: string, password: string, address: string) {
    const email = normalizeEmail(newEmail);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.user.id }, select: { id: true, email: true, passwordHash: true, schoolId: true } });
    const attempt = await this.protection.reserveAttempt(user.id, address);
    if (!attempt.allowed) throw tooMany('Too many failed attempts. Try again later.');
    if (!(await this.passwords.verify(password, user.passwordHash))) {
      throw new ForbiddenException({ statusCode: 403, code: 'WRONG_PASSWORD', message: 'The password is not correct.' });
    }
    await this.protection.clearFailures(user.id, address);
    if (email === user.email) throw new BadRequestException('That is already your email address.');
    // Without delivery the new address could never be verified, and the account would be stranded.
    if (!this.mail.available) throw noEmail();

    const inUse = () => new ConflictException({ statusCode: 409, code: 'EMAIL_IN_USE', message: 'That email address cannot be used.' });
    await this.prisma
      .$transaction(async (tx) => {
        if (await tx.user.findFirst({ where: { email, schoolId: user.schoolId }, select: { id: true } })) throw inUse();
        await tx.user.update({ where: { id: user.id }, data: { email, emailVerifiedAt: null } });
        await tx.schoolMembership.updateMany({ where: { userId: user.id }, data: { requiresVerifiedEmail: true } });
        await this.supersede(tx, user.id);
        await this.sessions.revokeAllForUser(user.id, 'EMAIL_CHANGED', tx);
        await this.audit.record({ type: 'EMAIL_CHANGED', userId: user.id, actorUserId: user.id, metadata: { from: maskDestination(user.email), to: maskDestination(email) } }, tx);
      })
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === 'P2002') throw inUse();
        throw error;
      });
    this.mail.later(() =>
      this.mail.send(user.email, 'Your email address was changed', 'The email address of your account was changed, and it no longer receives sign-in or recovery messages here.\n\nIf you did not do this, tell your school or platform administrator now.'),
    );
    this.welcome(user.id);
  }

  // --- Internals -------------------------------------------------------------

  private async sendVerification(user: { id: string; email: string }, token: string) {
    // The link says which school, so that someone who has to sign in first is sent to the page that knows them.
    const { school } = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { school: { select: { slug: true } } } });
    return this.mail.send(
      user.email,
      'Verify your email address',
      `Sign in, then open this link within ${VERIFICATION_TOKEN_HOURS} hours to confirm this is your address:\n\n${this.mail.link(school ? `/verify-email?school=${school.slug}` : '/verify-email', token)}\n\nIf you did not create an account, ignore this message.`,
    );
  }

  private limitAttempts(address: string) {
    if (this.attempts.add(address) > this.config.get('ACCOUNT_TOKEN_ATTEMPTS_PER_MINUTE', { infer: true })) {
      throw tooMany('Too many attempts. Wait a minute and try again.');
    }
  }

  /** A new token, which supersedes any earlier one of its kind; null when the account has had its share. */
  private async issue(user: { id: string; email: string }, purpose: AccountTokenPurpose) {
    const token = randomBytes(32).toString('base64url');
    return this.prisma.$transaction(async (tx) => {
      // One at a time per account, so parallel requests cannot pass the limits together.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`token:${user.id}`}, 0))`;
      const since = (ms: number, email?: string) => tx.accountToken.count({ where: { userId: user.id, purpose, email, createdAt: { gt: new Date(Date.now() - ms) } } });
      if ((await since(60_000, user.email)) >= TOKENS_PER_MINUTE || (await since(3_600_000)) >= TOKENS_PER_HOUR) return null;
      await tx.accountToken.updateMany({ where: { userId: user.id, purpose, consumedAt: null, supersededAt: null }, data: { supersededAt: new Date() } });
      await tx.accountToken.create({ data: { userId: user.id, purpose, email: user.email, tokenHash: hashOf(token), expiresAt: new Date(Date.now() + LIFETIME_MS[purpose]) } });
      await this.audit.record({ type: purpose === 'PASSWORD_RESET' ? 'PASSWORD_RESET_REQUESTED' : 'EMAIL_VERIFICATION_REQUESTED', userId: user.id }, tx);
      return token;
    });
  }

  private async usable(client: Prisma.TransactionClient | PrismaService, token: string, purpose: AccountTokenPurpose) {
    const found = await client.accountToken.findUnique({
      where: { tokenHash: hashOf(token) },
      select: { id: true, userId: true, purpose: true, email: true, expiresAt: true, consumedAt: true, supersededAt: true, user: { select: { email: true, status: true } } },
    });
    if (!found || found.purpose !== purpose || found.consumedAt || found.supersededAt || found.expiresAt <= new Date() || found.user.status !== 'ACTIVE' || found.user.email !== found.email) {
      throw badLink();
    }
    return found;
  }

  /** Of any number of concurrent uses, one wins. */
  private async consume(tx: Prisma.TransactionClient, id: string, token: string, purpose: AccountTokenPurpose) {
    await this.usable(tx, token, purpose);
    const { count } = await tx.accountToken.updateMany({ where: { id, consumedAt: null, supersededAt: null, expiresAt: { gt: new Date() } }, data: { consumedAt: new Date() } });
    if (count !== 1) throw badLink();
    const { user } = await tx.accountToken.findUniqueOrThrow({ where: { id }, select: { user: { select: { id: true, email: true, emailVerifiedAt: true } } } });
    return user;
  }

  private supersede(tx: Prisma.TransactionClient, userId: string) {
    return tx.accountToken.updateMany({ where: { userId, consumedAt: null, supersededAt: null }, data: { supersededAt: new Date() } });
  }
}
