import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';

import { csvCell } from '../staff/staff-support.js';
import type { ReportQuery, ResultQuery } from './exam-schemas.js';
import { ExamScoresService } from './exam-scores.service.js';
import { ExamSupport, type Scope } from './exam-support.js';

const EXPORT_LIMIT = 10_000;

@Injectable()
export class ExamReportsService {
  constructor(
    private readonly s: ExamSupport,
    private readonly scores: ExamScoresService,
  ) {}

  private async where(schoolId: string, scope: Scope, q: ReportQuery) {
    const pairs = await this.s.limitedPairs(this.s.prisma, schoolId, scope);
    const parts = [Prisma.sql`r.school_id = ${schoolId}::uuid`];
    if (q.examinationId) parts.push(Prisma.sql`r.examination_id = ${q.examinationId}::uuid`);
    if (q.academicYearId) parts.push(Prisma.sql`r.academic_year_id = ${q.academicYearId}::uuid`);
    if (q.academicPeriodId) parts.push(Prisma.sql`x.academic_period_id = ${q.academicPeriodId}::uuid`);
    if (q.unitId) parts.push(Prisma.sql`r.unit_id = ${q.unitId}::uuid`);
    if (q.subjectId) parts.push(Prisma.sql`r.subject_id = ${q.subjectId}::uuid`);
    if (q.status) parts.push(Prisma.sql`r.status = ${q.status}::exam_result_status`);
    parts.push(this.s.pairFilter(pairs, Prisma.sql`r.subject_id`, Prisma.sql`r.unit_id`));
    return Prisma.join(parts, ' AND ');
  }

  /** Individual results, each with its status so drafts, incomplete, approved and finalized are never mixed up. */
  async results(schoolId: string, scope: Scope, q: ResultQuery) {
    const cond = await this.where(schoolId, scope, q);
    const [rows, total] = await Promise.all([
      this.s.prisma.$queryRaw<ResultRow[]>`${this.resultSelect(cond)} ORDER BY x.starts_on DESC, x.name, u.name, sj.name, pe.last_name, pe.first_name LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
      this.s.prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM exam_results r JOIN examinations x ON x.school_id = r.school_id AND x.id = r.examination_id WHERE ${cond}`,
    ]);
    return { items: rows.map(shapeRow), total: Number(total[0].n), page: q.page, pageSize: q.pageSize };
  }

  private resultSelect(cond: Prisma.Sql) {
    return Prisma.sql`
      SELECT r.id, r.status::text AS status, r.stale, r.total, r.grade_label, r.student_id, pe.first_name, pe.other_names, pe.last_name, st.admission_number,
             x.name AS examination, x.id AS examination_id, y.name AS year_name, ap.name AS period_name, u.name AS unit_name, sj.name AS subject_name, r.correction_count
      FROM exam_results r
      JOIN examinations x ON x.school_id = r.school_id AND x.id = r.examination_id
      JOIN academic_years y ON y.school_id = x.school_id AND y.id = x.academic_year_id
      LEFT JOIN academic_periods ap ON ap.school_id = x.school_id AND ap.id = x.academic_period_id
      JOIN structure_units u ON u.school_id = r.school_id AND u.id = r.unit_id
      JOIN subjects sj ON sj.school_id = r.school_id AND sj.id = r.subject_id
      JOIN students st ON st.school_id = r.school_id AND st.id = r.student_id
      JOIN people pe ON pe.school_id = st.school_id AND pe.id = st.person_id
      WHERE ${cond}`;
  }

  /** Class performance by examination, class and subject, and grade distributions per subject. */
  async summary(schoolId: string, scope: Scope, q: ReportQuery) {
    const cond = await this.where(schoolId, scope, q);
    const FROM = Prisma.sql`FROM exam_results r JOIN examinations x ON x.school_id = r.school_id AND x.id = r.examination_id
      JOIN structure_units u ON u.school_id = r.school_id AND u.id = r.unit_id JOIN subjects sj ON sj.school_id = r.school_id AND sj.id = r.subject_id`;
    const [rows, grades] = await Promise.all([
      this.s.prisma.$queryRaw<SummaryRow[]>`
        SELECT x.id AS examination_id, x.name AS examination, u.id AS unit_id, u.name AS unit, sj.id AS subject_id, sj.name AS subject,
               COUNT(*) AS results, COUNT(*) FILTER (WHERE r.status = 'INCOMPLETE') AS incomplete, COUNT(*) FILTER (WHERE r.status = 'CALCULATED') AS calculated,
               COUNT(*) FILTER (WHERE r.status = 'UNDER_REVIEW') AS under_review, COUNT(*) FILTER (WHERE r.status = 'APPROVED') AS approved, COUNT(*) FILTER (WHERE r.status = 'FINALIZED') AS finalized,
               ROUND(AVG(r.total), 2) AS average, MAX(r.total) AS highest, MIN(r.total) AS lowest
        ${FROM} WHERE ${cond} GROUP BY x.id, x.name, u.id, u.name, sj.id, sj.name ORDER BY x.name, u.name, sj.name`,
      this.s.prisma.$queryRaw<{ examination_id: string; subject_id: string; subject: string; grade_label: string; n: bigint }[]>`
        SELECT x.id AS examination_id, sj.id AS subject_id, sj.name AS subject, r.grade_label, COUNT(*) AS n
        ${FROM} WHERE ${cond} AND r.grade_label IS NOT NULL GROUP BY x.id, sj.id, sj.name, r.grade_label ORDER BY sj.name, MAX(r.total) DESC`,
    ]);
    return {
      rows: rows.map((r) => ({
        examinationId: r.examination_id, examination: r.examination, unitId: r.unit_id, unit: r.unit, subjectId: r.subject_id, subject: r.subject,
        results: Number(r.results), incomplete: Number(r.incomplete), calculated: Number(r.calculated), underReview: Number(r.under_review), approved: Number(r.approved), finalized: Number(r.finalized),
        average: r.average === null ? null : Number(r.average).toFixed(2), highest: r.highest === null ? null : Number(r.highest).toFixed(2), lowest: r.lowest === null ? null : Number(r.lowest).toFixed(2),
      })),
      distribution: grades.map((g) => ({ examinationId: g.examination_id, subjectId: g.subject_id, subject: g.subject, grade: g.grade_label, count: Number(g.n) })),
    };
  }

  /** Where scores are missing: expected against recorded for every sheet of the examinations in view. */
  async missing(schoolId: string, scope: Scope, q: ReportQuery) {
    const exams = await this.s.prisma.examination.findMany({
      where: { schoolId, status: { in: ['ACTIVE', 'CLOSED'] }, id: q.examinationId, academicYearId: q.academicYearId, academicPeriodId: q.academicPeriodId },
      select: { id: true, name: true, status: true }, orderBy: { startsOn: 'desc' }, take: 25,
    });
    const items = [];
    for (const exam of exams) {
      for (const sheet of (await this.scores.sheets(schoolId, scope, exam.id)).items) {
        if (q.unitId && sheet.unit.id !== q.unitId) continue;
        if (q.subjectId && sheet.subject.id !== q.subjectId) continue;
        if (sheet.notEntered > 0 || (sheet.results.INCOMPLETE ?? 0) > 0) items.push({ examination: exam.name, examinationId: exam.id, examStatus: exam.status, ...sheet });
      }
    }
    return { items };
  }

  /** CSV of results or of the class summary, audited. Cells that could run as formulas are neutralised. */
  async exportCsv(schoolId: string, actorUserId: string, scope: Scope, q: ReportQuery & { kind: 'results' | 'summary' }) {
    let header: string[];
    let lines: string[];
    if (q.kind === 'summary') {
      const s = await this.summary(schoolId, scope, q);
      header = ['Examination', 'Class', 'Subject', 'Results', 'Incomplete', 'Calculated', 'Under review', 'Approved', 'Finalized', 'Average', 'Highest', 'Lowest'];
      lines = s.rows.slice(0, EXPORT_LIMIT).map((r) => [r.examination, r.unit, r.subject, r.results, r.incomplete, r.calculated, r.underReview, r.approved, r.finalized, r.average, r.highest, r.lowest].map(csvCell).join(','));
    } else {
      const cond = await this.where(schoolId, scope, q);
      const rows = await this.s.prisma.$queryRaw<ResultRow[]>`${this.resultSelect(cond)} ORDER BY x.starts_on DESC, x.name, u.name, sj.name, pe.last_name, pe.first_name LIMIT ${EXPORT_LIMIT}`;
      header = ['Examination', 'Academic year', 'Period', 'Class', 'Subject', 'Admission number', 'Student', 'Total', 'Grade', 'Status', 'Corrections'];
      lines = rows.map(shapeRow).map((r) => [r.examination, r.academicYear, r.academicPeriod, r.unit, r.subject, r.admissionNumber, r.name, r.total, r.grade, r.status + (r.stale ? ' (out of date)' : ''), r.correctionCount].map(csvCell).join(','));
    }
    await this.s.write(schoolId, (tx) =>
      this.s.record(tx, 'EXAM_EXPORTED', schoolId, actorUserId, {
        kind: q.kind, rows: lines.length,
        filters: JSON.parse(JSON.stringify({ examinationId: q.examinationId, academicYearId: q.academicYearId, academicPeriodId: q.academicPeriodId, unitId: q.unitId, subjectId: q.subjectId, status: q.status })) as Prisma.InputJsonObject,
      }),
    );
    return '\uFEFF' + [header.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n';
  }
}

interface ResultRow {
  id: string; status: string; stale: boolean; total: Prisma.Decimal | null; grade_label: string | null; student_id: string; first_name: string; other_names: string | null; last_name: string; admission_number: string | null;
  examination: string; examination_id: string; year_name: string; period_name: string | null; unit_name: string; subject_name: string; correction_count: number;
}
interface SummaryRow {
  examination_id: string; examination: string; unit_id: string; unit: string; subject_id: string; subject: string; results: bigint; incomplete: bigint; calculated: bigint; under_review: bigint; approved: bigint; finalized: bigint;
  average: Prisma.Decimal | null; highest: Prisma.Decimal | null; lowest: Prisma.Decimal | null;
}

const shapeRow = (r: ResultRow) => ({
  id: r.id, status: r.status, stale: r.stale, total: r.total === null ? null : Number(r.total).toFixed(2), grade: r.grade_label, studentId: r.student_id,
  name: [r.first_name, r.other_names, r.last_name].filter(Boolean).join(' '), admissionNumber: r.admission_number, examination: r.examination, examinationId: r.examination_id,
  academicYear: r.year_name, academicPeriod: r.period_name, unit: r.unit_name, subject: r.subject_name, correctionCount: r.correction_count,
});
