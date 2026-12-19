import { Injectable } from '@nestjs/common';
import type { AcademicPeriod, AcademicYear } from '../generated/prisma/client.js';
import type { AcademicYearStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { nameKeyOf } from '../registrations/registration-catalogue.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  assertFresh, changesOf, conflict, FROZEN_YEAR_STATUSES, invalid, isoDate, notFound, SchoolConfigService, toDate,
} from './config-support.js';
import type { YEAR_ACTIONS, YearInput, YearUpdate } from './config-schemas.js';

type YearAction = (typeof YEAR_ACTIONS)[number];

/** Each action, the states it starts from, and where it leads. Anything else is refused. */
const ACTIONS: Record<YearAction, { from: readonly AcademicYearStatus[]; to: AcademicYearStatus }> = {
  schedule: { from: ['DRAFT'], to: 'UPCOMING' },
  unschedule: { from: ['UPCOMING'], to: 'DRAFT' },
  activate: { from: ['DRAFT', 'UPCOMING'], to: 'ACTIVE' },
  complete: { from: ['ACTIVE'], to: 'COMPLETED' },
  archive: { from: ['COMPLETED'], to: 'ARCHIVED' },
  restore: { from: ['ARCHIVED'], to: 'COMPLETED' },
};

const MAX_YEAR_DAYS = 731;
const isFrozen = (status: AcademicYearStatus) => (FROZEN_YEAR_STATUSES as readonly string[]).includes(status);

const yearView = (year: AcademicYear, periods?: AcademicPeriod[], periodCount?: number) => ({
  id: year.id,
  name: year.name,
  status: year.status,
  startDate: isoDate(year.startDate),
  endDate: isoDate(year.endDate),
  activatedAt: year.activatedAt,
  completedAt: year.completedAt,
  archivedAt: year.archivedAt,
  updatedAt: year.updatedAt,
  /** Dates and periods can no longer change. */
  locked: isFrozen(year.status),
  periodCount: periods?.length ?? periodCount ?? 0,
  ...(periods && { periods: periods.map(periodView) }),
});

const periodView = (period: AcademicPeriod) => ({
  id: period.id,
  academicYearId: period.academicYearId,
  name: period.name,
  startDate: isoDate(period.startDate),
  endDate: isoDate(period.endDate),
  updatedAt: period.updatedAt,
});

/** Academic years and the periods within them. */
@Injectable()
export class AcademicCalendarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: SchoolConfigService,
  ) {}

  async list(schoolId: string) {
    const [years, counts, profile] = await Promise.all([
      this.prisma.academicYear.findMany({ where: { schoolId }, orderBy: { startDate: 'desc' } }),
      this.prisma.academicPeriod.groupBy({ by: ['academicYearId'], where: { schoolId }, _count: true }),
      this.prisma.schoolProfile.findUnique({
        where: { schoolId },
        select: { usesAcademicPeriods: true, allowOverlappingYears: true, yearNaming: true },
      }),
    ]);
    const count = new Map(counts.map((c) => [c.academicYearId, c._count]));
    return {
      settings: profile ?? { usesAcademicPeriods: true, allowOverlappingYears: false, yearNaming: 'SPAN' },
      years: years.map((year) => yearView(year, undefined, count.get(year.id) ?? 0)),
    };
  }

  async get(schoolId: string, yearId: string) {
    const year = await this.prisma.academicYear.findFirst({
      where: { id: yearId, schoolId },
      include: { periods: { orderBy: { startDate: 'asc' } } },
    });
    if (!year) throw notFound('Academic year');
    return yearView(year, year.periods);
  }

  // --- Years --------------------------------------------------------------

  create(schoolId: string, actorUserId: string, input: YearInput) {
    return this.config.write(schoolId, async (tx) => {
      const [start, end] = [toDate(input.startDate), toDate(input.endDate)];
      this.assertDates(start, end);
      const profile = await tx.schoolProfile.findUniqueOrThrow({ where: { schoolId } });
      const name = input.name ?? this.suggestName(profile.yearNaming, start, end);
      if (!name) throw invalid('name', 'Give the academic year a name');

      await this.assertNameFree(tx, schoolId, name);
      if (!profile.allowOverlappingYears) await this.assertNoOverlap(tx, schoolId, start, end);

      const year = await tx.academicYear.create({
        data: { schoolId, name, nameKey: nameKeyOf(name), startDate: start, endDate: end, createdByUserId: actorUserId },
      });
      await this.config.record(tx, 'ACADEMIC_YEAR_CHANGED', schoolId, actorUserId, {
        action: 'created',
        id: year.id,
        name,
        startDate: input.startDate,
        endDate: input.endDate,
      });
      return yearView(year, []);
    });
  }

  update(schoolId: string, actorUserId: string, yearId: string, input: YearUpdate) {
    return this.config.write(schoolId, async (tx) => {
      const year = await this.lockedYear(tx, schoolId, yearId);
      assertFresh(year.updatedAt, input.expectedUpdatedAt);
      this.assertEditable(year);

      const [start, end] = [input.startDate ? toDate(input.startDate) : year.startDate, input.endDate ? toDate(input.endDate) : year.endDate];
      this.assertDates(start, end);
      const name = input.name ?? year.name;
      if (nameKeyOf(name) !== year.nameKey) await this.assertNameFree(tx, schoolId, name, year.id);

      const profile = await tx.schoolProfile.findUniqueOrThrow({ where: { schoolId } });
      if (!profile.allowOverlappingYears) await this.assertNoOverlap(tx, schoolId, start, end, year.id);

      const outside = await tx.academicPeriod.count({
        where: { academicYearId: year.id, OR: [{ startDate: { lt: start } }, { endDate: { gt: end } }] },
      });
      if (outside > 0) {
        throw conflict('PERIODS_OUTSIDE_YEAR', `${outside} period(s) of this year would fall outside the new dates. Change the periods first.`);
      }

      const next = { name, startDate: start, endDate: end };
      const diff = changesOf(year as unknown as Record<string, unknown>, next);
      if (Object.keys(diff).length === 0) return yearView(year, undefined, await tx.academicPeriod.count({ where: { academicYearId: year.id } }));

      const saved = await tx.academicYear.update({ where: { id: year.id }, data: { ...next, nameKey: nameKeyOf(name) } });
      await this.config.record(tx, 'ACADEMIC_YEAR_CHANGED', schoolId, actorUserId, { action: 'updated', id: year.id, name, changes: diff });
      return yearView(saved, undefined, await tx.academicPeriod.count({ where: { academicYearId: year.id } }));
    });
  }

  /** Moves a year between states: schedule, activate, complete, archive. */
  transition(schoolId: string, actorUserId: string, yearId: string, action: YearAction, expected?: string) {
    return this.config.write(schoolId, async (tx) => {
      const year = await this.lockedYear(tx, schoolId, yearId);
      assertFresh(year.updatedAt, expected);
      const rule = ACTIONS[action];
      if (!rule.from.includes(year.status)) {
        throw conflict('INVALID_YEAR_TRANSITION', `A year that is ${year.status.toLowerCase()} cannot be ${action}d`, { from: year.status, action });
      }

      if (action === 'activate') {
        const profile = await tx.schoolProfile.findUniqueOrThrow({ where: { schoolId } });
        if (!profile.allowOverlappingYears) {
          const other = await tx.academicYear.findFirst({ where: { schoolId, status: 'ACTIVE', id: { not: year.id } } });
          if (other) {
            throw conflict('ANOTHER_YEAR_ACTIVE', `${other.name} is still active. Complete it before activating ${year.name}.`, { activeYear: other.name });
          }
        }
      }

      const now = new Date();
      const saved = await tx.academicYear.update({
        where: { id: year.id },
        data: {
          status: rule.to,
          ...(action === 'activate' && { activatedAt: now }),
          ...(action === 'complete' && { completedAt: now }),
          ...(action === 'archive' && { archivedAt: now }),
          ...(action === 'restore' && { archivedAt: null }),
        },
      });
      await this.config.record(tx, 'ACADEMIC_YEAR_CHANGED', schoolId, actorUserId, {
        action: `${action}d`,
        id: year.id,
        name: year.name,
        from: year.status,
        to: rule.to,
      });
      return yearView(saved, undefined, await tx.academicPeriod.count({ where: { academicYearId: year.id } }));
    });
  }

  /** Only a year that was never used: still a draft, with nothing attached to it. */
  remove(schoolId: string, actorUserId: string, yearId: string) {
    return this.config.write(schoolId, async (tx) => {
      const year = await this.lockedYear(tx, schoolId, yearId);
      if (year.status !== 'DRAFT') {
        throw conflict('ACADEMIC_YEAR_IN_USE', 'Only a draft year can be deleted. Complete and archive a year to keep it as history.');
      }
      const units = await tx.structureUnit.count({ where: { academicYearId: year.id } });
      if (units > 0) throw conflict('ACADEMIC_YEAR_IN_USE', `${units} class group(s) belong to this year. Remove them first.`);
      const teaching = await tx.teachingAssignment.count({ where: { academicYearId: year.id } });
      const enrolments = await tx.enrollment.count({ where: { academicYearId: year.id } });
      if (enrolments > 0) throw conflict('ACADEMIC_YEAR_IN_USE', `${enrolments} student enrolment(s) belong to this year. They are kept as history.`);
      const registers = await tx.attendanceRegister.count({ where: { academicYearId: year.id } });
      if (registers > 0) throw conflict('ACADEMIC_YEAR_IN_USE', `${registers} attendance register(s) belong to this year. They are kept as history.`);
      const exams = await tx.examination.count({ where: { academicYearId: year.id } });
      if (exams > 0) throw conflict('ACADEMIC_YEAR_IN_USE', `${exams} examination(s) belong to this year. They are kept as history.`);
      const fees = await tx.feeConfiguration.count({ where: { academicYearId: year.id } });
      if (fees > 0) throw conflict('ACADEMIC_YEAR_IN_USE', `${fees} fee configuration(s) belong to this year. Deactivate them to keep the history.`);
      if (teaching > 0) throw conflict('ACADEMIC_YEAR_IN_USE', `${teaching} teaching assignment(s) belong to this year. They are kept as history.`);
      const periods = await tx.academicPeriod.deleteMany({ where: { academicYearId: year.id } });
      await tx.academicYear.delete({ where: { id: year.id } });
      await this.config.record(tx, 'ACADEMIC_YEAR_CHANGED', schoolId, actorUserId, {
        action: 'deleted',
        id: year.id,
        name: year.name,
        periodsDeleted: periods.count,
      });
      return { deleted: true };
    });
  }

  // --- Periods ------------------------------------------------------------

  createPeriod(schoolId: string, actorUserId: string, yearId: string, input: { name: string; startDate: string; endDate: string }) {
    return this.config.write(schoolId, async (tx) => {
      const year = await this.lockedYear(tx, schoolId, yearId);
      this.assertEditable(year);
      const [start, end] = [toDate(input.startDate), toDate(input.endDate)];
      await this.assertPeriod(tx, year, start, end, input.name);

      const period = await tx.academicPeriod.create({
        data: { schoolId, academicYearId: year.id, name: input.name, nameKey: nameKeyOf(input.name), startDate: start, endDate: end },
      });
      await this.config.record(tx, 'ACADEMIC_PERIOD_CHANGED', schoolId, actorUserId, {
        action: 'created', id: period.id, name: period.name, academicYear: year.name, startDate: input.startDate, endDate: input.endDate,
      });
      return periodView(period);
    });
  }

  updatePeriod(
    schoolId: string,
    actorUserId: string,
    periodId: string,
    input: { name?: string; startDate?: string; endDate?: string; expectedUpdatedAt?: string },
  ) {
    return this.config.write(schoolId, async (tx) => {
      const period = await tx.academicPeriod.findFirst({ where: { id: periodId, schoolId } });
      if (!period) throw notFound('Academic period');
      const year = await this.lockedYear(tx, schoolId, period.academicYearId);
      assertFresh(period.updatedAt, input.expectedUpdatedAt);
      this.assertEditable(year);

      const name = input.name ?? period.name;
      const [start, end] = [input.startDate ? toDate(input.startDate) : period.startDate, input.endDate ? toDate(input.endDate) : period.endDate];
      await this.assertPeriod(tx, year, start, end, name, period.id);

      const next = { name, startDate: start, endDate: end };
      const diff = changesOf(period as unknown as Record<string, unknown>, next);
      if (Object.keys(diff).length === 0) return periodView(period);
      const saved = await tx.academicPeriod.update({ where: { id: period.id }, data: { ...next, nameKey: nameKeyOf(name) } });
      await this.config.record(tx, 'ACADEMIC_PERIOD_CHANGED', schoolId, actorUserId, {
        action: 'updated', id: period.id, name, academicYear: year.name, changes: diff,
      });
      return periodView(saved);
    });
  }

  removePeriod(schoolId: string, actorUserId: string, periodId: string) {
    return this.config.write(schoolId, async (tx) => {
      const period = await tx.academicPeriod.findFirst({ where: { id: periodId, schoolId } });
      if (!period) throw notFound('Academic period');
      const year = await this.lockedYear(tx, schoolId, period.academicYearId);
      this.assertEditable(year);
      const exams = await tx.examination.count({ where: { academicPeriodId: period.id } });
      if (exams > 0) throw conflict('ACADEMIC_PERIOD_IN_USE', `${exams} examination(s) belong to this period. They are kept as history.`);
      await tx.academicPeriod.delete({ where: { id: period.id } });
      await this.config.record(tx, 'ACADEMIC_PERIOD_CHANGED', schoolId, actorUserId, {
        action: 'deleted', id: period.id, name: period.name, academicYear: year.name,
        startDate: isoDate(period.startDate), endDate: isoDate(period.endDate),
      });
      return { deleted: true };
    });
  }

  // --- Rules --------------------------------------------------------------

  private async lockedYear(tx: Prisma.TransactionClient, schoolId: string, yearId: string) {
    const year = await tx.academicYear.findFirst({ where: { id: yearId, schoolId } });
    if (!year) throw notFound('Academic year');
    return year;
  }

  private assertEditable(year: AcademicYear) {
    if (isFrozen(year.status)) {
      throw conflict('ACADEMIC_YEAR_LOCKED', `${year.name} is ${year.status.toLowerCase()}, so it is kept as it was. Restore it from the archive first if a correction is needed.`);
    }
  }

  private assertDates(start: Date, end: Date) {
    if (end <= start) throw invalid('endDate', 'The end date must be after the start date');
    if ((end.getTime() - start.getTime()) / 86_400_000 > MAX_YEAR_DAYS) throw invalid('endDate', 'An academic year cannot be longer than two years');
  }

  private suggestName(naming: string, start: Date, end: Date) {
    if (naming === 'START') return String(start.getUTCFullYear());
    if (naming === 'SPAN') {
      const [a, b] = [start.getUTCFullYear(), end.getUTCFullYear()];
      return a === b ? String(a) : `${a}/${b}`;
    }
    return null;
  }

  private async assertNameFree(tx: Prisma.TransactionClient, schoolId: string, name: string, exceptId?: string) {
    const clash = await tx.academicYear.findFirst({
      where: { schoolId, nameKey: nameKeyOf(name), ...(exceptId && { id: { not: exceptId } }) },
    });
    if (clash) throw conflict('ACADEMIC_YEAR_NAME_TAKEN', `An academic year called "${clash.name}" already exists`);
  }

  private async assertNoOverlap(tx: Prisma.TransactionClient, schoolId: string, start: Date, end: Date, exceptId?: string) {
    const clash = await tx.academicYear.findFirst({
      where: {
        schoolId,
        status: { not: 'ARCHIVED' },
        startDate: { lte: end },
        endDate: { gte: start },
        ...(exceptId && { id: { not: exceptId } }),
      },
    });
    if (clash) {
      throw conflict('ACADEMIC_YEAR_OVERLAP', `These dates overlap ${clash.name} (${isoDate(clash.startDate)} to ${isoDate(clash.endDate)}). Allow overlapping years in the school settings if that is intended.`, {
        overlaps: clash.name,
      });
    }
  }

  private async assertPeriod(tx: Prisma.TransactionClient, year: AcademicYear, start: Date, end: Date, name: string, exceptId?: string) {
    if (end < start) throw invalid('endDate', 'The end date cannot be before the start date');
    if (start < year.startDate) throw invalid('startDate', `Must be on or after the start of ${year.name} (${isoDate(year.startDate)})`);
    if (end > year.endDate) throw invalid('endDate', `Must be on or before the end of ${year.name} (${isoDate(year.endDate)})`);

    const others = { academicYearId: year.id, ...(exceptId && { id: { not: exceptId } }) };
    const sameName = await tx.academicPeriod.findFirst({ where: { ...others, nameKey: nameKeyOf(name) } });
    if (sameName) throw conflict('ACADEMIC_PERIOD_NAME_TAKEN', `${year.name} already has a period called "${sameName.name}"`);
    const overlap = await tx.academicPeriod.findFirst({ where: { ...others, startDate: { lte: end }, endDate: { gte: start } } });
    if (overlap) {
      throw conflict('ACADEMIC_PERIOD_OVERLAP', `These dates overlap ${overlap.name} (${isoDate(overlap.startDate)} to ${isoDate(overlap.endDate)})`, { overlaps: overlap.name });
    }
  }
}
