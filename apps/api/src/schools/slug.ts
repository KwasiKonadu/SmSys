import { ConflictException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';

/** Words the web app uses as top-level paths, so no school may take them. */
export const RESERVED_SLUGS = new Set([
  'login', 'register', 'platform', 'api', 'account', 'notifications', 'registrations', 'schools', 'invitation', 'unsubscribe',
  'forgot-password', 'reset-password', 'verify-email', 'health', 'public', 'admin', 'start', 'auth', 'onboarding', 'www',
]);

export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A slug that may be used: right shape and length, not reserved and not shaped like an ID. */
export const isUsableSlug = (slug: string) =>
  slug.length >= 2 && slug.length <= 50 && SLUG_PATTERN.test(slug) && !RESERVED_SLUGS.has(slug) && !/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(slug);

/** "St. Mary's Basic School" becomes "st-marys-basic-school". */
export const slugify = (name: string) =>
  name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '');

const taken = () => new ConflictException({ statusCode: 409, code: 'SLUG_TAKEN', message: 'Another school already uses this address', field: 'slug' });

/**
 * The slug a new school gets. One asked for must be free; otherwise it is made from the name and numbered
 * until free. Creations take turns.
 */
export async function chooseSlug(tx: Prisma.TransactionClient, name: string, wanted?: string) {
  // Two schools being created at once would otherwise choose the same name, and one would fail on the index.
  // Held until the transaction ends, so the next one sees what this one took.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('school_slug'))`;
  const free = async (slug: string) => (await tx.school.count({ where: { slug } })) === 0;
  if (wanted) {
    if (!(await free(wanted))) throw taken();
    return wanted;
  }
  const made = slugify(name);
  const base = isUsableSlug(made) ? made : `school-${made}`.replace(/-+$/, '');
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (isUsableSlug(slug) && (await free(slug))) return slug;
  }
}
