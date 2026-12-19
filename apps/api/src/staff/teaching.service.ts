import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { assertFresh, conflict, FROZEN_YEAR_STATUSES, invalid, isoDate, notFound, toDate } from '../school-config/config-support.js';
import type { AssignmentInput } from './staff-schemas.js';
import { fullName, StaffSupport, uniqueViolation } from './staff-support.js';
import { schoolDate } from '../school-config/business-date.js';

const rowSelect = {
  id: true, staffId: true, academicYearId: true, unitId: true, offeringId: true, startedOn: true, endedOn: true, note: true, updatedAt: true,
  staff: { select: { firstName: true, otherNames: true, lastName: true, staffType: true, status: true } },
  academicYear: { select: { name: true, status: true } },
  unit: { select: { name: true, kind: { select: { name: true } } } },
  offering: { select: { requirement: true, subject: { select: { id: true, name: true, code: true } } } },
} satisfies Prisma.TeachingAssignmentSelect;
type Row = Prisma.TeachingAssignmentGetPayload<{ select: typeof rowSelect }>;

const present = (r: Row) => ({
  id: r.id,
  staffId: r.staffId,
  staffName: fullName(r.staff),
  academicYearId: r.academicYearId,
  academicYear: r.academicYear.name,
  yearStatus: r.academicYear.status,
  unitId: r.unitId,
  unitName: r.unit.name,
  kindName: r.unit.kind.name,
  offeringId: r.offeringId,
  subject: r.offering ? { id: r.offering.subject.id, name: r.offering.subject.name, code: r.offering.subject.code } : null,
  requirement: r.offering?.requirement ?? null,
  /** `unit` when the person is responsible for the whole class or group, `subject` for a subject offering. */
  kind: r.offeringId ? ('subject' as const) : ('unit' as const),
  startedOn: isoDate(r.startedOn),
  endedOn: r.endedOn ? isoDate(r.endedOn) : null,
  open: r.endedOn === null,
  note: r.note,
  updatedAt: r.updatedAt,
});
export type AssignmentView = ReturnType<typeof present>;

/**
 * Teaching assignments tie a member of teaching staff to a unit (a class
 * teacher) or to a subject offering, within an academic year. They use the
 * units and offerings configured in the school's structure; nothing is
 * duplicated. Several teachers may hold one offering and one teacher many.
 * Assignments are ended, never deleted, so each year's teaching stays on record.
 * The database refuses an offering paired with another school's or another
 * unit; this service checks the academic year, since a year-scoped unit
 * belongs to exactly one.
 */
@Injectable()
export class TeachingService {
  constructor(private readonly s: StaffSupport) {}

  async list(schoolId: string, q: { academicYearId?: string; staffId?: string; unitId?: string; offeringId?: string; subjectId?: string; state: 'open' | 'ended' | 'all' }) {
    const rows = await this.s.prisma.teachingAssignment.findMany({
      where: {
        schoolId,
        ...(q.academicYearId && { academicYearId: q.academicYearId }),
        ...(q.staffId && { staffId: q.staffId }),
        ...(q.unitId && { unitId: q.unitId }),
        ...(q.offeringId && { offeringId: q.offeringId }),
        ...(q.subjectId && { offering: { subjectId: q.subjectId } }),
        ...(q.state === 'open' && { endedOn: null }),
        ...(q.state === 'ended' && { endedOn: { not: null } }),
      },
      select: rowSelect,
      orderBy: [{ startedOn: 'desc' }, { id: 'desc' }],
      take: 1000,
    });
    return rows.map(present);
  }

  async create(schoolId: string, actorUserId: string, input: AssignmentInput) {
    const ids = await this.s.write(schoolId, async (tx) => {
      const staff = await tx.staff.findFirst({ where: { id: input.staffId, schoolId } });
      if (!staff) throw invalid('staffId', 'Choose a member of staff of this school');
      if (staff.staffType !== 'TEACHING') throw conflict('STAFF_NOT_TEACHING', `${fullName(staff)} is not teaching staff`);
      if (staff.status !== 'ACTIVE') throw conflict('STAFF_NOT_ACTIVE', `${fullName(staff)} is not active`);
      const year = await tx.academicYear.findFirst({ where: { id: input.academicYearId, schoolId } });
      if (!year) throw invalid('academicYearId', 'Choose an academic year of this school');
      if ((FROZEN_YEAR_STATUSES as readonly string[]).includes(year.status)) {
        throw conflict('ACADEMIC_YEAR_LOCKED', `${year.name} is ${year.status.toLowerCase()}; its teaching is history and cannot be changed`);
      }

      const unitIds = [...new Set(input.unitIds)];
      const offeringIds = [...new Set(input.offeringIds)];
      const [units, offerings] = await Promise.all([
        tx.structureUnit.findMany({ where: { schoolId, id: { in: unitIds } }, select: { id: true, name: true, status: true, academicYearId: true } }),
        tx.subjectOffering.findMany({
          where: { schoolId, id: { in: offeringIds } },
          select: { id: true, unitId: true, subject: { select: { name: true, status: true } }, unit: { select: { name: true, status: true, academicYearId: true } } },
        }),
      ]);
      if (units.length !== unitIds.length) throw invalid('unitIds', 'Choose classes of this school');
      if (offerings.length !== offeringIds.length) throw invalid('offeringIds', 'Choose subject offerings of this school');
      for (const unit of units) {
        if (unit.academicYearId && unit.academicYearId !== year.id) throw invalid('unitIds', `${unit.name} belongs to another academic year`);
        if (unit.status !== 'ACTIVE') throw invalid('unitIds', `${unit.name} is archived`);
      }
      for (const offering of offerings) {
        const where = `${offering.subject.name} in ${offering.unit.name}`;
        if (offering.unit.academicYearId && offering.unit.academicYearId !== year.id) throw invalid('offeringIds', `${where} belongs to another academic year`);
        if (offering.unit.status !== 'ACTIVE') throw invalid('offeringIds', `${offering.unit.name} is archived`);
        if (offering.subject.status !== 'ACTIVE') throw invalid('offeringIds', `${offering.subject.name} is inactive`);
      }

      const startedOn = input.startedOn ? toDate(input.startedOn) : await schoolDate(tx, schoolId);
      const targets = [
        ...units.map((u) => ({ unitId: u.id, offeringId: null as string | null, label: `class teacher of ${u.name}` })),
        ...offerings.map((o) => ({ unitId: o.unitId, offeringId: o.id as string | null, label: `${o.subject.name} in ${o.unit.name}` })),
      ];
      const created: string[] = [];
      for (const target of targets) {
        const exists = await tx.teachingAssignment.findFirst({ where: { schoolId, staffId: staff.id, academicYearId: year.id, unitId: target.unitId, offeringId: target.offeringId, endedOn: null } });
        if (exists) throw conflict('ASSIGNMENT_EXISTS', `${fullName(staff)} already holds ${target.label} in ${year.name}`);
        const row = await tx.teachingAssignment.create({
          data: { schoolId, staffId: staff.id, academicYearId: year.id, unitId: target.unitId, offeringId: target.offeringId, startedOn, note: input.note ?? null, createdByUserId: actorUserId },
        });
        created.push(row.id);
        await this.s.record(tx, 'TEACHING_ASSIGNMENT_CHANGED', schoolId, actorUserId, {
          action: 'assigned', assignmentId: row.id, staffId: staff.id, name: fullName(staff), academicYear: year.name, target: target.label,
          unitId: target.unitId, offeringId: target.offeringId,
        });
      }
      return created;
    }).catch((error) => {
      throw uniqueViolation(error, 'ASSIGNMENT_EXISTS', 'That assignment already exists');
    });
    return this.byIds(schoolId, ids);
  }

  private async byIds(schoolId: string, ids: string[]) {
    const rows = await this.s.prisma.teachingAssignment.findMany({ where: { schoolId, id: { in: ids } }, select: rowSelect, orderBy: { id: 'asc' } });
    return rows.map(present);
  }

  async update(schoolId: string, actorUserId: string, id: string, input: { startedOn?: string; note?: string | null; expectedUpdatedAt?: string }) {
    await this.s.write(schoolId, async (tx) => {
      const before = await tx.teachingAssignment.findFirst({ where: { id, schoolId }, include: { academicYear: { select: { status: true, name: true } }, staff: true } });
      if (!before) throw notFound('Assignment');
      assertFresh(before.updatedAt, input.expectedUpdatedAt);
      if (before.endedOn) throw conflict('ASSIGNMENT_ENDED', 'This assignment has ended. Create a new one instead.');
      if ((FROZEN_YEAR_STATUSES as readonly string[]).includes(before.academicYear.status)) {
        throw conflict('ACADEMIC_YEAR_LOCKED', `${before.academicYear.name} is ${before.academicYear.status.toLowerCase()}; its teaching cannot be changed`);
      }
      const data: Prisma.TeachingAssignmentUncheckedUpdateInput = {};
      const changes: Record<string, { from: string | null; to: string | null }> = {};
      if (input.startedOn && input.startedOn !== isoDate(before.startedOn)) {
        data.startedOn = toDate(input.startedOn);
        changes.startedOn = { from: isoDate(before.startedOn), to: input.startedOn };
      }
      if ('note' in input && (input.note ?? null) !== before.note) {
        data.note = input.note ?? null;
        changes.note = { from: before.note, to: input.note ?? null };
      }
      if (Object.keys(changes).length === 0) return;
      await tx.teachingAssignment.update({ where: { id }, data });
      await this.s.record(tx, 'TEACHING_ASSIGNMENT_CHANGED', schoolId, actorUserId, { action: 'updated', assignmentId: id, staffId: before.staffId, name: fullName(before.staff), changes });
    });
    return (await this.byIds(schoolId, [id]))[0];
  }

  async end(schoolId: string, actorUserId: string, id: string, input: { endedOn?: string; expectedUpdatedAt?: string }) {
    await this.s.write(schoolId, async (tx) => {
      const row = await tx.teachingAssignment.findFirst({ where: { id, schoolId }, include: { staff: true, academicYear: { select: { name: true } } } });
      if (!row) throw notFound('Assignment');
      assertFresh(row.updatedAt, input.expectedUpdatedAt);
      if (row.endedOn) throw conflict('ASSIGNMENT_ENDED', 'This assignment has already ended');
      const today = await schoolDate(tx, schoolId);
      const endedOn = input.endedOn ? toDate(input.endedOn) : today < row.startedOn ? row.startedOn : today;
      if (endedOn < row.startedOn) throw invalid('endedOn', 'It cannot end before it started');
      await tx.teachingAssignment.update({ where: { id }, data: { endedOn, endedByUserId: actorUserId } });
      await this.s.record(tx, 'TEACHING_ASSIGNMENT_CHANGED', schoolId, actorUserId, {
        action: 'ended', assignmentId: id, staffId: row.staffId, name: fullName(row.staff), academicYear: row.academicYear.name, endedOn: isoDate(endedOn),
      });
    });
    return (await this.byIds(schoolId, [id]))[0];
  }

  /**
   * Who teaches what in one academic year, from both directions: by class or
   * unit (class teachers and each subject offering's teachers) and by subject.
   * Previous years can be reviewed by choosing them; `state=all` includes ended assignments.
   */
  async view(schoolId: string, academicYearId: string, state: 'open' | 'ended' | 'all') {
    const year = await this.s.prisma.academicYear.findFirst({ where: { id: academicYearId, schoolId }, select: { id: true, name: true, status: true } });
    if (!year) throw notFound('Academic year');
    const [units, assignments] = await Promise.all([
      this.s.prisma.structureUnit.findMany({
        where: { schoolId, OR: [{ academicYearId }, { academicYearId: null }] },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: {
          id: true, name: true, status: true, kind: { select: { name: true, rank: true, yearScoped: true } },
          offerings: { select: { id: true, requirement: true, subject: { select: { id: true, name: true, code: true } } } },
        },
      }),
      this.list(schoolId, { academicYearId, state }),
    ]);
    const teachersOf = (match: (a: AssignmentView) => boolean) =>
      assignments.filter(match).map((a) => ({ assignmentId: a.id, staffId: a.staffId, name: a.staffName, open: a.open, startedOn: a.startedOn, endedOn: a.endedOn }));
    const byUnit = units
      .map((u) => ({
        unitId: u.id, name: u.name, kind: u.kind.name, rank: u.kind.rank, yearScoped: u.kind.yearScoped, status: u.status,
        classTeachers: teachersOf((a) => a.unitId === u.id && a.offeringId === null),
        offerings: u.offerings
          .map((o) => ({ offeringId: o.id, subject: o.subject, requirement: o.requirement, teachers: teachersOf((a) => a.offeringId === o.id) }))
          .sort((a, b) => a.subject.name.localeCompare(b.subject.name)),
      }))
      // Keep units that are used this year, or have something to teach.
      .filter((u) => u.yearScoped || u.offerings.length > 0 || u.classTeachers.length > 0);
    const subjects = new Map<string, { subjectId: string; name: string; code: string | null; offerings: { offeringId: string; unitId: string; unitName: string; requirement: string; teachers: ReturnType<typeof teachersOf> }[] }>();
    for (const u of byUnit) {
      for (const o of u.offerings) {
        const entry = subjects.get(o.subject.id) ?? { subjectId: o.subject.id, name: o.subject.name, code: o.subject.code, offerings: [] };
        entry.offerings.push({ offeringId: o.offeringId, unitId: u.unitId, unitName: u.name, requirement: o.requirement, teachers: o.teachers });
        subjects.set(o.subject.id, entry);
      }
    }
    return { year, units: byUnit, subjects: [...subjects.values()].sort((a, b) => a.name.localeCompare(b.name)) };
  }
}
