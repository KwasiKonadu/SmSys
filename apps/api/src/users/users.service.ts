import { Injectable, NotFoundException } from '@nestjs/common';
import { holdAccessGrantForAccount } from '../access/access-grant-lock.js';
import { AuditService } from '../audit/audit.service.js';
import { SessionService } from '../auth/session.service.js';
import type { UserStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Changes an account's status. Leaving ACTIVE ends every session of the user
   * in the same transaction, and both steps are audited.
   * Callers must already be authorised to do this.
   */
  async setStatus(userId: string, status: UserStatus, actorUserId?: string) {
    await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { status: true },
      });
      if (!user) throw new NotFoundException('User not found');
      if (user.status === status) return;

      if (status === 'ACTIVE') await holdAccessGrantForAccount(tx, userId);
      await tx.user.update({ where: { id: userId }, data: { status } });
      await this.audit.record(
        {
          type: 'ACCOUNT_STATUS_CHANGED',
          userId,
          actorUserId,
          metadata: { from: user.status, to: status },
        },
        tx,
      );

      if (status !== 'ACTIVE') {
        const revoked = await this.sessions.revokeAllForUser(userId, 'ACCOUNT_STATUS', tx);
        await this.audit.record(
          {
            type: 'SESSIONS_REVOKED',
            userId,
            actorUserId,
            metadata: { reason: 'account_status', count: revoked },
          },
          tx,
        );
      }
    });
  }
}
