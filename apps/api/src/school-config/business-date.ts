import type { Prisma } from '../generated/prisma/client.js';
import { regionalDefaultsFor } from './regional.js';

// The one place a moment becomes a school's calendar day. Nothing else converts time zones.

/** The calendar date (YYYY-MM-DD) it is at `at` in a time zone, daylight saving included. */
export function localDate(timeZone: string, at: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** The school's configured time zone, or, before it has settings, the one they will start with. */
export async function schoolTimeZone(client: Prisma.TransactionClient, schoolId: string) {
  const profile = await client.schoolProfile.findUnique({ where: { schoolId }, select: { timeZone: true } });
  if (profile) return profile.timeZone;
  const registration = await client.schoolRegistration.findUnique({ where: { schoolId }, select: { countryCode: true } });
  return regionalDefaultsFor(registration?.countryCode ?? 'GH').timeZone;
}

/**
 * The school's calendar date as a value for a `date` column (midnight UTC of that day). Use it for every rule
 * about a school's day; moments (when something happened) stay ordinary UTC timestamps.
 */
export async function schoolDate(client: Prisma.TransactionClient, schoolId: string, at = new Date()) {
  return new Date(`${localDate(await schoolTimeZone(client, schoolId), at)}T00:00:00.000Z`);
}

/**
 * For checks made before any school is known (request shapes such as "a date of birth is in the past"): the
 * latest date it is anywhere on Earth, so no school's own day is ever refused.
 */
export const latestDateAnywhere = (at = new Date()) => localDate('Pacific/Kiritimati', at);
