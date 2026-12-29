import type { PermissionKey } from '../access/permission-catalog.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';

export const referenceOf = (number: number) => `PR-${String(number).padStart(4, '0')}`;

/** Whether these permissions open every request of the school, drafts included. Deciding one implies seeing it. */
export const seesAll = (permissions: Set<PermissionKey>) =>
  permissions.has('school.procurement.requests.read') || permissions.has('school.procurement.requests.approve') || permissions.has('school.procurement.requests.reject');

/**
 * Whether there is an eligible holder of a permission, by the database's one definition: an active member who can
 * open the school, with an active account. `only` asks about one person; `besides` leaves one out.
 */
export async function eligibleApprover(client: Prisma.TransactionClient | PrismaService, schoolId: string, permission: string, who: { only?: string; besides?: string }) {
  const [{ found }] = await client.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM procurement_eligible_approvers(${schoolId}::uuid, ${permission}) e
      WHERE (${who.only ?? null}::uuid IS NULL OR e.user_id = ${who.only ?? null}::uuid)
        AND (${who.besides ?? null}::uuid IS NULL OR e.user_id <> ${who.besides ?? null}::uuid)) AS found`;
  return found;
}

const APPROVE = 'school.procurement.requests.approve';
const SEE_ALL = ['school.procurement.requests.read', APPROVE, 'school.procurement.requests.reject'];
const READ_OWN = 'school.procurement.requests.read_own';

/** Up to two people who may approve: enough to know, for any requester, whether there is someone else. */
export async function someApprovers(client: Prisma.TransactionClient | PrismaService, schoolId: string) {
  const rows = await client.$queryRaw<{ user_id: string }[]>`
    SELECT user_id FROM procurement_eligible_approvers(${schoolId}::uuid, ${APPROVE}) LIMIT 2`;
  return rows.map((r) => r.user_id);
}

/** Waiting, with nobody but the requester able to approve. Worked out when asked and never stored. */
export const isBlocked = (request: { status: string; requesterUserId: string }, approvers: string[]) =>
  request.status === 'SUBMITTED' && !approvers.some((id) => id !== request.requesterUserId);

/** The same, as a condition on stored requests. */
export const blockedRequests = (approvers: string[]): Prisma.ProcurementRequestWhereInput => {
  if (approvers.length > 1) return { id: { in: [] } };
  return { status: 'SUBMITTED', ...(approvers.length === 1 && { requesterUserId: approvers[0] }) };
};

/** What a person may open of a school's requests, as things stand: every one, or their own. */
export async function viewingRights(client: Prisma.TransactionClient | PrismaService, schoolId: string, userId: string) {
  const held = async (permission: string) => eligibleApprover(client, schoolId, permission, { only: userId });
  let all = false;
  for (const permission of SEE_ALL) all ||= await held(permission);
  return { all, own: all || (await held(READ_OWN)) };
}

export const mayOpen = (rights: { all: boolean; own: boolean }, userId: string, requesterUserId: string | undefined) =>
  rights.all || (rights.own && requesterUserId === userId);
