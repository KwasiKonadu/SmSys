import type { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';

interface Recorded {
  action: string;
  level?: number;
  levelName?: string;
  comment?: string | null;
  reason?: string | null;
  item?: string;
  changes?: Record<string, unknown>;
  workflowVersion?: number;
  status?: string;
  from?: string;
}

/**
 * What happened to one request, in order, from the audit log: it is written in the transaction of each change and
 * the application may not alter or remove it. Ordered by id, which is given under the school's lock.
 */
export async function historyOf(client: Prisma.TransactionClient | PrismaService, schoolId: string, requestId: string) {
  const rows = await client.$queryRaw<{ id: string; occurred_at: Date; metadata: Recorded; full_name: string | null }[]>`
    SELECT a.id, a.occurred_at, a.metadata, u.full_name
    FROM audit_events a LEFT JOIN users u ON u.id = a.actor_user_id
    WHERE a.school_id = ${schoolId}::uuid AND a.metadata ->> 'requestId' = ${requestId}
      AND a.type IN ('PROCUREMENT_REQUEST_CHANGED', 'PROCUREMENT_REQUEST_SUBMITTED', 'PROCUREMENT_REQUEST_DECIDED')
    ORDER BY a.id`;
  return rows.map(({ id, occurred_at: at, metadata: m, full_name: by }) => ({
    id,
    at,
    by,
    action: m.action,
    level: m.level ?? null,
    levelName: m.levelName ?? null,
    note: m.comment ?? m.reason ?? null,
    item: m.item ?? null,
    changed: m.changes ? Object.keys(m.changes) : [],
    workflowVersion: m.workflowVersion ?? null,
    wasSubmitted: m.from === 'SUBMITTED',
  }));
}
