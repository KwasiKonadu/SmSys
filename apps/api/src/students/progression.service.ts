import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { BadRequestException } from '@nestjs/common';
import { conflict, invalid, notFound, toDate } from '../school-config/config-support.js';
import { EnrollmentsService, OUTCOMES } from './enrollments.service.js';
import type { Outcome, ProgressionInput } from './student-schemas.js';
import { nameOf, StudentSupport } from './student-support.js';
import { announce } from '../notifications/announce.js';
import { schoolDate } from '../school-config/business-date.js';

/**
 * Moving a class (or a whole year) forward. `preview` proposes an outcome for
 * every eligible student; the person doing it adjusts individual outcomes; `confirm`
 * applies them all or none, in one transaction under the school's lock, and
 * records the batch (who, when, from where) and each student's movement.
 * Nothing here deletes: the old enrolment is ended with its outcome and a new
 * one begins where the student continues.
 */
@Injectable()
export class ProgressionService {
  constructor(
    private readonly s: StudentSupport,
    private readonly enrollments: EnrollmentsService,
  ) {}

  /** Units a student could move into in the target year: active, and unscoped or scoped to that year. */
  private async targetUnits(schoolId: string, targetYearId: string) {
    return this.s.prisma.structureUnit.findMany({
      where: { schoolId, status: 'ACTIVE', OR: [{ academicYearId: null }, { academicYearId: targetYearId }] },
      select: { id: true, name: true, code: true, sortOrder: true, kindId: true, kind: { select: { name: true } } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async preview(schoolId: string, q: { sourceYearId: string; sourceUnitId?: string; targetYearId?: string }) {
    const [sourceYear, targetYear] = await Promise.all([
      this.s.prisma.academicYear.findFirst({ where: { id: q.sourceYearId, schoolId } }),
      q.targetYearId ? this.s.prisma.academicYear.findFirst({ where: { id: q.targetYearId, schoolId } }) : null,
    ]);
    if (!sourceYear) throw invalid('sourceYearId', 'Choose an academic year of this school');
    if (q.targetYearId && !targetYear) throw invalid('targetYearId', 'Choose an academic year of this school');
    const rows = await this.s.prisma.enrollment.findMany({
      where: { schoolId, academicYearId: q.sourceYearId, status: 'ACTIVE', ...(q.sourceUnitId && { unitId: q.sourceUnitId }), student: { status: 'ACTIVE' } },
      select: {
        id: true, studentId: true, rollNumber: true,
        unit: { select: { id: true, name: true, sortOrder: true, kindId: true } },
        student: { select: { admissionNumber: true, person: { select: { firstName: true, otherNames: true, lastName: true } } } },
      },
      orderBy: [{ unit: { sortOrder: 'asc' } }, { student: { person: { lastName: 'asc' } } }, { student: { person: { firstName: 'asc' } } }],
      take: 1000,
    });
    const units = targetYear ? await this.targetUnits(schoolId, targetYear.id) : [];
    const already = targetYear
      ? new Set((await this.s.prisma.enrollment.findMany({ where: { schoolId, academicYearId: targetYear.id, status: 'ACTIVE', studentId: { in: rows.map((r) => r.studentId) } }, select: { studentId: true } })).map((e) => e.studentId))
      : new Set<string>();

    // The next level up is the unit of the same kind with the next higher order; none left means the last level.
    const highest = new Map<string, number>();
    for (const u of units) highest.set(u.kindId, Math.max(highest.get(u.kindId) ?? -Infinity, u.sortOrder));
    const nextOf = (unit: { sortOrder: number; kindId: string }) =>
      units.filter((u) => u.kindId === unit.kindId && u.sortOrder > unit.sortOrder).sort((a, b) => a.sortOrder - b.sortOrder)[0] ?? null;

    const students = rows.map((r) => {
      const blocked = already.has(r.studentId);
      const next = targetYear ? nextOf(r.unit) : null;
      const last = targetYear && !next && r.unit.sortOrder >= (highest.get(r.unit.kindId) ?? -Infinity) && sourceYear.id !== targetYear.id;
      const proposed: { outcome: Outcome | null; targetUnitId: string | null } = blocked
        ? { outcome: null, targetUnitId: null }
        : next ? { outcome: 'PROMOTE', targetUnitId: next.id }
        : last ? { outcome: 'GRADUATE', targetUnitId: null }
        : { outcome: null, targetUnitId: null };
      return {
        enrollmentId: r.id, studentId: r.studentId, name: nameOf(r.student.person), admissionNumber: r.student.admissionNumber,
        rollNumber: r.rollNumber, unit: { id: r.unit.id, name: r.unit.name },
        blocked: blocked ? 'Already enrolled in the target year' : null, proposed,
      };
    });
    return {
      sourceYear: { id: sourceYear.id, name: sourceYear.name, status: sourceYear.status },
      targetYear: targetYear && { id: targetYear.id, name: targetYear.name, status: targetYear.status },
      targetUnits: units.map((u) => ({ id: u.id, name: u.name, code: u.code, kind: u.kind.name })),
      outcomes: Object.keys(OUTCOMES),
      students,
    };
  }

  /** Applies every decision or none. Problems are all reported together, per student. */
  async confirm(schoolId: string, actorUserId: string, input: ProgressionInput) {
    const batchId = await this.s.write(schoolId, async (tx) => {
      const sourceYear = await tx.academicYear.findFirst({ where: { id: input.sourceYearId, schoolId } });
      if (!sourceYear) throw invalid('sourceYearId', 'Choose an academic year of this school');
      if (sourceYear.status === 'ARCHIVED') throw conflict('ACADEMIC_YEAR_LOCKED', `${sourceYear.name} is archived; its enrolments cannot be changed`);
      if (input.sourceUnitId && !(await tx.structureUnit.findFirst({ where: { id: input.sourceUnitId, schoolId }, select: { id: true } }))) throw invalid('sourceUnitId', 'Choose a class of this school');

      const needsTarget = input.decisions.some((d) => OUTCOMES[d.outcome].continues);
      let targetYear: { id: string; name: string } | null = null;
      if (needsTarget) {
        if (!input.targetYearId) throw invalid('targetYearId', 'Choose the academic year students move into');
        targetYear = await this.enrollments.openYear(tx, schoolId, input.targetYearId, 'targetYearId');
      } else if (input.targetYearId) {
        targetYear = await tx.academicYear.findFirst({ where: { id: input.targetYearId, schoolId } });
        if (!targetYear) throw invalid('targetYearId', 'Choose an academic year of this school');
      }

      const ids = input.decisions.map((d) => d.enrollmentId);
      if (new Set(ids).size !== ids.length) throw invalid('decisions', 'A student appears more than once');
      const found = await tx.enrollment.findMany({
        where: { schoolId, id: { in: ids } },
        include: { unit: true, student: { include: { person: true } } },
      });
      const byId = new Map(found.map((e) => [e.id, e]));

      const problems: { enrollmentId: string; message: string }[] = [];
      const unitCache = new Map<string, Awaited<ReturnType<typeof this.enrollments.placeableUnit>> | string>();
      const checkUnit = async (unitId: string) => {
        if (!unitCache.has(unitId)) {
          try {
            unitCache.set(unitId, await this.enrollments.placeableUnit(tx, schoolId, targetYear!.id, unitId, 'targetUnitId'));
          } catch (error) {
            unitCache.set(unitId, ((error as BadRequestException).getResponse() as { message: string[] }).message[0].replace(/^targetUnitId: /, ''));
          }
        }
        return unitCache.get(unitId)!;
      };
      for (const d of input.decisions) {
        const e = byId.get(d.enrollmentId);
        const fail = (message: string) => problems.push({ enrollmentId: d.enrollmentId, message: `${e ? nameOf(e.student.person) : 'Unknown enrolment'}: ${message}` });
        if (!e) { fail('not an enrolment of this school'); continue; }
        if (e.academicYearId !== input.sourceYearId || (input.sourceUnitId && e.unitId !== input.sourceUnitId)) { fail('not in the selected year and class'); continue; }
        if (e.status !== 'ACTIVE') { fail(`enrolment already ended (${e.status.toLowerCase()})`); continue; }
        if (e.student.status !== 'ACTIVE') { fail(`student is ${e.student.status.toLowerCase()}`); continue; }
        if (OUTCOMES[d.outcome].continues) {
          if (!d.targetUnitId) { fail('choose the class to move into'); continue; }
          if (d.outcome === 'PROMOTE' && targetYear!.id === sourceYear.id) { fail('promotion needs a different academic year'); continue; }
          const unit = await checkUnit(d.targetUnitId);
          if (typeof unit === 'string') { fail(unit); continue; }
          if (d.outcome === 'PROMOTE' && d.targetUnitId === e.unitId && targetYear!.id === sourceYear.id) { fail('already in that class'); continue; }
          if (targetYear!.id !== sourceYear.id && (await tx.enrollment.count({ where: { schoolId, studentId: e.studentId, academicYearId: targetYear!.id, status: 'ACTIVE' } })) > 0) fail(`already enrolled in ${targetYear!.name}`);
        } else if (d.targetUnitId) {
          fail('a leaving outcome has no target class');
        }
      }
      if (problems.length > 0) {
        throw new BadRequestException({ statusCode: 400, error: 'Bad Request', code: 'PROGRESSION_INVALID', message: problems.map((p) => `decisions: ${p.message}`), problems });
      }

      const batch = await tx.progressionBatch.create({
        data: { schoolId, sourceYearId: sourceYear.id, sourceUnitId: input.sourceUnitId ?? null, targetYearId: targetYear?.id ?? null, note: input.note ?? null, studentCount: input.decisions.length, performedByUserId: actorUserId },
      });
      const effective = input.effectiveOn ? toDate(input.effectiveOn) : await schoolDate(tx, schoolId);
      const counts: Record<string, number> = {};
      let statusChanges = 0;
      for (const d of input.decisions) {
        const e = byId.get(d.enrollmentId)!;
        const rule = OUTCOMES[d.outcome];
        counts[d.outcome] = (counts[d.outcome] ?? 0) + 1;
        // The source ends first, so a repeat within the same year can start its new enrolment.
        await tx.enrollment.update({ where: { id: e.id }, data: { status: rule.enrollment, endedOn: effective < e.enrolledOn ? e.enrolledOn : effective } });
        if (rule.continues) {
          const unit = unitCache.get(d.targetUnitId!) as { id: string };
          await this.enrollments.begin(tx, schoolId, actorUserId, e.studentId, { academicYearId: targetYear!.id, unitId: unit.id, enrolledOn: effective }, { kind: rule.transition, fromEnrollmentId: e.id, fromUnitId: e.unitId, batchId: batch.id, note: d.note });
        } else {
          // `finish` also ends the enrolment, which is already done; it records the movement and the student's status.
          if ((await this.enrollments.finish(tx, schoolId, actorUserId, { ...e, enrolledOn: e.enrolledOn }, d.outcome as Outcome, { endedOn: effective, batchId: batch.id, note: d.note })).studentChanged) statusChanges++;
        }
      }
      await announce(tx, input.decisions.map((d) => {
        const studentId = byId.get(d.enrollmentId)!.studentId;
        return { schoolId, type: 'student.progression_completed' as const, dedupeKey: `student.progression:${batch.id}:${studentId}`, actorUserId, studentId, vars: { academic_year: sourceYear.name } };
      }));
      await this.s.record(tx, 'STUDENT_PROGRESSION', schoolId, actorUserId, {
        action: 'progressed', batchId: batch.id, sourceYear: sourceYear.name, sourceYearId: sourceYear.id, sourceUnitId: input.sourceUnitId ?? null,
        targetYear: targetYear?.name ?? null, students: input.decisions.length, outcomes: counts as Prisma.InputJsonObject, studentStatusChanges: statusChanges,
      });
      return batch.id;
    });
    return this.batch(schoolId, batchId);
  }

  async batches(schoolId: string) {
    const rows = await this.s.prisma.progressionBatch.findMany({
      where: { schoolId },
      select: {
        id: true, studentCount: true, performedAt: true, note: true,
        sourceYear: { select: { id: true, name: true } }, sourceUnit: { select: { id: true, name: true } }, targetYear: { select: { id: true, name: true } },
      },
      orderBy: [{ performedAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    const actors = await this.s.prisma.progressionBatch.findMany({ where: { schoolId, id: { in: rows.map((r) => r.id) } }, select: { id: true, performedBy: { select: { fullName: true } } } });
    const by = new Map(actors.map((a) => [a.id, a.performedBy.fullName]));
    return rows.map((r) => ({ ...r, performedBy: by.get(r.id) ?? null }));
  }

  async batch(schoolId: string, id: string) {
    const batch = await this.s.prisma.progressionBatch.findFirst({
      where: { id, schoolId },
      include: {
        sourceYear: { select: { id: true, name: true } }, sourceUnit: { select: { id: true, name: true } }, targetYear: { select: { id: true, name: true } },
        performedBy: { select: { fullName: true } },
        transitions: {
          select: {
            id: true, kind: true, note: true, studentId: true, fromUnit: { select: { name: true } }, toUnit: { select: { name: true } },
            student: { select: { admissionNumber: true, person: { select: { firstName: true, otherNames: true, lastName: true } } } },
          },
          orderBy: { id: 'asc' },
        },
      },
    });
    if (!batch) throw notFound('Progression');
    return {
      id: batch.id, performedAt: batch.performedAt, performedBy: batch.performedBy.fullName, note: batch.note, studentCount: batch.studentCount,
      sourceYear: batch.sourceYear, sourceUnit: batch.sourceUnit, targetYear: batch.targetYear,
      transitions: batch.transitions.map((t) => ({
        id: t.id, outcome: t.kind, note: t.note, studentId: t.studentId, student: nameOf(t.student.person), admissionNumber: t.student.admissionNumber,
        fromUnit: t.fromUnit?.name ?? null, toUnit: t.toUnit?.name ?? null,
      })),
    };
  }
}
