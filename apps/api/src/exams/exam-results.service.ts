import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { SchoolContext } from '../access/school-context.js';
import { ExamPermissions as P } from '../access/permissions/index.js';
import { Prisma } from '../generated/prisma/client.js';
import { conflict, invalid, isoDate, notFound } from '../school-config/config-support.js';
import { nameOf } from '../students/student-support.js';
import { calculate, gradeFor, overallTotal, type CalcBand, type CalcComponent, type CalcScore } from './exam-calculation.js';
import { ExamSupport, type ExamFacts, type Scope } from './exam-support.js';
import { announce } from '../notifications/announce.js';

type Tx = Prisma.TransactionClient;
const ORDER = ['INCOMPLETE', 'CALCULATED', 'UNDER_REVIEW', 'APPROVED', 'FINALIZED'] as const;

const asComponents = (rows: { id: string; name: string; maxScore: Prisma.Decimal; weight: Prisma.Decimal }[]): CalcComponent[] =>
  rows.map((c) => ({ id: c.id, name: c.name, maxScore: c.maxScore.toFixed(2), weight: c.weight.toFixed(2) }));

/** JSON text with sorted keys: the database does not keep the key order of a stored document. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
}

@Injectable()
export class ExamResultsService {
  constructor(private readonly s: ExamSupport) {}

  /** The subject's teacher works the sheet (calculate, send for review); the class teacher oversees it (approve, finalize, send back). */
  private async batchExam(tx: Tx, schoolId: string, scope: Scope, examId: string, subjectId: string, unitId: string, role: 'work' | 'oversee' = 'work') {
    const exam = (await this.s.loadExam(tx, schoolId, examId)) as ExamFacts & { name: string };
    const allowed = role === 'work' ? await this.s.canWork(tx, schoolId, scope, exam, unitId, subjectId) : await this.s.canOversee(tx, schoolId, scope, exam, unitId);
    if (!allowed) throw notFound('Sheet');
    if (exam.status === 'DRAFT') throw conflict('EXAM_NOT_ACTIVE', 'Activate the examination first');
    return exam;
  }

  private async scoresOf(tx: Tx, schoolId: string, examId: string, subjectId: string, enrollmentIds: string[]) {
    const rows = await tx.examScore.findMany({ where: { schoolId, examinationId: examId, subjectId, enrollmentId: { in: enrollmentIds } } });
    const byEnrollment = new Map<string, Map<string, CalcScore>>();
    for (const r of rows) {
      const m = byEnrollment.get(r.enrollmentId) ?? new Map<string, CalcScore>();
      m.set(r.componentId, { state: r.state, score: r.score?.toFixed(2) ?? null });
      byEnrollment.set(r.enrollmentId, m);
    }
    return byEnrollment;
  }

  /** Calculates every eligible student's result for one class and subject. Finalized results are left alone. */
  async calculate(school: SchoolContext, scope: Scope, examId: string, subjectId: string, unitId: string) {
    const schoolId = school.schoolId;
    const summary = await this.s.write(schoolId, async (tx) => {
      const exam = await this.batchExam(tx, schoolId, scope, examId, subjectId, unitId);
      if (!(await this.s.subjectsForClass(tx, schoolId, examId, unitId)).some((x) => x.id === subjectId)) throw notFound('Sheet');
      if (!exam.gradingSystemId) throw conflict('NO_GRADING_SYSTEM', 'The examination has no grading system');
      const version = await this.s.latestVersion(tx, schoolId, exam.gradingSystemId);
      if (!version) throw conflict('NO_GRADING_SYSTEM', 'The grading system has no bands');
      const bands = await this.s.bandsOf(tx, schoolId, version.id);
      const components = asComponents(await this.s.componentsFor(tx, schoolId, examId, subjectId));
      if (components.length === 0) throw conflict('NO_COMPONENTS', 'No component applies to this subject');
      const eligible = (await this.s.eligible(tx, schoolId, exam)).filter((e) => e.unitId === unitId);
      const scores = await this.scoresOf(tx, schoolId, examId, subjectId, eligible.map((e) => e.enrollmentId));
      const existing = new Map((await tx.examResult.findMany({ where: { schoolId, examinationId: examId, subjectId, enrollmentId: { in: eligible.map((e) => e.enrollmentId) } } })).map((r) => [r.enrollmentId, r]));
      const tally = { students: eligible.length, calculated: 0, unchanged: 0, incomplete: 0, skippedFinalized: 0 };
      const now = new Date();
      for (const e of eligible) {
        const before = existing.get(e.enrollmentId);
        if (before?.status === 'FINALIZED') { tally.skippedFinalized++; continue; }
        const calc = calculate(components, scores.get(e.enrollmentId) ?? new Map(), exam.absentPolicy, bands);
        const data = {
          status: calc.complete ? ('CALCULATED' as const) : ('INCOMPLETE' as const), stale: false, unitId,
          total: calc.total, gradeLabel: calc.grade?.label ?? null, gradeDescription: calc.grade?.description ?? null, gradePoints: calc.grade?.points ?? null, gradeRemark: calc.grade?.remark ?? null,
          gradingVersionId: calc.complete ? version.id : null, absentPolicy: exam.absentPolicy,
          breakdown: calc.breakdown as unknown as Prisma.InputJsonValue, incompleteReasons: calc.reasons as unknown as Prisma.InputJsonValue,
          calculatedByUserId: school.userId, calculatedAt: now, reviewedByUserId: null, reviewedAt: null, approvedByUserId: null, approvedAt: null,
        };
        if (!calc.complete) tally.incomplete++;
        if (before) {
          const same = !before.stale && (before.status !== 'INCOMPLETE') === calc.complete && (before.total?.toFixed(2) ?? null) === (calc.total ?? null) && before.gradeLabel === (calc.grade?.label ?? null)
            && before.gradingVersionId === data.gradingVersionId && before.absentPolicy === exam.absentPolicy
            && canonical(before.breakdown) === canonical(calc.breakdown) && canonical(before.incompleteReasons) === canonical(calc.reasons) && before.unitId === unitId;
          if (same) { tally.unchanged++; continue; }
          await tx.examResult.update({ where: { id: before.id }, data });
        } else {
          await tx.examResult.create({ data: { schoolId, examinationId: examId, academicYearId: exam.academicYearId, subjectId, enrollmentId: e.enrollmentId, studentId: e.studentId, ...data } });
        }
        tally.calculated++;
      }
      await this.s.record(tx, 'EXAM_RESULTS_CALCULATED', schoolId, school.userId, { examinationId: examId, subjectId, unitId, gradingVersion: version.version, ...tally });
      return tally;
    });
    return { summary, ...(await this.batch(schoolId, scope, examId, subjectId, unitId)) };
  }

  /** The results of one class and subject, with the problems that stop them moving forward. */
  async batch(schoolId: string, scope: Scope, examId: string, subjectId: string, unitId: string) {
    const exam = (await this.s.loadExam(this.s.prisma, schoolId, examId)) as ExamFacts & { name: string };
    if (!(await this.s.canSee(this.s.prisma, schoolId, scope, exam, unitId, subjectId))) throw notFound('Sheet');
    const eligible = (await this.s.eligible(this.s.prisma, schoolId, exam)).filter((e) => e.unitId === unitId);
    const rows = await this.s.prisma.examResult.findMany({
      where: { schoolId, examinationId: examId, subjectId, unitId },
      include: { enrollment: { select: { student: { select: { admissionNumber: true, person: { select: { firstName: true, otherNames: true, lastName: true } } } } } } },
    });
    const users = await this.s.prisma.user.findMany({
      where: { id: { in: rows.flatMap((r) => [r.calculatedByUserId, r.reviewedByUserId, r.approvedByUserId, r.finalizedByUserId]).filter(Boolean) as string[] } }, select: { id: true, fullName: true },
    });
    const who = (id: string | null) => users.find((u) => u.id === id)?.fullName ?? null;
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
    const problems: string[] = [];
    const missing = eligible.filter((e) => !rows.some((r) => r.enrollmentId === e.enrollmentId)).length;
    if (missing) problems.push(`${missing} student(s) have no calculated result yet`);
    if (counts.INCOMPLETE) problems.push(`${counts.INCOMPLETE} result(s) are incomplete`);
    const stale = rows.filter((r) => r.stale && r.status !== 'FINALIZED').length;
    if (stale) problems.push(`${stale} result(s) are out of date because scores changed; calculate again`);
    return {
      counts, problems, stale,
      results: rows
        .map((r) => ({
          id: r.id, enrollmentId: r.enrollmentId, studentId: r.studentId, name: nameOf(r.enrollment.student.person), admissionNumber: r.enrollment.student.admissionNumber,
          status: r.status, stale: r.stale, total: r.total?.toFixed(2) ?? null, grade: r.gradeLabel, gradeDescription: r.gradeDescription, gradePoints: r.gradePoints?.toFixed(2) ?? null,
          reasons: r.incompleteReasons as string[], correctionCount: r.correctionCount,
          calculatedBy: who(r.calculatedByUserId), calculatedAt: r.calculatedAt.toISOString(), reviewedBy: who(r.reviewedByUserId), approvedBy: who(r.approvedByUserId), finalizedBy: who(r.finalizedByUserId),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  private async move(
    school: SchoolContext, scope: Scope, examId: string, subjectId: string, unitId: string, step: 'review' | 'approve' | 'finalize',
  ) {
    const schoolId = school.schoolId;
    const target = { review: 'UNDER_REVIEW', approve: 'APPROVED', finalize: 'FINALIZED' } as const;
    const from = { review: 'CALCULATED', approve: 'UNDER_REVIEW', finalize: 'APPROVED' } as const;
    const auditType = { review: 'EXAM_RESULTS_REVIEWED', approve: 'EXAM_RESULTS_APPROVED', finalize: 'EXAM_RESULTS_FINALIZED' } as const;
    await this.s.write(schoolId, async (tx) => {
      const exam = await this.batchExam(tx, schoolId, scope, examId, subjectId, unitId, step === 'review' ? 'work' : 'oversee');
      const eligible = (await this.s.eligible(tx, schoolId, exam)).filter((e) => e.unitId === unitId);
      const rows = await tx.examResult.findMany({ where: { schoolId, examinationId: examId, subjectId, unitId } });
      const open = rows.filter((r) => r.status !== 'FINALIZED');
      const problems: string[] = [];
      const missing = eligible.filter((e) => !rows.some((r) => r.enrollmentId === e.enrollmentId)).length;
      if (missing) problems.push(`${missing} student(s) have no calculated result`);
      const incomplete = open.filter((r) => r.status === 'INCOMPLETE').length;
      if (incomplete) problems.push(`${incomplete} result(s) are incomplete`);
      const stale = open.filter((r) => r.stale).length;
      if (stale) problems.push(`${stale} result(s) are out of date because scores changed; calculate again`);
      const wrong = open.filter((r) => r.status !== from[step] && r.status !== 'INCOMPLETE').length;
      if (wrong) problems.push(`${wrong} result(s) are not ${from[step].toLowerCase().replace('_', ' ')}`);
      if (open.length === 0 && problems.length === 0) problems.push('There is nothing to move forward');
      if (problems.length > 0) throw conflict('RESULTS_NOT_READY', problems.join('; '), { problems });

      if (step === 'finalize') {
        // The calculation is repeated from the scores as they are now, with the grading version each result used; a difference means something changed.
        const components = asComponents(await this.s.componentsFor(tx, schoolId, examId, subjectId));
        const scores = await this.scoresOf(tx, schoolId, examId, subjectId, open.map((r) => r.enrollmentId));
        const bandCache = new Map<string, CalcBand[]>();
        for (const r of open) {
          if (!bandCache.has(r.gradingVersionId!)) bandCache.set(r.gradingVersionId!, await this.s.bandsOf(tx, schoolId, r.gradingVersionId!));
          const again = calculate(components, scores.get(r.enrollmentId) ?? new Map(), r.absentPolicy, bandCache.get(r.gradingVersionId!)!);
          if (!again.complete || again.total !== r.total?.toFixed(2) || again.grade?.label !== r.gradeLabel) {
            throw conflict('RESULTS_CHANGED', 'The scores no longer match the approved results. Calculate and review again.');
          }
        }
      }
      const now = new Date();
      const data: Prisma.ExamResultUncheckedUpdateManyInput = { status: target[step] };
      if (step === 'review') Object.assign(data, { reviewedByUserId: school.userId, reviewedAt: now });
      if (step === 'approve') Object.assign(data, { approvedByUserId: school.userId, approvedAt: now });
      if (step === 'finalize') Object.assign(data, { finalizedByUserId: school.userId, finalizedAt: now });
      const moved = await tx.examResult.updateMany({ where: { id: { in: open.map((r) => r.id) }, status: from[step], stale: false }, data });
      if (moved.count !== open.length) throw conflict('RESULTS_CHANGED', 'The results changed while this was being done. Try again.');
      const overall = step === 'finalize' ? await this.recordOverall(tx, schoolId, exam, unitId, open.map((r) => r.enrollmentId), now) : 0;
      if (step !== 'review') await this.announceStep(tx, schoolId, school.userId, step, exam, subjectId, unitId, open);
      await this.s.record(tx, auditType[step], schoolId, school.userId, { examinationId: examId, subjectId, unitId, results: moved.count, ...(step === 'finalize' && { overallRecorded: overall }) });
    });
    return this.batch(schoolId, scope, examId, subjectId, unitId);
  }

  private async names(tx: Tx, schoolId: string, subjectId: string, unitId: string) {
    const subject = await tx.subject.findFirstOrThrow({ where: { id: subjectId, schoolId }, select: { name: true } });
    const unit = await tx.structureUnit.findFirstOrThrow({ where: { id: unitId, schoolId }, select: { name: true } });
    return { subject_name: subject.name, class_name: unit.name };
  }

  /** Approval concerns staff, once per class and subject; finalization concerns each student. */
  private async announceStep(tx: Tx, schoolId: string, actorUserId: string, step: 'approve' | 'finalize', exam: { id: string; name: string }, subjectId: string, unitId: string, rows: { id: string; studentId: string }[]) {
    const vars = { examination_name: exam.name, ...(await this.names(tx, schoolId, subjectId, unitId)) };
    const refs = { examinationId: exam.id, subjectId };
    await announce(tx, step === 'approve'
      ? [{ schoolId, type: 'exam.results_approved', dedupeKey: `exam.approved:${exam.id}:${subjectId}:${unitId}:${randomUUID()}`, actorUserId, unitId, vars, refs }]
      : rows.map((r) => ({ schoolId, type: 'exam.results_finalized' as const, dedupeKey: `exam.finalized:${r.id}`, actorUserId, studentId: r.studentId, unitId, vars, refs })));
  }

  review(school: SchoolContext, scope: Scope, examId: string, subjectId: string, unitId: string) {
    return this.move(school, scope, examId, subjectId, unitId, 'review');
  }
  approve(school: SchoolContext, scope: Scope, examId: string, subjectId: string, unitId: string) {
    return this.move(school, scope, examId, subjectId, unitId, 'approve');
  }
  finalize(school: SchoolContext, scope: Scope, examId: string, subjectId: string, unitId: string) {
    return this.move(school, scope, examId, subjectId, unitId, 'finalize');
  }

  /**
   * Records the overall result of every student of this class whose subject results are now all finalized. The grade is
   * read with the grading version current at this moment, and that version is kept with the overall result: later
   * changes to the grading system never alter it. A student who already has one is left as they are.
   */
  private async recordOverall(tx: Tx, schoolId: string, exam: ExamFacts, unitId: string, enrollmentIds: string[], finalizedAt: Date) {
    if (!exam.gradingSystemId) return 0;
    const subjects = await this.s.subjectsForClass(tx, schoolId, exam.id, unitId);
    if (subjects.length === 0) return 0;
    const version = await this.s.latestVersion(tx, schoolId, exam.gradingSystemId);
    if (!version) return 0;
    const bands = await this.s.bandsOf(tx, schoolId, version.id);
    const existing = new Set((await tx.examOverallResult.findMany({ where: { schoolId, examinationId: exam.id, enrollmentId: { in: enrollmentIds } }, select: { enrollmentId: true } })).map((o) => o.enrollmentId));
    const results = await tx.examResult.findMany({ where: { schoolId, examinationId: exam.id, enrollmentId: { in: enrollmentIds }, subjectId: { in: subjects.map((x) => x.id) } } });
    let recorded = 0;
    for (const enrollmentId of enrollmentIds) {
      if (existing.has(enrollmentId)) continue;
      const mine = results.filter((r) => r.enrollmentId === enrollmentId);
      if (!subjects.every((sub) => mine.some((r) => r.subjectId === sub.id && r.status === 'FINALIZED' && r.total !== null))) continue;
      const total = overallTotal(subjects.map((sub) => mine.find((r) => r.subjectId === sub.id)!.total!.toFixed(2)))!;
      const band = gradeFor(total, bands);
      if (!band) continue;
      await tx.examOverallResult.create({
        data: {
          schoolId, examinationId: exam.id, academicYearId: exam.academicYearId, enrollmentId, studentId: mine[0].studentId, unitId, subjectCount: subjects.length, total,
          gradeLabel: band.label, gradeDescription: band.description, gradePoints: band.gradePoints, gradeRemark: band.remark, gradingVersionId: version.id, finalizedAt,
        },
      });
      recorded++;
    }
    return recorded;
  }

  /** Sends results under review or approved back to "calculated", with a reason. Finalized results never go back. */
  async sendBack(school: SchoolContext, scope: Scope, examId: string, subjectId: string, unitId: string, reason: string) {
    const schoolId = school.schoolId;
    await this.s.write(schoolId, async (tx) => {
      await this.batchExam(tx, schoolId, scope, examId, subjectId, unitId, 'oversee');
      const rows = await tx.examResult.findMany({ where: { schoolId, examinationId: examId, subjectId, unitId, status: { in: ['UNDER_REVIEW', 'APPROVED'] } }, select: { id: true } });
      if (rows.length === 0) throw conflict('NOTHING_TO_RETURN', 'No result is under review or approved');
      await tx.examResult.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: 'CALCULATED', reviewedByUserId: null, reviewedAt: null, approvedByUserId: null, approvedAt: null } });
      await this.s.record(tx, 'EXAM_RESULTS_REVIEWED', schoolId, school.userId, { examinationId: examId, subjectId, unitId, action: 'returned', results: rows.length, reason });
    });
    return this.batch(schoolId, scope, examId, subjectId, unitId);
  }

  /**
   * Changes one component of a finalized result. The reason, the original values and the resulting total and grade
   * are kept in an insert-only history, and the result is recalculated with the grading version it was finalized with.
   */
  async correct(school: SchoolContext, scope: Scope, resultId: string, input: { componentId: string; state: 'ENTERED' | 'ABSENT' | 'EXEMPT'; score?: string | null; reason: string }) {
    const schoolId = school.schoolId;
    const result = await this.s.write(schoolId, async (tx) => {
      const r = await tx.examResult.findFirst({ where: { id: resultId, schoolId } });
      if (!r) throw notFound('Result');
      const exam = (await this.s.loadExam(tx, schoolId, r.examinationId)) as ExamFacts & { name: string };
      if (!(await this.s.canOversee(tx, schoolId, scope, exam, r.unitId))) throw notFound('Result');
      if (r.status !== 'FINALIZED') throw conflict('RESULT_NOT_FINALIZED', 'Only a finalized result is corrected; change the scores directly before that');
      const components = await this.s.componentsFor(tx, schoolId, r.examinationId, r.subjectId);
      const component = components.find((c) => c.id === input.componentId);
      if (!component) throw invalid('componentId', 'That component does not apply to this result');
      if (input.state === 'ENTERED') {
        if (input.score === null || input.score === undefined) throw invalid('score', 'Enter the corrected score');
        if (new Prisma.Decimal(input.score).gt(component.maxScore)) throw invalid('score', `The score cannot be above ${component.maxScore.toFixed(2)}`);
      } else if (input.score !== null && input.score !== undefined) {
        throw invalid('score', `A score cannot be given with the state ${input.state}`);
      }
      const row = await tx.examScore.findFirst({ where: { schoolId, examinationId: r.examinationId, subjectId: r.subjectId, enrollmentId: r.enrollmentId, componentId: input.componentId } });
      if (!row) throw conflict('NO_SCORE', 'That component has no recorded score to correct');
      const newScore = input.state === 'ENTERED' ? new Prisma.Decimal(input.score!) : null;
      if (row.state === input.state && (row.score === null ? newScore === null : newScore !== null && row.score.eq(newScore))) throw conflict('NO_CHANGE', 'That is already the recorded value');
      const scores = (await this.scoresOf(tx, schoolId, r.examinationId, r.subjectId, [r.enrollmentId])).get(r.enrollmentId) ?? new Map<string, CalcScore>();
      scores.set(input.componentId, { state: input.state, score: newScore?.toFixed(2) ?? null });
      const calc = calculate(asComponents(components), scores, r.absentPolicy, await this.s.bandsOf(tx, schoolId, r.gradingVersionId!));
      if (!calc.complete) throw conflict('CORRECTION_INCOMPLETE', `That correction would leave the result incomplete: ${calc.reasons.join('; ')}`);
      // The overall result, if one was recorded, is read again with the grading version it was recorded with.
      const overall = await tx.examOverallResult.findFirst({ where: { schoolId, examinationId: r.examinationId, enrollmentId: r.enrollmentId } });
      let overallAfter: { total: string; band: NonNullable<ReturnType<typeof gradeFor>> } | null = null;
      if (overall) {
        const subjects = await this.s.subjectsForClass(tx, schoolId, r.examinationId, overall.unitId);
        const others = await tx.examResult.findMany({ where: { schoolId, examinationId: r.examinationId, enrollmentId: r.enrollmentId, subjectId: { in: subjects.map((x) => x.id) } } });
        const totals = subjects.map((sub) => (sub.id === r.subjectId ? calc.total! : others.find((o) => o.subjectId === sub.id)?.total?.toFixed(2)));
        if (totals.some((t) => t === undefined)) throw conflict('CORRECTION_INCOMPLETE', 'The overall result cannot be worked out because a subject result is missing');
        const total = overallTotal(totals as string[])!;
        const band = gradeFor(total, await this.s.bandsOf(tx, schoolId, overall.gradingVersionId));
        if (!band) throw conflict('CORRECTION_INCOMPLETE', 'The grading version of the overall result has no band for the corrected total');
        overallAfter = { total, band };
      }
      // The correction is written first: the database accepts the changes below only when it exists in this transaction.
      await tx.$executeRaw`
        INSERT INTO exam_result_corrections (id, school_id, result_id, component_id, component_name, previous_state, previous_score, new_state, new_score, previous_total, previous_grade, new_total, new_grade,
                                             previous_overall_total, previous_overall_grade, new_overall_total, new_overall_grade, overall_grading_version_id, reason, corrected_by_user_id)
        VALUES (gen_random_uuid(), ${schoolId}::uuid, ${r.id}::uuid, ${component.id}::uuid, ${component.name}, ${row.state}::exam_score_state, ${row.score?.toFixed(2) ?? null}::numeric,
                ${input.state}::exam_score_state, ${newScore?.toFixed(2) ?? null}::numeric, ${r.total!.toFixed(2)}::numeric, ${r.gradeLabel}, ${calc.total}::numeric, ${calc.grade!.label},
                ${overall?.total.toFixed(2) ?? null}::numeric, ${overall?.gradeLabel ?? null}, ${overallAfter?.total ?? null}::numeric, ${overallAfter?.band.label ?? null}, ${overall?.gradingVersionId ?? null}::uuid,
                ${input.reason}, ${school.userId}::uuid)`;
      await tx.examScore.update({ where: { id: row.id }, data: { state: input.state, score: newScore, updatedByUserId: school.userId } });
      await tx.examResult.update({
        where: { id: r.id },
        data: {
          total: calc.total, gradeLabel: calc.grade!.label, gradeDescription: calc.grade!.description, gradePoints: calc.grade!.points, gradeRemark: calc.grade!.remark,
          breakdown: calc.breakdown as unknown as Prisma.InputJsonValue, incompleteReasons: [], correctionCount: { increment: 1 }, lastCorrectedAt: new Date(), stale: false,
        },
      });
      if (overall && overallAfter) {
        await tx.examOverallResult.update({
          where: { id: overall.id },
          data: {
            total: overallAfter.total, gradeLabel: overallAfter.band.label, gradeDescription: overallAfter.band.description, gradePoints: overallAfter.band.gradePoints, gradeRemark: overallAfter.band.remark,
            correctionCount: { increment: 1 }, lastCorrectedAt: new Date(),
          },
        });
      }
      const names = await this.names(tx, schoolId, r.subjectId, r.unitId);
      await announce(tx, [{
        schoolId, type: 'exam.result_corrected', dedupeKey: `exam.corrected:${r.id}:${r.correctionCount + 1}`, actorUserId: school.userId, studentId: r.studentId, unitId: r.unitId, refs: { examinationId: r.examinationId, subjectId: r.subjectId },
        vars: { examination_name: exam.name, ...names },
      }]);
      await this.s.record(tx, 'EXAM_RESULT_CORRECTED', schoolId, school.userId, {
        resultId: r.id, examinationId: r.examinationId, subjectId: r.subjectId, componentId: component.id, previous: row.state === 'ENTERED' ? row.score!.toFixed(2) : row.state,
        next: input.state === 'ENTERED' ? Number(input.score).toFixed(2) : input.state, previousTotal: r.total!.toFixed(2), newTotal: calc.total, previousGrade: r.gradeLabel, newGrade: calc.grade!.label, reason: input.reason,
        ...(overall && overallAfter && { previousOverall: overall.total.toFixed(2), newOverall: overallAfter.total, previousOverallGrade: overall.gradeLabel, newOverallGrade: overallAfter.band.label, overallGradingVersionId: overall.gradingVersionId }),
      });
      return { unitId: r.unitId, subjectId: r.subjectId, examinationId: r.examinationId };
    });
    return this.batch(schoolId, scope, result.examinationId, result.subjectId, result.unitId);
  }

  /**
   * A student's results across enrolments, each in the class and year it belongs to. Teachers see only the
   * subjects and classes they teach; corrections are shown only to people who may correct.
   */
  async history(schoolId: string, scope: Scope, studentId: string, academicYearId?: string) {
    const student = await this.s.prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true } });
    if (!student) throw notFound('Student');
    const pairs = await this.s.limitedPairs(this.s.prisma, schoolId, scope);
    const all = await this.s.prisma.examResult.findMany({
      where: { schoolId, studentId, academicYearId },
      include: {
        examination: { select: { id: true, name: true, status: true, startsOn: true, gradingSystemId: true, academicYear: { select: { id: true, name: true } }, academicPeriod: { select: { id: true, name: true } } } },
        subject: { select: { id: true, name: true } }, unit: { select: { id: true, name: true } },
        corrections: scope.permissions.has(P.RESULTS_CORRECT) ? { orderBy: { correctedAt: 'asc' } } : false,
      },
      orderBy: [{ examination: { startsOn: 'desc' } }, { id: 'asc' }],
    });
    const rows = all.filter((r) => pairs === null || pairs.some((p) => p.subjectId === r.subjectId && p.unitIds.includes(r.unitId)));
    const userIds = [...new Set(rows.flatMap((r) => [r.reviewedByUserId, r.approvedByUserId, r.finalizedByUserId, ...(Array.isArray((r as { corrections?: unknown }).corrections) ? ((r as unknown as { corrections: { correctedByUserId: string }[] }).corrections.map((c) => c.correctedByUserId)) : [])]).filter(Boolean) as string[])];
    const users = userIds.length ? await this.s.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } }) : [];
    const who = (id: string | null) => users.find((u) => u.id === id)?.fullName ?? null;
    const items = rows.map((r) => {
      const corrections = (r as unknown as { corrections?: { componentName: string; previousState: string; previousScore: Prisma.Decimal | null; newState: string; newScore: Prisma.Decimal | null; previousTotal: Prisma.Decimal | null; previousGrade: string | null; newTotal: Prisma.Decimal | null; newGrade: string | null; reason: string; correctedByUserId: string; correctedAt: Date }[] }).corrections;
      return {
        id: r.id, examination: { id: r.examination.id, name: r.examination.name, startsOn: isoDate(r.examination.startsOn) }, academicYear: r.examination.academicYear, academicPeriod: r.examination.academicPeriod,
        unit: r.unit, subject: r.subject, status: r.status, stale: r.stale, total: r.total?.toFixed(2) ?? null, grade: r.gradeLabel, gradeDescription: r.gradeDescription, gradePoints: r.gradePoints?.toFixed(2) ?? null, remark: r.gradeRemark,
        components: r.breakdown as unknown as { name: string; maxScore: string; weight: string; state: string; score: string | null; treatment: string; contribution: string | null }[],
        reasons: r.incompleteReasons as string[],
        reviewedBy: who(r.reviewedByUserId), reviewedAt: r.reviewedAt?.toISOString() ?? null, approvedBy: who(r.approvedByUserId), approvedAt: r.approvedAt?.toISOString() ?? null,
        finalizedBy: who(r.finalizedByUserId), finalizedAt: r.finalizedAt?.toISOString() ?? null, correctionCount: r.correctionCount,
        corrections: (corrections ?? []).map((c) => ({
          component: c.componentName, previous: c.previousState === 'ENTERED' ? c.previousScore?.toFixed(2) : c.previousState, next: c.newState === 'ENTERED' ? c.newScore?.toFixed(2) : c.newState,
          previousTotal: c.previousTotal?.toFixed(2) ?? null, previousGrade: c.previousGrade, newTotal: c.newTotal?.toFixed(2) ?? null, newGrade: c.newGrade, reason: c.reason, correctedBy: who(c.correctedByUserId), correctedAt: c.correctedAt.toISOString(),
        })),
      };
    });
    // An overall result per examination and enrolment: the mean of subject totals, only when every subject of the class has a complete result.
    const recordedOverall = new Map((await this.s.prisma.examOverallResult.findMany({ where: { schoolId, studentId, academicYearId }, include: { gradingVersion: { select: { version: true } } } })).map((o) => [`${o.examinationId}:${o.enrollmentId}`, o]));
    const overall = [];
    const groups = new Map<string, typeof rows>();
    for (const r of all) groups.set(`${r.examinationId}:${r.enrollmentId}`, [...(groups.get(`${r.examinationId}:${r.enrollmentId}`) ?? []), r]);
    for (const group of groups.values()) {
      if (!group.some((g) => rows.includes(g))) continue;
      const first = group[0];
      const subjects = await this.s.subjectsForClass(this.s.prisma, schoolId, first.examinationId, first.unitId);
      const complete = subjects.length > 0 && subjects.every((sub) => group.some((g) => g.subjectId === sub.id && g.status !== 'INCOMPLETE' && g.total !== null));
      const needed = subjects.length - subjects.filter((sub) => group.some((g) => g.subjectId === sub.id && g.status !== 'INCOMPLETE')).length;
      const total = complete ? overallTotal(group.filter((g) => subjects.some((sub) => sub.id === g.subjectId)).map((g) => g.total!.toFixed(2))) : null;
      const included = group.filter((g) => subjects.some((sub) => sub.id === g.subjectId));
      const recorded = recordedOverall.get(`${first.examinationId}:${first.enrollmentId}`);
      // Which grading interpretation the overall grade is read with:
      //  RECORDED: kept when the last subject result was finalized; never changes with later grading changes.
      //  SUBJECT_RESULTS: finalized before overall results were recorded; read with the one version all its subject results recorded.
      //  UNKNOWN: finalized before overall results were recorded, with subject results graded by different versions: no grade is shown.
      //  CURRENT: not finalized yet; read with the grading system's latest version, as a recalculation would.
      let basis: 'RECORDED' | 'SUBJECT_RESULTS' | 'UNKNOWN' | 'CURRENT' = 'CURRENT';
      let shown: { total: string | null; grade: string | null; description: string | null; points: string | null; remark: string | null; version: number | null; status: (typeof ORDER)[number]; corrections: number } = { total, grade: null, description: null, points: null, remark: null, version: null, status: complete ? ORDER[Math.min(...group.map((g) => ORDER.indexOf(g.status)))] : 'INCOMPLETE', corrections: 0 };
      if (recorded) {
        basis = 'RECORDED';
        shown = { total: recorded.total.toFixed(2), grade: recorded.gradeLabel, description: recorded.gradeDescription, points: recorded.gradePoints?.toFixed(2) ?? null, remark: recorded.gradeRemark, version: recorded.gradingVersion.version, status: 'FINALIZED', corrections: recorded.correctionCount };
      } else if (total) {
        const allFinal = complete && included.every((g) => g.status === 'FINALIZED');
        const versions = [...new Set(included.map((g) => g.gradingVersionId))];
        let versionId: string | null = null;
        if (allFinal) {
          basis = versions.length === 1 && versions[0] ? 'SUBJECT_RESULTS' : 'UNKNOWN';
          versionId = basis === 'SUBJECT_RESULTS' ? versions[0] : null;
        } else if (first.examination.gradingSystemId) {
          versionId = (await this.s.latestVersion(this.s.prisma, schoolId, first.examination.gradingSystemId))?.id ?? null;
        }
        if (versionId) {
          const band = gradeFor(total, await this.s.bandsOf(this.s.prisma, schoolId, versionId));
          const v = await this.s.prisma.gradingVersion.findFirst({ where: { id: versionId, schoolId }, select: { version: true } });
          shown = { ...shown, grade: band?.label ?? null, description: band?.description ?? null, points: band?.gradePoints ?? null, remark: band?.remark ?? null, version: v?.version ?? null };
        }
        if (allFinal) shown.status = 'FINALIZED';
      }
      // Position among the classmates whose overall result is recorded for this examination; equal totals share a place.
      const position = recorded
        ? { rank: 1 + (await this.s.prisma.examOverallResult.count({ where: { schoolId, examinationId: first.examinationId, unitId: recorded.unitId, total: { gt: recorded.total } } })), of: await this.s.prisma.examOverallResult.count({ where: { schoolId, examinationId: first.examinationId, unitId: recorded.unitId } }) }
        : null;
      overall.push({
        position, examinationId: first.examinationId, examination: first.examination.name, academicYear: first.examination.academicYear.name, unit: first.unit.name,
        subjects: subjects.length, complete: complete || !!recorded, missingSubjects: complete || recorded ? 0 : needed, total: shown.total, grade: shown.grade, gradeDescription: shown.description, gradePoints: shown.points,
        remark: shown.remark, gradingVersion: shown.version, gradingBasis: basis, correctionCount: shown.corrections, status: shown.status,
      });
    }
    return { items, overall };
  }
}
