import { Injectable, NotFoundException } from '@nestjs/common';
import { AuthorizationService } from '../access/authorization.service.js';
import { ExamPermissions as P } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import { Prisma } from '../generated/prisma/client.js';
import type { AuditEventType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { nameKeyOf } from '../registrations/registration-catalogue.js';
import { SchoolConfigService } from '../school-config/config-support.js';
import type { CalcBand } from './exam-calculation.js';
import { schoolDate } from '../school-config/business-date.js';

export const EXAM_EVENT_TYPES = [
  'EXAM_CONFIGURATION_CHANGED', 'GRADING_CONFIGURATION_CHANGED', 'EXAM_SCORES_ENTERED', 'EXAM_RESULTS_CALCULATED', 'EXAM_RESULTS_REVIEWED',
  'EXAM_RESULTS_APPROVED', 'EXAM_RESULTS_FINALIZED', 'EXAM_RESULT_CORRECTED', 'EXAM_EXPORTED',
] as const satisfies readonly AuditEventType[];

type Client = Prisma.TransactionClient | PrismaService;

export interface Scope {
  all: boolean;
  userId: string;
  permissions: Set<string>;
}

/** A pair a teacher may work with: a subject, across a unit and the classes under it. */
export interface ScopePair {
  subjectId: string;
  unitIds: string[];
}

export interface ExamFacts {
  id: string;
  academicYearId: string;
  academicPeriodId: string | null;
  status: 'DRAFT' | 'ACTIVE' | 'CLOSED';
  startsOn: Date;
  endsOn: Date;
  absentPolicy: 'ZERO' | 'EXCLUDE' | 'INCOMPLETE';
  gradingSystemId: string | null;
}

/** Examination writes use the school's configuration lock, so a school's grading work takes turns. */
@Injectable()
export class ExamSupport {
  constructor(
    readonly prisma: PrismaService,
    readonly config: SchoolConfigService,
    readonly authorization: AuthorizationService,
  ) {}

  write<T>(schoolId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.config.write(schoolId, work);
  }

  record(tx: Prisma.TransactionClient, type: (typeof EXAM_EVENT_TYPES)[number], schoolId: string, actorUserId: string, metadata: Record<string, Prisma.InputJsonValue | null>) {
    return this.config.record(tx, type, schoolId, actorUserId, metadata);
  }

  nameKey(name: string) {
    return nameKeyOf(name);
  }

  async scopeOf(school: SchoolContext): Promise<Scope> {
    const permissions = (await this.authorization.getSchoolPermissions(school)) as Set<string>;
    return { all: permissions.has(P.SCOPE_ALL), userId: school.userId, permissions };
  }

  /** The date examinations are read against: the end of the window, or today while it is still running. */
  async referenceDate(client: Client, schoolId: string, exam: Pick<ExamFacts, 'endsOn'>) {
    const now = await schoolDate(client, schoolId);
    return exam.endsOn < now ? exam.endsOn : now;
  }

  /** A unit, the units above it, and the units below it. */
  async relatedUnits(client: Client, schoolId: string, unitId: string) {
    const rows = await client.$queryRaw<{ id: string; direction: string }[]>`
      WITH RECURSIVE up(id) AS (
        SELECT ${unitId}::uuid UNION SELECT l.parent_id FROM structure_unit_links l JOIN up ON l.child_id = up.id WHERE l.school_id = ${schoolId}::uuid
      ), down(id) AS (
        SELECT ${unitId}::uuid UNION SELECT l.child_id FROM structure_unit_links l JOIN down ON l.parent_id = down.id WHERE l.school_id = ${schoolId}::uuid
      )
      SELECT id, 'up' AS direction FROM up UNION ALL SELECT id, 'down' FROM down`;
    return { up: rows.filter((r) => r.direction === 'up').map((r) => r.id), down: rows.filter((r) => r.direction === 'down').map((r) => r.id) };
  }

  /** The units an examination covers: its units and everything under them. */
  async coveredUnits(client: Client, schoolId: string, examinationId: string) {
    const rows = await client.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE covered(id) AS (
        SELECT eu.unit_id FROM examination_units eu WHERE eu.examination_id = ${examinationId}::uuid
        UNION SELECT l.child_id FROM structure_unit_links l JOIN covered c ON l.parent_id = c.id WHERE l.school_id = ${schoolId}::uuid
      ) SELECT id FROM covered`;
    return new Set(rows.map((r) => r.id));
  }

  /**
   * Enrolments eligible for an examination: in its year, overlapping its dates, and in a covered class on the
   * reference date. A class change made after that date is looked through using the placement history.
   */
  async eligible(client: Client, schoolId: string, exam: ExamFacts) {
    const ref = await this.referenceDate(client, schoolId, exam);
    const rows = await client.$queryRaw<{ enrollment_id: string; student_id: string; unit_id: string }[]>`
      SELECT e.id AS enrollment_id, e.student_id,
        COALESCE(
          (SELECT t.from_unit_id FROM enrollment_transitions t
            WHERE t.school_id = e.school_id AND t.from_enrollment_id = e.id AND t.kind = 'PLACEMENT_CHANGED' AND t.effective_on > ${ref}::date
            ORDER BY t.performed_at ASC, t.id ASC LIMIT 1),
          e.unit_id) AS unit_id
      FROM enrollments e
      WHERE e.school_id = ${schoolId}::uuid AND e.academic_year_id = ${exam.academicYearId}::uuid
        AND e.enrolled_on <= ${exam.endsOn}::date AND (e.ended_on IS NULL OR e.ended_on >= ${exam.startsOn}::date)`;
    const covered = await this.coveredUnits(client, schoolId, exam.id);
    return rows.filter((r) => covered.has(r.unit_id)).map((r) => ({ enrollmentId: r.enrollment_id, studentId: r.student_id, unitId: r.unit_id }));
  }

  /** Subjects offered to a class, directly or through the units above it, narrowed to the examination's own list. */
  async subjectsForClass(client: Client, schoolId: string, examinationId: string, unitId: string) {
    const { up } = await this.relatedUnits(client, schoolId, unitId);
    const rows = await client.$queryRaw<{ id: string; name: string }[]>`
      SELECT DISTINCT s.id, s.name FROM subject_offerings o JOIN subjects s ON s.school_id = o.school_id AND s.id = o.subject_id
      WHERE o.school_id = ${schoolId}::uuid AND o.unit_id = ANY(${up}::uuid[])
        AND (NOT EXISTS (SELECT 1 FROM examination_subjects x WHERE x.examination_id = ${examinationId}::uuid)
             OR s.id IN (SELECT x.subject_id FROM examination_subjects x WHERE x.examination_id = ${examinationId}::uuid))
      ORDER BY s.name`;
    return rows;
  }

  /** The components that apply to a subject: those with no subject list, and those naming it. */
  async componentsFor(client: Client, schoolId: string, examinationId: string, subjectId: string) {
    const rows = await client.examComponent.findMany({
      where: { schoolId, examinationId, OR: [{ subjects: { none: {} } }, { subjects: { some: { subjectId } } }] },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return rows;
  }

  async loadExam(client: Client, schoolId: string, id: string): Promise<ExamFacts & { name: string }> {
    const exam = await client.examination.findFirst({ where: { id, schoolId } });
    if (!exam) throw new NotFoundException('Examination not found');
    return exam as unknown as ExamFacts & { name: string };
  }

  /**
   * Whether the person may work with a subject in a class for this examination. Everyone with the all-scope
   * permission may; others need a teaching assignment, in force on the reference date, naming an offering of the
   * subject at the class or a unit above it. A staff designation alone grants nothing.
   */
  async canWork(client: Client, schoolId: string, scope: Scope, exam: ExamFacts, unitId: string, subjectId: string) {
    if (scope.all) return true;
    const { up } = await this.relatedUnits(client, schoolId, unitId);
    const on = await this.referenceDate(client, schoolId, exam);
    const found = await client.teachingAssignment.findFirst({
      where: {
        schoolId, academicYearId: exam.academicYearId, unitId: { in: up }, startedOn: { lte: on }, OR: [{ endedOn: null }, { endedOn: { gte: on } }],
        staff: { userId: scope.userId, status: 'ACTIVE' }, offering: { subjectId },
      },
      select: { id: true },
    });
    return found !== null;
  }

  /**
   * Whether the person is the class teacher of this class (or of a unit above it) for the examination's year: a teaching
   * assignment with no subject. A class teacher approves and finalizes the results of their own class, in every subject.
   */
  async canOversee(client: Client, schoolId: string, scope: Scope, exam: ExamFacts, unitId: string) {
    if (scope.all) return true;
    const { up } = await this.relatedUnits(client, schoolId, unitId);
    const on = await this.referenceDate(client, schoolId, exam);
    const found = await client.teachingAssignment.findFirst({
      where: {
        schoolId, academicYearId: exam.academicYearId, unitId: { in: up }, startedOn: { lte: on }, OR: [{ endedOn: null }, { endedOn: { gte: on } }],
        staff: { userId: scope.userId, status: 'ACTIVE' }, offeringId: null,
      },
      select: { id: true },
    });
    return found !== null;
  }

  /** Whether the person may see a subject's sheet and results: its subject teacher, or the teacher of the class. */
  async canSee(client: Client, schoolId: string, scope: Scope, exam: ExamFacts, unitId: string, subjectId: string) {
    return (await this.canWork(client, schoolId, scope, exam, unitId, subjectId)) || (await this.canOversee(client, schoolId, scope, exam, unitId));
  }

  /** The (subject, units) pairs a person without the all-scope permission is limited to in lists, or null for everything. */
  async limitedPairs(client: Client, schoolId: string, scope: Scope): Promise<ScopePair[] | null> {
    if (scope.all) return null;
    const day = await schoolDate(client, schoolId);
    const rows = await client.teachingAssignment.findMany({
      where: { schoolId, offeringId: { not: null }, OR: [{ endedOn: null }, { endedOn: { gte: day } }], staff: { userId: scope.userId, status: 'ACTIVE' } },
      select: { unitId: true, offering: { select: { subjectId: true } } },
    });
    const pairs: ScopePair[] = [];
    for (const r of rows) {
      const { down } = await this.relatedUnits(client, schoolId, r.unitId);
      pairs.push({ subjectId: r.offering!.subjectId, unitIds: down });
    }
    // A class teacher also sees every subject taught in their class.
    const classes = await client.teachingAssignment.findMany({
      where: { schoolId, offeringId: null, OR: [{ endedOn: null }, { endedOn: { gte: day } }], staff: { userId: scope.userId, status: 'ACTIVE' } },
      select: { unitId: true },
    });
    for (const c of classes) {
      const { down } = await this.relatedUnits(client, schoolId, c.unitId);
      const offered = await client.subjectOffering.findMany({ where: { schoolId, unitId: { in: down } }, select: { subjectId: true }, distinct: ['subjectId'] });
      for (const o of offered) pairs.push({ subjectId: o.subjectId, unitIds: down });
    }
    return pairs;
  }

  /** SQL restricting `r.subject_id` and `r.unit_id` to a person's pairs (a column alias is passed for each table). */
  pairFilter(pairs: ScopePair[] | null, subjectColumn: Prisma.Sql, unitColumn: Prisma.Sql) {
    if (pairs === null) return Prisma.sql`true`;
    if (pairs.length === 0) return Prisma.sql`false`;
    return Prisma.sql`(${Prisma.join(
      pairs.map((p) => Prisma.sql`(${subjectColumn} = ${p.subjectId}::uuid AND ${unitColumn} = ANY(${p.unitIds}::uuid[]))`),
      ' OR ',
    )})`;
  }

  /** The bands of a grading version, as the calculation reads them. */
  async bandsOf(client: Client, schoolId: string, versionId: string): Promise<CalcBand[]> {
    const rows = await client.gradeBand.findMany({ where: { schoolId, versionId }, orderBy: { minScore: 'asc' } });
    return rows.map((b) => ({ label: b.label, description: b.description, minScore: b.minScore.toFixed(2), gradePoints: b.gradePoints?.toFixed(2) ?? null, remark: b.remark }));
  }

  /** The newest version of a grading system. */
  latestVersion(client: Client, schoolId: string, gradingSystemId: string) {
    return client.gradingVersion.findFirst({ where: { schoolId, gradingSystemId }, orderBy: { version: 'desc' } });
  }
}
