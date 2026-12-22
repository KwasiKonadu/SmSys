import type { Prisma } from '../generated/prisma/client.js';
import { normalizeEmail } from './email.js';

/**
 * The accounts an address can mean at one sign-in page: that school's, or, with no school named, the accounts
 * that belong to none (platform administrators and applicants). Never both, so the same address at two schools
 * stays two unrelated accounts.
 */
export function accountAt(email: string, schoolSlug?: string): Prisma.UserWhereInput {
  return { email: normalizeEmail(email), ...(schoolSlug ? { school: { slug: schoolSlug } } : { schoolId: null }) };
}
