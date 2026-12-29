import type { Prisma } from '../generated/prisma/client.js';
import { announce } from '../notifications/announce.js';
import type { EventType } from '../notifications/catalogue.js';

interface About {
  id: string;
  schoolId: string;
  requesterUserId: string;
  reference: string;
}

/**
 * Tells people what became of a request, in the transaction of the change itself. One key per fact, so the same
 * one is never announced twice. Only ids and the workflow's own names are stored here; what a message says of the
 * request is read when the message is made.
 */
const keyOf = (type: string, requestId: string, level?: number) => `${type}:${requestId}${level ? `:${level}` : ''}`;

/** Every key a request with this many levels can have announced under, to find what was sent about it. */
export const keysOf = (requestId: string, levels: number) => [
  ...['approved', 'rejected', 'cancelled'].map((event) => keyOf(`procurement.${event}`, requestId)),
  ...Array.from({ length: levels }, (_, i) => i + 1).flatMap((level) => ['awaiting_approval', 'level_approved'].map((event) => keyOf(`procurement.${event}`, requestId, level))),
];

export function announceRequest(tx: Prisma.TransactionClient, type: Extract<EventType, `procurement.${string}`>, request: About, actorUserId: string, level: { position: number; name: string }) {
  const perLevel = type === 'procurement.awaiting_approval' || type === 'procurement.level_approved';
  return announce(tx, [{
    schoolId: request.schoolId,
    type,
    dedupeKey: keyOf(type, request.id, perLevel ? level.position : undefined),
    actorUserId,
    ...(type !== 'procurement.awaiting_approval' && type !== 'procurement.cancelled' && { userId: request.requesterUserId }),
    refs: { requestId: request.id, requesterUserId: request.requesterUserId, level: String(level.position) },
    vars: { reference: request.reference, level_name: level.name },
  }]);
}
