import type { Prisma } from '../generated/prisma/client.js';

/**
 * Which memberships give access: the address is verified, or the membership predates the requirement. The school
 * guard, and anything else that acts on a membership, applies this.
 */
export const VERIFIED_ACCESS = {
  OR: [{ requiresVerifiedEmail: false }, { user: { emailVerifiedAt: { not: null } } }],
} satisfies Prisma.SchoolMembershipWhereInput;

export const awaitingVerification = (membership: { requiresVerifiedEmail: boolean; user: { emailVerifiedAt: Date | null } }) =>
  membership.requiresVerifiedEmail && !membership.user.emailVerifiedAt;
