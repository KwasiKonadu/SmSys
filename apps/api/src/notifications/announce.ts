import type { Prisma } from '../generated/prisma/client.js';
import type { EventType } from './catalogue.js';

export interface Announcement {
  schoolId: string;
  type: EventType;
  /** The fact announced: the same key is accepted once per school. */
  dedupeKey: string;
  actorUserId?: string | null;
  /** The records concerned. Recipients are found from these. */
  studentId?: string;
  unitId?: string;
  userId?: string;
  /** Non-personal template values. Names and contacts are read when the event is processed. */
  vars?: Record<string, string>;
  /** Ids of the records announced, so that access and relevance can be checked again later. */
  refs?: Record<string, string>;
}

/**
 * The way a business module announces that something happened. Call it with the transaction of the change itself:
 * the event is then stored if and only if the change is. Nothing is delivered here.
 */
export async function announce(tx: Prisma.TransactionClient, events: Announcement[]) {
  if (events.length === 0) return;
  await tx.notificationEvent.createMany({
    data: events.map(({ schoolId, type, dedupeKey, actorUserId, studentId, unitId, userId, vars, refs }) => ({
      schoolId, type, dedupeKey, actorUserId: actorUserId ?? null,
      payload: JSON.parse(JSON.stringify({ studentId, unitId, userId, refs, vars: vars ?? {} })) as Prisma.InputJsonObject,
    })),
    skipDuplicates: true,
  });
}
