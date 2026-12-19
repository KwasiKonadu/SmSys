import type { SchoolProfile } from '../generated/prisma/client.js';

/** What the settings must contain before the school's profile counts as complete. */
export function missingProfileFields(profile: Pick<SchoolProfile, 'officialEmail' | 'officialPhone' | 'region' | 'town' | 'addressLine'>) {
  const missing: { field: string; label: string }[] = [];
  if (!profile.officialEmail && !profile.officialPhone) missing.push({ field: 'officialEmail', label: 'An official email address or phone number' });
  if (!profile.region) missing.push({ field: 'region', label: 'Region' });
  if (!profile.town) missing.push({ field: 'town', label: 'Town' });
  if (!profile.addressLine) missing.push({ field: 'addressLine', label: 'Address' });
  return missing;
}
