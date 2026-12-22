import { BadRequestException, Injectable } from '@nestjs/common';
import type { SchoolContext } from '../access/school-context.js';
import { Prisma } from '../generated/prisma/client.js';
import { conflict, notFound } from '../school-config/config-support.js';
import { nameOf } from '../students/student-support.js';
import { ExamSupport, type ExamFacts, type Scope } from './exam-support.js';

type Entry = { enrollmentId: string; componentId: string; state: 'ENTERED' | 'ABSENT' | 'EXEMPT' | 'NOT_ENTERED'; score?: string | null };

@Injectable()
export class ExamScoresService {
  constructor(private readonly s: ExamSupport) {}

  /** The (class, subject) sheets of an examination the person may work with, with how complete each is. */
  async sheets(schoolId: string, scope: Scope, examId: string, client: Prisma.TransactionClient = this.s.prisma) {
    const exam = await this.s.loadExam(client, schoolId, examId);
    const eligible = await this.s.eligible(client, schoolId, exam);
    const byUnit = new Map<string, number>();
    for (const e of eligible) byUnit.set(e.unitId, (byUnit.get(e.unitId) ?? 0) + 1);
    const units = await client.structureUnit.findMany({ where: { schoolId, id: { in: [...byUnit.keys()] } }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    // One after another: a caller's transaction has a single connection.
    const scoreRows = await client.examScore.groupBy({ by: ['unitId', 'subjectId', 'state'], where: { schoolId, examinationId: examId }, _count: { _all: true } });
    const resultRows = await client.examResult.groupBy({ by: ['unitId', 'subjectId', 'status', 'stale'], where: { schoolId, examinationId: examId }, _count: { _all: true } });
    const items = [];
    for (const unit of units) {
      for (const subject of await this.s.subjectsForClass(client, schoolId, examId, unit.id)) {
        if (!(await this.s.canSee(client, schoolId, scope, exam, unit.id, subject.id))) continue;
        const components = await this.s.componentsFor(client, schoolId, examId, subject.id);
        if (components.length === 0) continue;
        const students = byUnit.get(unit.id) ?? 0;
        const count = (state: string) => scoreRows.filter((r) => r.unitId === unit.id && r.subjectId === subject.id && r.state === state).reduce((n, r) => n + r._count._all, 0);
        const entered = count('ENTERED') + count('ABSENT') + count('EXEMPT');
        const results: Record<string, number> = {};
        let stale = 0;
        for (const r of resultRows.filter((x) => x.unitId === unit.id && x.subjectId === subject.id)) {
          results[r.status] = (results[r.status] ?? 0) + r._count._all;
          if (r.stale && r.status !== 'FINALIZED') stale += r._count._all;
        }
        items.push({
          unit, subject, students, components: components.length, expected: students * components.length, recorded: entered, scored: count('ENTERED'), absent: count('ABSENT'), exempt: count('EXEMPT'),
          notEntered: Math.max(0, students * components.length - entered), results, stale,
        });
      }
    }
    return { items };
  }

  /** One sheet: the eligible students of a class with the scores recorded for each component of the subject. */
  async sheet(schoolId: string, scope: Scope, examId: string, subjectId: string, unitId: string) {
    const exam = await this.s.loadExam(this.s.prisma, schoolId, examId);
    if (!(await this.s.canSee(this.s.prisma, schoolId, scope, exam, unitId, subjectId))) throw notFound('Sheet');
    const work = await this.s.canWork(this.s.prisma, schoolId, scope, exam, unitId, subjectId);
    const oversee = await this.s.canOversee(this.s.prisma, schoolId, scope, exam, unitId);
    const unit = await this.s.prisma.structureUnit.findFirst({ where: { id: unitId, schoolId }, select: { id: true, name: true } });
    const subject = (await this.s.subjectsForClass(this.s.prisma, schoolId, examId, unitId)).find((x) => x.id === subjectId);
    if (!unit || !subject) throw notFound('Sheet');
    const components = await this.s.componentsFor(this.s.prisma, schoolId, examId, subjectId);
    const eligible = (await this.s.eligible(this.s.prisma, schoolId, exam)).filter((e) => e.unitId === unitId);
    const enrollments = await this.s.prisma.enrollment.findMany({
      where: { schoolId, id: { in: eligible.map((e) => e.enrollmentId) } },
      select: { id: true, rollNumber: true, student: { select: { id: true, admissionNumber: true, person: { select: { firstName: true, otherNames: true, lastName: true } } } } },
    });
    const [scores, results] = await Promise.all([
      this.s.prisma.examScore.findMany({ where: { schoolId, examinationId: examId, subjectId, enrollmentId: { in: enrollments.map((e) => e.id) } } }),
      this.s.prisma.examResult.findMany({ where: { schoolId, examinationId: examId, subjectId, enrollmentId: { in: enrollments.map((e) => e.id) } } }),
    ]);
    const students = enrollments
      .map((e) => ({
        enrollmentId: e.id, studentId: e.student.id, name: nameOf(e.student.person), admissionNumber: e.student.admissionNumber, rollNumber: e.rollNumber,
        sort: `${e.student.person.lastName} ${e.student.person.firstName}`.toLowerCase(),
        scores: Object.fromEntries(components.map((c) => {
          const row = scores.find((x) => x.enrollmentId === e.id && x.componentId === c.id);
          return [c.id, row ? { state: row.state, score: row.score?.toFixed(2) ?? null } : null];
        })),
        result: ((r) => (r ? { id: r.id, status: r.status, stale: r.stale, total: r.total?.toFixed(2) ?? null, grade: r.gradeLabel, reasons: r.incompleteReasons as string[] } : null))(results.find((x) => x.enrollmentId === e.id)),
      }))
      .sort((a, b) => a.sort.localeCompare(b.sort) || a.enrollmentId.localeCompare(b.enrollmentId))
      .map(({ sort: _sort, ...rest }) => rest);
    return {
      examination: { id: exam.id, name: exam.name, status: exam.status, absentPolicy: exam.absentPolicy },
      unit, subject, editable: exam.status === 'ACTIVE' && work,
      /** What this person may do with the sheet: the subject's teacher enters, calculates and sends for review; the class teacher approves and finalizes. */
      roles: { work, oversee },
      components: components.map((c) => ({ id: c.id, name: c.name, maxScore: c.maxScore.toFixed(2), weight: c.weight.toFixed(2) })),
      students,
    };
  }

  /**
   * Saves scores for one class and subject, all or nothing. Anything not mentioned is left as it was, and a
   * missing score is never saved as zero. "Not entered" removes a recorded score.
   */
  /** The one way scores are written, inside the caller's transaction, which holds the school lock. */
  async enterIn(tx: Prisma.TransactionClient, school: Pick<SchoolContext, 'schoolId' | 'userId'>, scope: Scope, examId: string, input: { subjectId: string; unitId: string; entries: Entry[] }) {
    const schoolId = school.schoolId;
  const exam = (await this.s.loadExam(tx, schoolId, examId)) as ExamFacts & { name: string };
  if (!(await this.s.canWork(tx, schoolId, scope, exam, input.unitId, input.subjectId))) throw notFound('Sheet');
  if (exam.status === 'DRAFT') throw conflict('EXAM_NOT_ACTIVE', 'Activate the examination before entering scores');
  if (exam.status === 'CLOSED') throw conflict('EXAM_CLOSED', 'This examination is closed; scores can no longer be entered');
  const subject = (await this.s.subjectsForClass(tx, schoolId, examId, input.unitId)).find((x) => x.id === input.subjectId);
  if (!subject) throw notFound('Sheet');
  const components = new Map((await this.s.componentsFor(tx, schoolId, examId, input.subjectId)).map((c) => [c.id, c]));
  const eligible = new Map((await this.s.eligible(tx, schoolId, exam)).filter((e) => e.unitId === input.unitId).map((e) => [e.enrollmentId, e]));
  const finalized = new Set(
    (await tx.examResult.findMany({ where: { schoolId, examinationId: examId, subjectId: input.subjectId, status: 'FINALIZED' }, select: { enrollmentId: true } })).map((r) => r.enrollmentId),
  );
  const problems: string[] = [];
  const seen = new Set<string>();
  entries: for (const [i, e] of input.entries.entries()) {
    const at = `entries.${i + 1}`;
    const component = components.get(e.componentId);
    if (!eligible.has(e.enrollmentId)) { problems.push(`${at}: that student is not eligible in this class for this examination`); continue; }
    if (!component) { problems.push(`${at}: that component does not apply to this subject`); continue; }
    if (seen.has(`${e.enrollmentId}:${e.componentId}`)) { problems.push(`${at}: the same student and component appear twice`); continue; }
    seen.add(`${e.enrollmentId}:${e.componentId}`);
    if (finalized.has(e.enrollmentId)) { problems.push(`${at}: this student's result is finalized; use a correction`); continue; }
    if (e.state === 'ENTERED') {
      if (e.score === null || e.score === undefined) { problems.push(`${at}: enter a score, or choose absent, exempt or not entered`); continue entries; }
      if (new Prisma.Decimal(e.score).gt(component.maxScore)) problems.push(`${at}: ${e.score} is above the maximum of ${component.maxScore.toFixed(2)} for ${component.name}`);
    } else if (e.score !== null && e.score !== undefined) {
      problems.push(`${at}: a score cannot be given with the state ${e.state}`);
    }
  }
  if (problems.length > 0) throw new BadRequestException({ statusCode: 400, error: 'Bad Request', code: 'INVALID_SCORES', message: problems.slice(0, 50), problems });

  const existing = await tx.examScore.findMany({ where: { schoolId, examinationId: examId, subjectId: input.subjectId, enrollmentId: { in: [...eligible.keys()] } } });
  const tally = { entered: 0, absent: 0, exempt: 0, cleared: 0, unchanged: 0 };
  // What an existing mark was and became, for the audit log. A first entry is not a change to anything.
  const changes: { enrollmentId: string; componentId: string; from: string; to: string }[] = [];
  const noted = (state: string, score: Prisma.Decimal | null) => (state === 'ENTERED' ? score!.toFixed(2) : state);
  for (const e of input.entries) {
    const before = existing.find((x) => x.enrollmentId === e.enrollmentId && x.componentId === e.componentId);
    if (e.state === 'NOT_ENTERED') {
      if (!before) { tally.unchanged++; continue; }
      await tx.examScore.delete({ where: { id: before.id } });
      changes.push({ enrollmentId: e.enrollmentId, componentId: e.componentId, from: noted(before.state, before.score), to: 'NOT_ENTERED' });
      tally.cleared++;
      continue;
    }
    const score = e.state === 'ENTERED' ? new Prisma.Decimal(e.score!) : null;
    if (before && before.state === e.state && (before.score === null ? score === null : score !== null && before.score.eq(score))) { tally.unchanged++; continue; }
    const enrolment = eligible.get(e.enrollmentId)!;
    if (before) {
      await tx.examScore.update({ where: { id: before.id }, data: { state: e.state, score, unitId: input.unitId, updatedByUserId: school.userId } });
      changes.push({ enrollmentId: e.enrollmentId, componentId: e.componentId, from: noted(before.state, before.score), to: noted(e.state, score) });
    } else {
      await tx.examScore.create({
        data: { schoolId, examinationId: examId, academicYearId: exam.academicYearId, componentId: e.componentId, subjectId: input.subjectId, enrollmentId: e.enrollmentId, studentId: enrolment.studentId, unitId: input.unitId, state: e.state, score, enteredByUserId: school.userId, updatedByUserId: school.userId },
      });
    }
    if (e.state === 'ENTERED') tally.entered++;
    else if (e.state === 'ABSENT') tally.absent++;
    else tally.exempt++;
  }
  const changed = tally.entered + tally.absent + tally.exempt + tally.cleared;
  if (changed > 0) {
    await this.s.record(tx, 'EXAM_SCORES_ENTERED', schoolId, school.userId, { examinationId: examId, subjectId: input.subjectId, unitId: input.unitId, changed, ...tally, ...(changes.length && { changes }) });
  }
  }

  async enter(school: SchoolContext, scope: Scope, examId: string, input: { subjectId: string; unitId: string; entries: Entry[] }) {
    const schoolId = school.schoolId;
    await this.s.write(schoolId, (tx) => this.enterIn(tx, school, scope, examId, input));
    return this.sheet(schoolId, scope, examId, input.subjectId, input.unitId);
  }
}
