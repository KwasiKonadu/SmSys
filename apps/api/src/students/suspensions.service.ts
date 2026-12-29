import { Injectable } from '@nestjs/common';
import { announce } from '../notifications/announce.js';
import { schoolDate } from '../school-config/business-date.js';
import { conflict, isoDate, notFound, toDate } from '../school-config/config-support.js';
import { nameOf, StudentSupport } from './student-support.js';

/**
 * A student's suspensions. One is current from its first day until its last day, or until it is lifted; they are kept
 * as history and never deleted. Suspending a student tells the student and the primary guardian.
 */
@Injectable()
export class SuspensionsService {
  constructor(private readonly s: StudentSupport) {}

  private present(r: { id: string; reason: string; startsOn: Date; endsOn: Date | null; liftedAt: Date | null; createdAt: Date }, today: string) {
    const startsOn = isoDate(r.startsOn);
    const endsOn = r.endsOn ? isoDate(r.endsOn) : null;
    const state = r.liftedAt ? 'LIFTED' : endsOn && endsOn < today ? 'ENDED' : startsOn > today ? 'UPCOMING' : 'CURRENT';
    return { id: r.id, reason: r.reason, startsOn, endsOn, liftedAt: r.liftedAt?.toISOString() ?? null, state, createdAt: r.createdAt.toISOString() };
  }

  async list(schoolId: string, studentId: string) {
    if (!(await this.s.prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true } }))) throw notFound('Student');
    const [rows, today] = await Promise.all([
      this.s.prisma.studentSuspension.findMany({ where: { schoolId, studentId }, orderBy: [{ startsOn: 'desc' }, { createdAt: 'desc' }] }),
      schoolDate(this.s.prisma, schoolId).then(isoDate),
    ]);
    return { items: rows.map((r) => this.present(r, today)) };
  }

  async suspend(schoolId: string, actorUserId: string, studentId: string, input: { reason: string; startsOn: string; endsOn?: string | null }) {
    await this.s.write(schoolId, async (tx) => {
      const student = await tx.student.findFirst({ where: { id: studentId, schoolId }, include: { person: true } });
      if (!student) throw notFound('Student');
      const today = isoDate(await schoolDate(tx, schoolId));
      const open = await tx.studentSuspension.findFirst({ where: { schoolId, studentId, liftedAt: null, OR: [{ endsOn: null }, { endsOn: { gte: toDate(today) } }] } });
      if (open) throw conflict('ALREADY_SUSPENDED', `${nameOf(student.person)} is already suspended. Lift that suspension first.`);
      const row = await tx.studentSuspension.create({
        data: { schoolId, studentId, reason: input.reason, startsOn: toDate(input.startsOn), endsOn: input.endsOn ? toDate(input.endsOn) : null, createdByUserId: actorUserId },
      });
      await this.s.record(tx, 'STUDENT_CHANGED', schoolId, actorUserId, { action: 'suspended', studentId, name: nameOf(student.person), suspensionId: row.id, startsOn: input.startsOn, endsOn: input.endsOn ?? null });
      await announce(tx, [{
        schoolId, type: 'student.suspended', dedupeKey: `student.suspended:${row.id}`, actorUserId, studentId, refs: { suspensionId: row.id },
        vars: { reason: input.reason, from_date: input.startsOn, until: input.endsOn ? `until ${input.endsOn}` : 'until further notice' },
      }]);
    });
    return this.list(schoolId, studentId);
  }

  async lift(schoolId: string, actorUserId: string, studentId: string, suspensionId: string) {
    await this.s.write(schoolId, async (tx) => {
      const row = await tx.studentSuspension.findFirst({ where: { id: suspensionId, schoolId, studentId } });
      if (!row) throw notFound('Suspension');
      if (row.liftedAt) throw conflict('ALREADY_LIFTED', 'This suspension has already been lifted');
      await tx.studentSuspension.update({ where: { id: row.id }, data: { liftedAt: new Date(), liftedByUserId: actorUserId } });
      await this.s.record(tx, 'STUDENT_CHANGED', schoolId, actorUserId, { action: 'suspension_lifted', studentId, suspensionId });
    });
    return this.list(schoolId, studentId);
  }
}
