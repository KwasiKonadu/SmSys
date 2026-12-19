import type { Prisma } from '../generated/prisma/client.js';
import { missingProfileFields } from '../school-config/profile-rules.js';
import type { SetupItem } from './school-lifecycle.service.js';

/**
 * The setup items that come from the school's own configuration. Required:
 * a confirmed profile, a current academic year, periods for it (unless the
 * school does not use them) and an academic structure. Subjects are
 * recommended but do not hold up activation, since they can be added at any time.
 */
export async function configurationItems(tx: Prisma.TransactionClient, schoolId: string): Promise<SetupItem[]> {
  const [profile, currentYears, kinds, units, subjects] = await Promise.all([
    tx.schoolProfile.findUnique({ where: { schoolId } }),
    tx.academicYear.findMany({
      where: { schoolId, status: { in: ['ACTIVE', 'UPCOMING'] } },
      select: { name: true, _count: { select: { periods: true } } },
    }),
    tx.structureKind.count({ where: { schoolId } }),
    tx.structureUnit.count({ where: { schoolId, status: 'ACTIVE' } }),
    tx.subject.count({ where: { schoolId, status: 'ACTIVE' } }),
  ]);

  const missing = profile ? missingProfileFields(profile) : [];
  const profileDone = !!profile && profile.confirmedAt !== null && missing.length === 0;

  const usesPeriods = profile?.usesAcademicPeriods ?? true;
  const withoutPeriods = currentYears.filter((y) => y._count.periods === 0);
  const periodsDone = !usesPeriods || (currentYears.length > 0 && withoutPeriods.length === 0);

  return [
    {
      key: 'school_profile',
      label: 'School profile confirmed',
      complete: profileDone,
      required: true,
      detail: profileDone
        ? undefined
        : missing.length > 0
          ? `Still needed: ${missing.map((m) => m.label.toLowerCase()).join(', ')}`
          : 'Review the settings and save them to confirm',
    },
    {
      key: 'academic_year',
      label: 'An academic year is active or upcoming',
      complete: currentYears.length > 0,
      required: true,
      detail: currentYears.length > 0 ? undefined : 'Create an academic year, then schedule or activate it',
    },
    {
      key: 'academic_periods',
      label: 'Academic periods are set for the current year',
      complete: periodsDone,
      required: true,
      detail: !usesPeriods
        ? 'Not needed: this school does not divide its year into periods'
        : periodsDone
          ? undefined
          : currentYears.length === 0
            ? 'Needs an active or upcoming academic year first'
            : `No periods yet for ${withoutPeriods.map((y) => y.name).join(', ')}`,
    },
    {
      key: 'academic_structure',
      label: 'The academic structure is defined',
      complete: kinds > 0 && units > 0,
      required: true,
      detail: kinds === 0 ? 'Define at least one tier, such as Grade' : units === 0 ? 'Add at least one grade, class or group' : undefined,
    },
    {
      key: 'subjects',
      label: 'Subjects are set up',
      complete: subjects > 0,
      required: false,
      detail: subjects > 0 ? undefined : 'Recommended before teaching starts; can be done later',
    },
  ];
}
