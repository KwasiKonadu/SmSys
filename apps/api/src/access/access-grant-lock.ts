import type { Prisma } from '../generated/prisma/client.js';

/**
 * Orders the granting of access against a decision that rests on nobody having it: today, the cancelling of a
 * blocked procurement request. Whatever can make someone able to act in a school holds its lock shared, so grants do
 * not queue behind each other; the check holds it exclusively. Both last until the transaction ends.
 *
 * Deliberately not the school's profile lock, which an import holds for minutes.
 */
const key = (schoolId: string) => `school-access:${schoolId}`;

export async function holdAccessGrant(tx: Prisma.TransactionClient, schoolId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key(schoolId)}, 0))`;
}

/** The same, for a change to an account, which counts in every school it belongs to. */
export async function holdAccessGrantForAccount(tx: Prisma.TransactionClient, userId: string) {
  const memberships = await tx.schoolMembership.findMany({ where: { userId }, select: { schoolId: true }, orderBy: { schoolId: 'asc' } });
  for (const { schoolId } of memberships) await holdAccessGrant(tx, schoolId);
}

/** Waits for grants under way and holds off new ones. What is read after this includes every grant before it. */
export async function settleAccessGrants(tx: Prisma.TransactionClient, schoolId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key(schoolId)}, 0))`;
}
