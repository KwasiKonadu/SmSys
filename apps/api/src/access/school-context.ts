import type { SchoolStatus } from '../generated/prisma/enums.js';

/**
 * The school a request is acting in, established by `SchoolContextGuard` after
 * checking an ACTIVE membership. School-scoped services take this as a
 * parameter and filter by `schoolId` from it, never from client input.
 */
export class SchoolContext {
  private constructor(
    readonly schoolId: string,
    readonly membershipId: string,
    readonly userId: string,
    /** Lifecycle stage; SUSPENDED never reaches a handler. Later modules may require OPERATIONAL. */
    readonly schoolStatus: SchoolStatus,
  ) {}

  /** Only call after verifying the membership: see AuthorizationService. */
  static fromVerifiedMembership(membership: {
    schoolId: string;
    id: string;
    userId: string;
    schoolStatus: SchoolStatus;
  }) {
    return new SchoolContext(
      membership.schoolId,
      membership.id,
      membership.userId,
      membership.schoolStatus,
    );
  }
}
