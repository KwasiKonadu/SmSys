import type { NotificationEvent, Prisma } from '../generated/prisma/client.js';
import { fullName } from '../staff/staff-support.js';
import { historyOf } from './history.js';

const NAMED = 3;

/**
 * What a message says of a request, read as the message is made so that names and words are not held in the event.
 * Lines, decisions and history of a submitted request cannot change, so this is what was true when it happened.
 */
export async function requestValues(tx: Prisma.TransactionClient, event: NotificationEvent, refs: Record<string, string>): Promise<Record<string, string>> {
  const request = await tx.procurementRequest.findFirst({
    where: { id: refs.requestId, schoolId: event.schoolId },
    include: { requesterStaff: true, lines: { orderBy: { position: 'asc' } }, decisions: true },
  });
  if (!request) return {};
  const actor = event.actorUserId ? await tx.user.findUnique({ where: { id: event.actorUserId }, select: { fullName: true } }) : null;
  const named = request.lines.slice(0, NAMED).map((l) => `${l.description} (${l.quantity.toString()} ${l.unit})`);
  const more = request.lines.length - named.length;
  const note = event.type === 'procurement.rejected'
    ? request.decisions.find((d) => d.decision === 'REJECTED')?.comment
    : event.type === 'procurement.cancelled'
      ? (await historyOf(tx, event.schoolId, request.id)).find((h) => h.action === 'cancelled')?.note
      : null;
  return {
    requester: fullName(request.requesterStaff),
    actor: actor?.fullName ?? '',
    items: more > 0 ? `${named.join(', ')} and ${more} more` : named.join(', '),
    level: refs.level,
    reason: note ? `Reason: ${note}` : '',
  };
}
