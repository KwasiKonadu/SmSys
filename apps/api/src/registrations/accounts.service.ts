import { AccountService } from '../auth/account.service.js';
import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service.js';
import { normalizeEmail } from '../auth/email.js';
import { checkPasswordPolicy, PasswordService } from '../auth/password.service.js';
import type { Env } from '../config/env.validation.js';
import { PrismaService } from '../prisma/prisma.service.js';

const WINDOW_MS = 60 * 60_000;
const MAX_TRACKED = 10_000;

/**
 * Self-service accounts for people registering a school. They have no roles
 * and, until the school is theirs to administer, no school: the account only lets them own and edit their registrations.
 * Email addresses are not verified (no email is sent yet), so an account
 * confers nothing that depends on the address being genuine; the platform
 * decides who administers a school, and does it with an invitation token.
 */
@Injectable()
export class AccountsService {
  private readonly signups = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    private readonly account: AccountService,
  ) {}

  /** Per client address, per hour. In memory, so per API process. */
  private limit(address: string, now = Date.now()) {
    const max = this.config.get('SIGNUPS_PER_HOUR', { infer: true });
    const entry = this.signups.get(address);
    if (entry && entry.resetAt > now) {
      if (entry.count >= max) {
        throw new HttpException(
          { statusCode: 429, message: 'Too many accounts created from this address. Try again later.' },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      entry.count++;
      return;
    }
    if (this.signups.size >= MAX_TRACKED) {
      for (const [key, value] of this.signups) if (value.resetAt <= now) this.signups.delete(key);
    }
    this.signups.set(address, { count: 1, resetAt: now + WINDOW_MS });
  }

  async signUp(input: { fullName: string; email: string; password: string }, address: string) {
    this.limit(address);
    const problem = checkPasswordPolicy(input.password);
    if (problem) throw new BadRequestException(problem);

    const email = normalizeEmail(input.email);
    // Hash before looking, so an existing address is not faster to refuse.
    const passwordHash = await this.passwords.hash(input.password);

    const user = await this.prisma
      .$transaction(async (tx) => {
        // Only other applicants count: a school's account with this address is somebody's separate account.
        if (await tx.user.findFirst({ where: { email, schoolId: null }, select: { id: true } })) return null;
        const created = await tx.user.create({
          data: { fullName: input.fullName.trim(), email, passwordHash },
          select: { id: true, fullName: true, email: true },
        });
        await this.audit.record({ type: 'ACCOUNT_CREATED', userId: created.id, metadata: { via: 'self_service' } }, tx);
        return created;
      })
      .catch((error: unknown) => {
        // Two sign-ups for one address at once: the second loses.
        if ((error as { code?: string }).code === 'P2002') return null;
        throw error;
      });

    if (!user) {
      throw new ConflictException({
        statusCode: 409,
        code: 'ACCOUNT_EXISTS',
        message: 'An account with this email address already exists. Sign in instead.',
      });
    }
    this.account.welcome(user.id);
    return user;
  }
}
