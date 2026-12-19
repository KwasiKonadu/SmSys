import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuditEventType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SchoolConfigService } from '../school-config/config-support.js';
import type { PaymentStatus } from './fee-schemas.js';

export const FEE_EVENT_TYPES = [
  'FEE_CONFIGURATION_CHANGED',
  'FEE_ASSIGNMENT_CHANGED',
  'FEE_PAYMENT_RECORDED',
  'FEE_RECEIPT_ISSUED',
  'FEE_PAYMENT_REVERSED',
  'FEE_EXPORTED',
] as const satisfies readonly AuditEventType[];

export const DEFAULT_PAYMENT_METHODS = ['Cash', 'Bank transfer', 'Mobile money', 'Other'] as const;

export const Money = Prisma.Decimal;
export type Money = Prisma.Decimal;

/** Decimal in, text with exactly two places out: JSON never carries a float for money. */
export const fmt = (value: Money | string | number | null | undefined) => new Money(value ?? 0).toFixed(2);

export const receiptNumberOf = (sequence: number) => `RCT-${String(sequence).padStart(6, '0')}`;

/** Where a fee stands, from what was assigned and what stands paid. */
export function statusOf(amount: Money, paid: Money, reversed: Money, superseded = false): PaymentStatus | 'SUPERSEDED' {
  if (superseded) return 'SUPERSEDED';
  if (paid.gte(amount)) return 'PAID';
  if (paid.gt(0)) return 'PARTIALLY_PAID';
  return reversed.gt(0) ? 'REVERSED' : 'UNPAID';
}

export interface Totals { paid: Money; reversed: Money; count: number }

/**
 * Totals per assignment, always recomputed from the payment and reversal rows: there is no stored
 * balance to drift. The caller holds the school lock when the result decides whether to accept money.
 */
export async function totalsFor(client: Prisma.TransactionClient | PrismaService, schoolId: string, assignmentIds: string[]) {
  const result = new Map<string, Totals>();
  for (const id of assignmentIds) result.set(id, { paid: new Money(0), reversed: new Money(0), count: 0 });
  if (!assignmentIds.length) return result;
  const rows = await client.$queryRaw<{ assignment_id: string; paid: string; reversed: string; count: bigint }[]>`
    SELECT p.assignment_id,
           COALESCE(SUM(p.amount) FILTER (WHERE r.id IS NULL), 0)::text AS paid,
           COALESCE(SUM(p.amount) FILTER (WHERE r.id IS NOT NULL), 0)::text AS reversed,
           COUNT(*) AS count
    FROM fee_payments p
    LEFT JOIN fee_payment_reversals r ON r.school_id = p.school_id AND r.payment_id = p.id
    WHERE p.school_id = ${schoolId}::uuid AND p.assignment_id IN (${Prisma.join(assignmentIds.map((id) => Prisma.sql`${id}::uuid`))})
    GROUP BY p.assignment_id`;
  for (const row of rows) result.set(row.assignment_id, { paid: new Money(row.paid), reversed: new Money(row.reversed), count: Number(row.count) });
  return result;
}

/** Fee and payment work shares the school's configuration lock, so a school's money moves in turn. */
@Injectable()
export class FeeSupport {
  constructor(
    readonly prisma: PrismaService,
    readonly config: SchoolConfigService,
  ) {}

  write<T>(schoolId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.config.write(schoolId, work);
  }

  record(
    tx: Prisma.TransactionClient,
    type: (typeof FEE_EVENT_TYPES)[number],
    schoolId: string,
    actorUserId: string,
    metadata: Record<string, Prisma.InputJsonValue | null>,
  ) {
    return this.config.record(tx, type, schoolId, actorUserId, metadata);
  }

  /** The school's currency; fees are configured in it and payments must match. */
  async currencyOf(client: Prisma.TransactionClient | PrismaService, schoolId: string) {
    const profile = await client.schoolProfile.findUnique({ where: { schoolId }, select: { currencyCode: true } });
    return profile?.currencyCode ?? 'GHS';
  }
}
