import type { Request } from 'express';
import type { UserStatus } from '../generated/prisma/enums.js';
import type { SchoolContext } from '../access/school-context.js';

export interface AuthenticatedUser {
  id: string;
  fullName: string;
  email: string;
  status: UserStatus;
  emailVerifiedAt: Date | null;
  lastLoginAt: Date | null;
}

export interface AuthContext {
  user: AuthenticatedUser;
  sessionId: string;
  /** Token the client must echo in `X-CSRF-Token` on unsafe requests. */
  csrfToken: string;
}

/** A request after the access guards have run. */
export interface AccessRequest extends Request {
  auth?: AuthContext;
  schoolContext?: SchoolContext;
}
